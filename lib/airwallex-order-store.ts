// Airwallex-only order persistence for the customer confirmation state machine.
//
// A GitHub Contents update is conditional on the SHA returned by the preceding
// read. Concurrent webhook/success-page claims therefore cannot both succeed:
// the first update changes the SHA and the other update is rejected as a
// conflict. No customer email may be sent until the `sending` claim is durable.

import { airwallexOrderPath, type AirwallexOrderRecord } from '@/lib/airwallex';

const ORDERS_REPO_OWNER = 'jasonyuan886';
const ORDERS_REPO_NAME = 'freshlock-orders';
const ORDERS_BRANCH = 'main';

export type AirwallexConfirmationEmailStatus = 'pending' | 'sending' | 'sent' | 'failed' | 'skipped';

export type AirwallexFinalizeOrderRecord = Omit<AirwallexOrderRecord, 'confirmation_email_status'> & {
  confirmation_email_status?: AirwallexConfirmationEmailStatus;
  confirmation_email_claim_id?: string;
  confirmation_email_claimed_at?: string;
  confirmation_email_attempts?: number;
  confirmation_email_status_updated_at?: string;
};

type StoredOrder = {
  record: AirwallexFinalizeOrderRecord;
  sha: string;
};

export type AirwallexCustomerEmailClaim =
  | {
      kind: 'claimed';
      record: AirwallexFinalizeOrderRecord;
      revision: string;
      freshlyPaid: boolean;
    }
  | { kind: 'already_sent'; record: AirwallexFinalizeOrderRecord }
  | { kind: 'in_progress'; record: AirwallexFinalizeOrderRecord }
  | { kind: 'not_eligible'; record: AirwallexFinalizeOrderRecord }
  | { kind: 'not_found' }
  | { kind: 'conflict' };

async function githubOrdersApi(path: string, init?: RequestInit): Promise<Response> {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error('GITHUB_TOKEN not configured');
  const url = `https://api.github.com/repos/${ORDERS_REPO_OWNER}/${ORDERS_REPO_NAME}/contents/${encodeURIComponent(path)}?ref=${ORDERS_BRANCH}`;
  return fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      ...(init?.headers || {}),
    },
  });
}

async function readStoredOrder(orderNumber: string): Promise<StoredOrder | null> {
  const res = await githubOrdersApi(airwallexOrderPath(orderNumber));
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Airwallex finalize order load failed: HTTP ${res.status}`);
  const data = await res.json();
  if (typeof data?.sha !== 'string' || !data.sha || typeof data?.content !== 'string') {
    throw new Error('Airwallex finalize order load returned no revision');
  }
  try {
    return {
      record: JSON.parse(Buffer.from(data.content, 'base64').toString('utf8')),
      sha: data.sha,
    };
  } catch {
    throw new Error('Airwallex finalize order content is invalid');
  }
}

// Returns the new revision only after GitHub has durably accepted the write.
// A stale expected SHA is a concurrency conflict, not an invitation to retry a
// customer email blindly.
async function writeStoredOrder(
  record: AirwallexFinalizeOrderRecord,
  expectedSha: string,
): Promise<string | null> {
  const path = airwallexOrderPath(record.order_number);
  const content = Buffer.from(JSON.stringify(record, null, 2), 'utf8').toString('base64');
  const res = await githubOrdersApi(path, {
    method: 'PUT',
    body: JSON.stringify({
      message: `airwallex order ${record.order_number} (${record.status}; confirmation ${record.confirmation_email_status})`,
      content,
      branch: ORDERS_BRANCH,
      sha: expectedSha,
    }),
  });
  if (res.status === 409 || res.status === 422) return null;
  if (!res.ok) throw new Error(`Airwallex finalize order save failed: HTTP ${res.status}`);
  const data = await res.json();
  const revision = data?.content?.sha;
  if (typeof revision !== 'string' || !revision) {
    // The claim may already be durable even if this malformed response cannot
    // prove its revision. The caller must not send without a confirmed claim.
    throw new Error('Airwallex finalize order save returned no revision');
  }
  return revision;
}

export async function loadAirwallexOrderForFinalize(
  orderNumber: string,
): Promise<AirwallexFinalizeOrderRecord | null> {
  return (await readStoredOrder(orderNumber))?.record || null;
}

export async function claimAirwallexCustomerConfirmation(
  orderNumber: string,
): Promise<AirwallexCustomerEmailClaim> {
  const stored = await readStoredOrder(orderNumber);
  if (!stored) return { kind: 'not_found' };

  const current = stored.record;
  // `sent` is terminal under every circumstance. In particular, a retry must
  // never reinterpret a missing/failed/sending state as sent.
  if (current.confirmation_email_status === 'sent') {
    return { kind: 'already_sent', record: current };
  }
  // No stale-claim timer is intentionally implemented. A process can crash
  // either before or after SMTP acceptance, so automatic stale-claim reuse can
  // duplicate a customer email. Recovery requires reconciliation (see docs).
  if (current.confirmation_email_status === 'sending') {
    return { kind: 'in_progress', record: current };
  }

  if (current.status === 'PAID') {
    // `failed` is positive evidence that delivery did not complete. Pending,
    // skipped and a missing legacy field are not: do not turn an unknown
    // historical delivery outcome into an automatic customer email.
    if (current.confirmation_email_status !== 'failed') {
      return { kind: 'not_eligible', record: current };
    }
  }

  const now = new Date().toISOString();
  const claimed: AirwallexFinalizeOrderRecord = {
    ...current,
    status: 'PAID',
    paid_at: current.paid_at || now,
    confirmation_email_status: 'sending',
    confirmation_email_claim_id: crypto.randomUUID(),
    confirmation_email_claimed_at: now,
    confirmation_email_attempts: (current.confirmation_email_attempts || 0) + 1,
    confirmation_email_status_updated_at: now,
  };

  const revision = await writeStoredOrder(claimed, stored.sha);
  if (!revision) return { kind: 'conflict' };
  return {
    kind: 'claimed',
    record: claimed,
    revision,
    freshlyPaid: current.status !== 'PAID',
  };
}

export async function completeAirwallexCustomerConfirmation(
  claim: Extract<AirwallexCustomerEmailClaim, { kind: 'claimed' }>,
  status: 'sent' | 'failed',
): Promise<void> {
  const completed: AirwallexFinalizeOrderRecord = {
    ...claim.record,
    confirmation_email_status: status,
    confirmation_email_status_updated_at: new Date().toISOString(),
  };
  const revision = await writeStoredOrder(completed, claim.revision);
  if (!revision) throw new Error('Airwallex confirmation completion conflict');
}
