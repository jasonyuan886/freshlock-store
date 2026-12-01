import type { GetServerSideProps } from 'next';
import Head from 'next/head';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import AirwallexPayment from '@/components/AirwallexPayment';
import { CARD_FAILURE_SESSION_KEY, sanitizeCardFailureState } from '@/lib/airwallex-card-failures';
import { resolveCardFailurePreviewConfig } from '@/lib/airwallex-preview-mode';
import {
  AIRWALLEX_SANDBOX_API_BASE,
  AIRWALLEX_SANDBOX_IFRAME_ORIGIN,
  CARD_FAILURE_PREVIEW_SCENARIOS,
  CARD_FAILURE_PREVIEW_SESSION_KEY,
  type CardFailurePreviewScenario,
} from '@/lib/airwallex-preview-shared';

type PageProps = { enabled: boolean; issues: string[] };
type ProviderStatus = {
  intent_id: string;
  reference: string;
  status: string;
  amount: number | null;
  currency: string;
  attempt_id: string | null;
  attempt_status: string | null;
  failure_code: string | null;
  test_only: true;
};

export const getServerSideProps: GetServerSideProps<PageProps> = async ({ req }) => {
  const resolved = resolveCardFailurePreviewConfig(process.env);
  const requestHost = String(req.headers.host || '').toLowerCase();
  if (!resolved.ready) return { props: { enabled: false, issues: resolved.issues } };
  const expectedHost = new URL(resolved.config.origin).host;
  if (requestHost !== expectedHost) {
    return { props: { enabled: false, issues: ['Request host must match VERCEL_URL'] } };
  }
  return { props: { enabled: true, issues: [] } };
};

const SYNTHETIC = {
  customerEmail: 'sandbox.buyer@example.com',
  customerFirstName: 'Sandbox',
  customerLastName: 'Buyer',
  customerPhone: '+14155552671',
  shippingAddress: '1 Market Street',
  shippingCity: 'San Francisco',
  shippingState: 'CA',
  shippingPostalCode: '94105',
  shippingCountry: 'US',
} as const;

export default function CardFailureSandboxPage({ enabled, issues }: PageProps) {
  const router = useRouter();
  const [scenario, setScenario] = useState<CardFailurePreviewScenario>('three_ds');
  const [audit, setAudit] = useState<any>(null);
  const [providerStatus, setProviderStatus] = useState<ProviderStatus | null>(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [notice, setNotice] = useState('');

  const refreshAudit = useCallback(() => {
    try {
      const raw = window.sessionStorage.getItem(CARD_FAILURE_SESSION_KEY);
      setAudit(raw ? sanitizeCardFailureState(JSON.parse(raw)) : { version: 3, failures: [], locks: [] });
    } catch {
      setAudit({ unavailable: true });
    }
  }, []);

  useEffect(() => {
    refreshAudit();
    const timer = window.setInterval(refreshAudit, 1000);
    return () => window.clearInterval(timer);
  }, [refreshAudit]);

  const retrieveStatus = useCallback(async (intentId: string, reference: string) => {
    setStatusMessage('Retrieving the same Sandbox PaymentIntent; no new payment is being created.');
    try {
      const response = await fetch('/api/airwallex/preview/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ intent_id: intentId, reference }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || data?.test_only !== true || !data?.status) {
        throw new Error(data?.code || 'status_unavailable');
      }
      setProviderStatus(data as ProviderStatus);
      setStatusMessage('Actual Sandbox provider status retrieved. This page never finalizes an order.');
    } catch (error) {
      setProviderStatus(null);
      setStatusMessage(`Provider status unavailable (${error instanceof Error ? error.message : 'unknown'}). No success is inferred from the return URL.`);
    }
  }, []);

  useEffect(() => {
    if (!enabled || !router.isReady) return;
    const reference = typeof router.query.sandbox_reference === 'string' ? router.query.sandbox_reference : '';
    if (!reference) return;
    const urlIntentId = typeof router.query.intent_id === 'string' ? router.query.intent_id : '';
    let intentId = urlIntentId;
    if (!intentId) {
      try {
        const saved = JSON.parse(window.sessionStorage.getItem(CARD_FAILURE_PREVIEW_SESSION_KEY) || 'null');
        if (saved?.reference === reference && typeof saved?.intent_id === 'string') intentId = saved.intent_id;
      } catch {}
    }
    if (intentId) void retrieveStatus(intentId, reference);
    else setStatusMessage('The return has a reference but no same-tab intent mapping. No payment result is inferred.');
  }, [enabled, router.isReady, router.query.sandbox_reference, router.query.intent_id, retrieveStatus]);

  if (!enabled) {
    return (
      <main style={{ maxWidth: 760, margin: '40px auto', fontFamily: 'system-ui', padding: 24 }}>
        <Head><title>Card Failure Sandbox blocked</title><meta name="robots" content="noindex,nofollow" /></Head>
        <h1>Isolated Preview Sandbox is blocked</h1>
        <p>No Airwallex SDK or payment endpoint was enabled.</p>
        <pre>{issues.join('\n')}</pre>
      </main>
    );
  }

  return (
    <main style={{ maxWidth: 1040, margin: '0 auto', fontFamily: 'system-ui', padding: 24, color: '#172033' }}>
      <Head><title>FreshLock Card Failure Sandbox</title><meta name="robots" content="noindex,nofollow" /></Head>
      <h1>Card failure / switching — isolated Vercel Preview</h1>
      <p style={{ padding: 12, background: '#fff4ce', border: '1px solid #e5c558' }}>
        TEST ONLY. Fixed provider: <strong>{AIRWALLEX_SANDBOX_API_BASE}</strong>; SDK demo iframe: <strong>{AIRWALLEX_SANDBOX_IFRAME_ORIGIN}</strong>.
        Use only official Airwallex Sandbox test cards. Never enter a real card. This page has no production layout, cart cleanup, order write, SMTP, production analytics or production webhook.
      </p>

      <label htmlFor="sandbox-scenario">Server-fixed Sandbox scenario</label>
      <select id="sandbox-scenario" value={scenario} onChange={(event) => setScenario(event.target.value as CardFailurePreviewScenario)} style={{ display: 'block', margin: '8px 0 20px', padding: 10 }}>
        {Object.entries(CARD_FAILURE_PREVIEW_SCENARIOS).map(([key, value]) => (
          <option key={key} value={key}>{value.label} — {value.amount} {value.currency}</option>
        ))}
      </select>

      <section style={{ padding: 20, border: '1px solid #ccd3df', borderRadius: 8 }}>
        <AirwallexPayment
          items={[{ slug: 'sandbox-vacuum-machine', quantity: 1 }]}
          shippingMethod="standard"
          {...SYNTHETIC}
          onPaymentLockChange={() => {}}
          onValidationError={(validation) => setNotice(validation?.message || '')}
          onUsePayPal={() => setNotice('PayPal is deliberately disabled on this isolated Airwallex Sandbox page.')}
          sandbox
          sandboxScenario={scenario}
        />
      </section>
      {notice && <p role="status" style={{ padding: 10, background: '#eef4ff' }}>{notice}</p>}

      <section style={{ marginTop: 24, padding: 20, border: '1px solid #ccd3df', borderRadius: 8 }}>
        <h2>Same-intent provider result</h2>
        <p>{statusMessage || 'A success, cancellation or unknown-result return will retrieve the same provider intent here.'}</p>
        <pre data-testid="sandbox-provider-status" style={{ whiteSpace: 'pre-wrap', background: '#f5f7fa', padding: 12 }}>
          {providerStatus ? JSON.stringify(providerStatus, null, 2) : 'NO PROVIDER RESULT — NOT A PASS'}
        </pre>
      </section>

      <section style={{ marginTop: 24, padding: 20, border: '1px solid #ccd3df', borderRadius: 8 }}>
        <h2>Current-tab failure/lock audit</h2>
        <p>Read-only view of the real bounded session state. Card keys are opaque SHA-256 values returned only after the actual provider PaymentAttempt query. There is no manual identity injection or pass override.</p>
        <button type="button" onClick={refreshAudit}>Refresh audit</button>
        <pre data-testid="sandbox-failure-audit" style={{ whiteSpace: 'pre-wrap', background: '#f5f7fa', padding: 12 }}>{JSON.stringify(audit, null, 2)}</pre>
      </section>

      <section style={{ marginTop: 24, padding: 20, border: '1px solid #ccd3df', borderRadius: 8 }}>
        <h2>Manual acceptance matrix — all remain UNTESTED here</h2>
        <ol>
          <li>A fails twice → only A locks; original expiry is visible in audit.</li>
          <li>Use another card → B succeeds → retrieve actual provider SUCCEEDED; A lock remains.</li>
          <li>Use locked A again → explicit failure identifies A; no new strike and no lock extension.</li>
          <li>B fails twice independently → A and B locks coexist with separate expiries.</li>
          <li>Block the identity request in browser devtools → UI reports identity unavailable; audit shows no new strike.</li>
          <li>Reload and use a second tab → current-tab records persist only in the first tab; audit contains no PAN/CVC/billing.</li>
        </ol>
        <p><strong>Local tests do not mark any of these six real-device scenarios as passed.</strong></p>
      </section>
    </main>
  );
}
