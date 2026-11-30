/**
 * Framework-agnostic abandoned-cart winback planning and delivery orchestration.
 *
 * There are deliberately no SMTP, PayPal, scheduler, or route imports here. A
 * caller must provide durable storage and (for live mode only) a delivery
 * adapter. The default mode is dry-run and never claims a send or calls delivery.
 */

export const WINBACK_TIME_ZONE = 'America/New_York';
export const WINBACK_SCHEDULE = Object.freeze({ timeZone: WINBACK_TIME_ZONE, hour: 19, minute: 0 });
export const WINBACK_SUPPRESSION_MS = 4 * 24 * 60 * 60 * 1000;
export const WINBACK_SUBJECT = 'You left something fresh behind - your cart is still waiting';
export const WINBACK_CHECKOUT_URL = 'https://www.freshlocksealer.com/checkout';
export const WINBACK_WHATSAPP_URL = 'https://wa.me/8618316990301';
export const WINBACK_3DS_NOTICE =
  'If your bank asks for a verification code or approval in its app, this is a normal 3-D Secure (3DS) security check. Complete that step to finish your payment.';
export const WINBACK_PAYPAL_NOTICE =
  'If payment continues to fail, reply "yes" to request a PayPal invoice. Every request is reviewed and approved manually before an invoice is sent.';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type EasternDayWindow = {
  /** The previous complete US Eastern calendar day, YYYY-MM-DD. */
  localDate: string;
  /** Inclusive UTC instant for 00:00 at the start of localDate. */
  startUtc: string;
  /** Exclusive UTC instant for 00:00 at the start of the next Eastern day. */
  endUtc: string;
};

export type WinbackCartItem = {
  name: string;
  quantity: number;
};

export type AbandonedCartCapture = {
  captureId: string;
  kind: 'cart_capture' | 'product_page_lead';
  capturedAt: string;
  email: string;
  firstName?: string;
  items: WinbackCartItem[];
  /** Major currency units captured at checkout; never recalculated by the mailer. */
  cartTotal: number;
  currency: string;
};

export type PaidOrder = {
  orderId: string;
  paidAt: string;
};

export type WinbackSendLog = {
  dedupeKey: string;
  captureId: string;
  email: string;
  localDate: string;
  status: 'claimed' | 'sent' | 'failed';
  createdAt: string;
  sentAt?: string;
  failedAt?: string;
  providerId?: string;
  /** A non-sensitive provider error code/name, never a response body. */
  errorCode?: string;
};

export type ActiveWinbackPromo = {
  code: string;
  description: string;
};

export type WinbackMessage = {
  captureId: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
  promoCode?: string;
};

export type WinbackDeliveryResult = { providerId?: string };

export interface WinbackDelivery {
  send(message: WinbackMessage): Promise<WinbackDeliveryResult>;
}

export type PayPalInvoiceApprovalRequest = {
  dedupeKey: string;
  captureId: string;
  email: string;
  requestedAt: string;
  source: 'winback_reply';
  status: 'pending_manual_approval';
};

export type PayPalInvoiceApproval = PayPalInvoiceApprovalRequest & {
  approvalId: string;
  /** False when the durable dedupe key already existed. */
  created: boolean;
};

/**
 * Persistence adapter contract. No file/database implementation is selected by
 * this module, so it cannot accidentally write production data during tests.
 */
export interface WinbackStore {
  listCaptures(window: EasternDayWindow): Promise<AbandonedCartCapture[]>;
  /** Return paid orders only; pending/failed/refunded attempts are not paid orders. */
  listPaidOrdersSince(email: string, sinceUtc: string): Promise<PaidOrder[]>;
  listWinbackLogsSince(email: string, sinceUtc: string): Promise<WinbackSendLog[]>;
  /**
   * Atomically claim dedupeKey. Return false for an existing claimed/sent row.
   * A failed row may be reclaimed for a later retry. Implementations must make
   * this a compare-and-set/unique insert, not a read followed by an unlocked write.
   */
  claimWinback(claim: WinbackSendLog): Promise<boolean>;
  markWinbackSent(dedupeKey: string, sentAt: string, providerId?: string): Promise<void>;
  markWinbackFailed(dedupeKey: string, failedAt: string, errorCode: string): Promise<void>;
  /** Durable, idempotent insertion into a human review queue only. */
  enqueuePayPalInvoiceApproval(request: PayPalInvoiceApprovalRequest): Promise<PayPalInvoiceApproval>;
}

export type WinbackSkipReason =
  | 'invalid_capture'
  | 'outside_previous_eastern_day'
  | 'product_page_only'
  | 'paid_order_within_4_days'
  | 'winback_sent_within_4_days'
  | 'already_claimed_or_sent';

export type WinbackRunResult = {
  captureId: string;
  email: string;
  status: 'planned' | 'sent' | 'failed' | 'skipped';
  reason?: WinbackSkipReason | 'delivery_failed' | 'send_log_failed';
  message?: WinbackMessage;
  providerId?: string;
  errorCode?: string;
};

export type WinbackRunReport = {
  mode: 'dry-run' | 'live';
  window: EasternDayWindow;
  promoCode: string | null;
  results: WinbackRunResult[];
};

function assertValidDate(date: Date, label: string): number {
  const value = date.getTime();
  if (!Number.isFinite(value)) throw new Error(`${label} must be a valid Date`);
  return value;
}

function datePart(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): number {
  const value = parts.find((part) => part.type === type)?.value;
  if (!value) throw new Error(`Unable to read ${type} in ${WINBACK_TIME_ZONE}`);
  return Number(value);
}

function easternDateParts(date: Date): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: WINBACK_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  return {
    year: datePart(parts, 'year'),
    month: datePart(parts, 'month'),
    day: datePart(parts, 'day'),
  };
}

function timeZoneOffsetMs(date: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: WINBACK_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const wallAsUtc = Date.UTC(
    datePart(parts, 'year'),
    datePart(parts, 'month') - 1,
    datePart(parts, 'day'),
    datePart(parts, 'hour'),
    datePart(parts, 'minute'),
    datePart(parts, 'second'),
  );
  return wallAsUtc - Math.floor(date.getTime() / 1000) * 1000;
}

function easternMidnightUtc(year: number, month: number, day: number): Date {
  const wallAsUtc = Date.UTC(year, month - 1, day, 0, 0, 0);
  let timestamp = wallAsUtc;
  // Re-evaluate the offset at the calculated instant. This remains correct on
  // both sides of US Eastern daylight-saving transitions.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    timestamp = wallAsUtc - timeZoneOffsetMs(new Date(timestamp));
  }
  return new Date(timestamp);
}

function isoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Calculate the previous complete natural day in US Eastern time. */
export function previousEasternDayWindow(now: Date): EasternDayWindow {
  assertValidDate(now, 'now');
  const today = easternDateParts(now);
  const previous = new Date(Date.UTC(today.year, today.month - 1, today.day - 1));
  const start = easternMidnightUtc(previous.getUTCFullYear(), previous.getUTCMonth() + 1, previous.getUTCDate());
  const end = easternMidnightUtc(today.year, today.month, today.day);
  return {
    localDate: isoDate(previous.getUTCFullYear(), previous.getUTCMonth() + 1, previous.getUTCDate()),
    startUtc: start.toISOString(),
    endUtc: end.toISOString(),
  };
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function cleanToken(value: unknown, maxLength: number): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function validateCartCapture(capture: AbandonedCartCapture): string | null {
  if (!cleanToken(capture.captureId, 160)) return 'missing captureId';
  if (!EMAIL_RE.test(normalizeEmail(capture.email))) return 'invalid email';
  if (!Number.isFinite(Date.parse(capture.capturedAt))) return 'invalid capturedAt';
  if (!Array.isArray(capture.items) || capture.items.length === 0) return 'empty cart';
  if (capture.items.some((item) => !cleanToken(item.name, 200) || !Number.isInteger(item.quantity) || item.quantity <= 0)) {
    return 'invalid cart item';
  }
  if (!Number.isFinite(capture.cartTotal) || capture.cartTotal <= 0) return 'invalid cart total';
  if (!/^[A-Za-z]{3}$/.test(capture.currency)) return 'invalid currency';
  return null;
}

function formatCapturedTotal(cartTotal: number, currency: string): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency.toUpperCase(),
  }).format(cartTotal);
}

/** Build text and HTML from capture data; all captured/promo HTML tokens are escaped. */
export function buildWinbackMessage(
  capture: AbandonedCartCapture,
  promo: ActiveWinbackPromo | null,
  idempotencyKey: string,
): WinbackMessage {
  const validationError = validateCartCapture(capture);
  if (validationError) throw new Error(`Cannot build winback message: ${validationError}`);
  const email = normalizeEmail(capture.email);
  const firstName = cleanToken(capture.firstName, 80);
  const greeting = firstName ? `Hi ${firstName},` : 'Hi there,';
  const total = formatCapturedTotal(capture.cartTotal, capture.currency);
  const items = capture.items.map((item) => ({
    name: cleanToken(item.name, 200),
    quantity: item.quantity,
  }));
  const promoCode = promo ? cleanToken(promo.code, 80) : '';
  const promoDescription = promo ? cleanToken(promo.description, 500) : '';
  if (promo && (!promoCode || !promoDescription)) {
    throw new Error('Active promo must contain a non-empty code and description');
  }

  const promoText = promo ? [`Promo code: ${promoCode}`, promoDescription, ''] : [];
  const text = [
    greeting,
    '',
    'You left something fresh behind, and your cart is still waiting.',
    '',
    'Your cart:',
    ...items.map((item) => `- ${item.name} × ${item.quantity}`),
    `Total: ${total}`,
    '',
    `Complete your order: ${WINBACK_CHECKOUT_URL}`,
    '',
    ...promoText,
    WINBACK_3DS_NOTICE,
    '',
    WINBACK_PAYPAL_NOTICE,
    '',
    `Questions? Reply to this email or contact us on WhatsApp: ${WINBACK_WHATSAPP_URL}`,
  ].join('\n');

  const promoHtml = promo
    ? `<section data-section="promotion"><p><strong>Promo code: ${escapeHtml(promoCode)}</strong><br/>${escapeHtml(promoDescription)}</p></section>`
    : '';
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:640px;margin:0 auto;color:#222;">
    <p>${escapeHtml(greeting)}</p>
    <p>You left something fresh behind, and your cart is still waiting.</p>
    <h2>Your cart</h2>
    <ul>${items.map((item) => `<li>${escapeHtml(item.name)} × ${item.quantity}</li>`).join('')}</ul>
    <p><strong>Total: ${escapeHtml(total)}</strong></p>
    <p><a href="${WINBACK_CHECKOUT_URL}">Complete your order</a></p>
    ${promoHtml}
    <p>${WINBACK_3DS_NOTICE}</p>
    <p>${WINBACK_PAYPAL_NOTICE}</p>
    <p>Questions? Reply to this email or contact us on <a href="${WINBACK_WHATSAPP_URL}">WhatsApp</a>.</p>
  </div>`;

  return {
    captureId: capture.captureId,
    to: email,
    subject: WINBACK_SUBJECT,
    html,
    text,
    idempotencyKey,
    ...(promo ? { promoCode } : {}),
  };
}

function isWithinSuppressionWindow(timestamp: string, nowMs: number): boolean {
  const value = Date.parse(timestamp);
  return Number.isFinite(value) && value >= nowMs - WINBACK_SUPPRESSION_MS && value <= nowMs;
}

function safeErrorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'name' in error) {
    const name = (error as { name?: unknown }).name;
    if (typeof name === 'string' && /^[A-Za-z0-9_.-]{1,80}$/.test(name)) return name;
  }
  return 'DeliveryError';
}

/**
 * Plan or execute one run. `resolveActivePromo` is called for every run with the
 * actual injected run time; no promo is selected or cached by this module.
 */
export async function runAbandonedCartWinback(args: {
  now: Date;
  store: WinbackStore;
  resolveActivePromo: (now: Date) => Promise<ActiveWinbackPromo | null>;
  delivery?: WinbackDelivery;
  mode?: 'dry-run' | 'live';
}): Promise<WinbackRunReport> {
  const nowMs = assertValidDate(args.now, 'now');
  const nowIso = args.now.toISOString();
  const mode = args.mode || 'dry-run';
  if (mode !== 'dry-run' && mode !== 'live') throw new Error('mode must be dry-run or live');
  if (mode === 'live' && !args.delivery) {
    throw new Error('Live winback requires an explicitly injected delivery adapter');
  }

  const window = previousEasternDayWindow(args.now);
  const startMs = Date.parse(window.startUtc);
  const endMs = Date.parse(window.endUtc);
  const sinceUtc = new Date(nowMs - WINBACK_SUPPRESSION_MS).toISOString();
  const promo = await args.resolveActivePromo(args.now);
  if (promo && (!cleanToken(promo.code, 80) || !cleanToken(promo.description, 500))) {
    throw new Error('Active promo must contain a non-empty code and description');
  }

  const captures = await args.store.listCaptures(window);
  const results: WinbackRunResult[] = [];
  const byEmail = new Map<string, AbandonedCartCapture[]>();

  for (const capture of captures) {
    const email = normalizeEmail(capture.email || '');
    const capturedMs = Date.parse(capture.capturedAt);
    if (!EMAIL_RE.test(email) || !Number.isFinite(capturedMs)) {
      results.push({ captureId: String(capture.captureId || ''), email, status: 'skipped', reason: 'invalid_capture' });
      continue;
    }
    if (capturedMs < startMs || capturedMs >= endMs) {
      results.push({ captureId: capture.captureId, email, status: 'skipped', reason: 'outside_previous_eastern_day' });
      continue;
    }
    const records = byEmail.get(email) || [];
    records.push(capture);
    byEmail.set(email, records);
  }

  for (const [email, records] of Array.from(byEmail.entries())) {
    const ordered = [...records].sort((left, right) =>
      Date.parse(right.capturedAt) - Date.parse(left.capturedAt) || right.captureId.localeCompare(left.captureId),
    );
    const cartCaptures = ordered.filter((capture) => capture.kind === 'cart_capture');
    if (cartCaptures.length === 0) {
      results.push({ captureId: ordered[0].captureId, email, status: 'skipped', reason: 'product_page_only' });
      continue;
    }

    const capture = cartCaptures[0];
    if (validateCartCapture(capture)) {
      results.push({ captureId: capture.captureId, email, status: 'skipped', reason: 'invalid_capture' });
      continue;
    }

    const [paidOrders, recentLogs] = await Promise.all([
      args.store.listPaidOrdersSince(email, sinceUtc),
      args.store.listWinbackLogsSince(email, sinceUtc),
    ]);
    if (paidOrders.some((order) => isWithinSuppressionWindow(order.paidAt, nowMs))) {
      results.push({ captureId: capture.captureId, email, status: 'skipped', reason: 'paid_order_within_4_days' });
      continue;
    }
    if (recentLogs.some((log) => log.status === 'sent' && log.sentAt && isWithinSuppressionWindow(log.sentAt, nowMs))) {
      results.push({ captureId: capture.captureId, email, status: 'skipped', reason: 'winback_sent_within_4_days' });
      continue;
    }

    // One email per Eastern processing date. The four-day sent-log check above
    // supplies the longer suppression window; this key closes same-run races.
    const dedupeKey = `winback:v1:${window.localDate}:${email}`;
    const message = buildWinbackMessage(capture, promo, dedupeKey);
    if (mode === 'dry-run') {
      results.push({ captureId: capture.captureId, email, status: 'planned', message });
      continue;
    }

    const claimed = await args.store.claimWinback({
      dedupeKey,
      captureId: capture.captureId,
      email,
      localDate: window.localDate,
      status: 'claimed',
      createdAt: nowIso,
    });
    if (!claimed) {
      results.push({ captureId: capture.captureId, email, status: 'skipped', reason: 'already_claimed_or_sent' });
      continue;
    }

    let delivered: WinbackDeliveryResult;
    try {
      delivered = await args.delivery!.send(message);
    } catch (error) {
      const errorCode = safeErrorCode(error);
      await args.store.markWinbackFailed(dedupeKey, nowIso, errorCode);
      results.push({ captureId: capture.captureId, email, status: 'failed', reason: 'delivery_failed', message, errorCode });
      continue;
    }

    try {
      await args.store.markWinbackSent(dedupeKey, nowIso, delivered.providerId);
    } catch (error) {
      // Keep the durable row claimed. A later entrant cannot send again; an
      // operator must reconcile the provider/mailbox before changing the log.
      results.push({
        captureId: capture.captureId,
        email,
        status: 'failed',
        reason: 'send_log_failed',
        message,
        providerId: delivered.providerId,
        errorCode: safeErrorCode(error),
      });
      continue;
    }

    results.push({
      captureId: capture.captureId,
      email,
      status: 'sent',
      message,
      providerId: delivered.providerId,
    });
  }

  return { mode, window, promoCode: promo ? cleanToken(promo.code, 80) : null, results };
}

/**
 * A reply of exactly "yes" creates only a durable manual-approval request.
 * There is intentionally no invoice creation, payment call, or delivery here.
 */
export async function queuePayPalInvoiceApprovalFromReply(args: {
  store: Pick<WinbackStore, 'enqueuePayPalInvoiceApproval'>;
  captureId: string;
  email: string;
  reply: string;
  repliedAt: Date;
}): Promise<{ status: 'ignored' | 'pending_manual_approval'; approval?: PayPalInvoiceApproval }> {
  assertValidDate(args.repliedAt, 'repliedAt');
  if (args.reply.trim().toLowerCase() !== 'yes') return { status: 'ignored' };
  const email = normalizeEmail(args.email);
  const captureId = cleanToken(args.captureId, 160);
  if (!EMAIL_RE.test(email) || !captureId) throw new Error('A valid captureId and email are required');
  const approval = await args.store.enqueuePayPalInvoiceApproval({
    dedupeKey: `paypal-invoice-approval:v1:${captureId}`,
    captureId,
    email,
    requestedAt: args.repliedAt.toISOString(),
    source: 'winback_reply',
    status: 'pending_manual_approval',
  });
  if (approval.status !== 'pending_manual_approval') {
    throw new Error('Invoice request must remain pending manual approval');
  }
  return { status: 'pending_manual_approval', approval };
}
