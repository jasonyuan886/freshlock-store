import assert from 'node:assert/strict';
import { loadTsModule } from './round5_test_harness.mjs';

const winback = loadTsModule('lib/abandoned-cart-winback.ts');
const NOW = '2026-12-03T00:00:00.000Z'; // 2026-12-02 19:00 US Eastern (EST)
const DEFAULT_CAPTURED_AT = '2026-12-01T15:00:00.000Z';
const json = (value) => JSON.parse(JSON.stringify(value));
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

function capture(overrides = {}) {
  return {
    captureId: 'capture-1',
    kind: 'cart_capture',
    capturedAt: DEFAULT_CAPTURED_AT,
    email: 'buyer@example.com',
    firstName: 'Ava',
    items: [{ name: 'FreshLock Pro Vacuum Sealer', quantity: 1 }],
    cartTotal: 94.99,
    currency: 'USD',
    ...overrides,
  };
}

function createStore({ captures = [], paidOrders = {}, logs = [] } = {}) {
  const logsByKey = new Map(logs.map((log) => [log.dedupeKey, { ...log }]));
  const approvals = new Map();
  const approvalRequests = [];
  const listedWindows = [];
  let claimCalls = 0;

  const store = {
    async listCaptures(window) {
      listedWindows.push(json(window));
      return captures;
    },
    async listPaidOrdersSince(email, sinceUtc) {
      return (paidOrders[email] || []).filter((order) => Date.parse(order.paidAt) >= Date.parse(sinceUtc));
    },
    async listWinbackLogsSince(email, sinceUtc) {
      return [...logsByKey.values()].filter((log) => {
        const activity = log.sentAt || log.failedAt || log.createdAt;
        return log.email === email && Date.parse(activity) >= Date.parse(sinceUtc);
      });
    },
    async claimWinback(claim) {
      claimCalls += 1;
      const existing = logsByKey.get(claim.dedupeKey);
      if (existing && (existing.status === 'claimed' || existing.status === 'sent')) return false;
      logsByKey.set(claim.dedupeKey, json(claim));
      return true;
    },
    async markWinbackSent(dedupeKey, sentAt, providerId) {
      const existing = logsByKey.get(dedupeKey);
      assert.ok(existing, 'sent marker requires an existing claim');
      logsByKey.set(dedupeKey, { ...existing, status: 'sent', sentAt, providerId, errorCode: undefined });
    },
    async markWinbackFailed(dedupeKey, failedAt, errorCode) {
      const existing = logsByKey.get(dedupeKey);
      assert.ok(existing, 'failure marker requires an existing claim');
      logsByKey.set(dedupeKey, { ...existing, status: 'failed', failedAt, errorCode });
    },
    async enqueuePayPalInvoiceApproval(request) {
      approvalRequests.push(json(request));
      const existing = approvals.get(request.dedupeKey);
      if (existing) return { ...existing, created: false };
      const approval = { ...json(request), approvalId: `approval-${approvals.size + 1}`, created: true };
      approvals.set(request.dedupeKey, approval);
      return approval;
    },
  };

  return {
    store,
    logsByKey,
    approvals,
    approvalRequests,
    listedWindows,
    get claimCalls() { return claimCalls; },
  };
}

async function run(state, options = {}) {
  return winback.runAbandonedCartWinback({
    now: new Date(NOW),
    store: state.store,
    resolveActivePromo: async () => null,
    ...options,
  });
}

test('previous Eastern day handles EDT, EST, DST and exposes the 19:00 schedule', () => {
  const summer = winback.previousEasternDayWindow(new Date('2026-07-02T23:00:00.000Z'));
  assert.deepEqual(json(summer), {
    localDate: '2026-07-01',
    startUtc: '2026-07-01T04:00:00.000Z',
    endUtc: '2026-07-02T04:00:00.000Z',
  });
  const winter = winback.previousEasternDayWindow(new Date(NOW));
  assert.deepEqual(json(winter), {
    localDate: '2026-12-01',
    startUtc: '2026-12-01T05:00:00.000Z',
    endUtc: '2026-12-02T05:00:00.000Z',
  });
  const springForward = winback.previousEasternDayWindow(new Date('2026-03-09T23:00:00.000Z'));
  assert.equal(springForward.localDate, '2026-03-08');
  assert.equal(springForward.startUtc, '2026-03-08T05:00:00.000Z');
  assert.equal(springForward.endUtc, '2026-03-09T04:00:00.000Z');
  assert.equal((Date.parse(springForward.endUtc) - Date.parse(springForward.startUtc)) / 3600000, 23);
  assert.deepEqual(json(winback.WINBACK_SCHEDULE), { timeZone: 'America/New_York', hour: 19, minute: 0 });
});

test('previous Eastern day crosses month and year boundaries', () => {
  assert.deepEqual(json(winback.previousEasternDayWindow(new Date('2027-01-02T00:00:00.000Z'))), {
    localDate: '2026-12-31',
    startUtc: '2026-12-31T05:00:00.000Z',
    endUtc: '2027-01-01T05:00:00.000Z',
  });
  assert.equal(winback.previousEasternDayWindow(new Date('2026-07-01T23:00:00.000Z')).localDate, '2026-06-30');
});

test('candidate window is start-inclusive/end-exclusive and uses the latest checkout capture', async () => {
  const state = createStore({
    captures: [
      capture({ captureId: 'at-start', email: 'start@example.com', capturedAt: '2026-12-01T05:00:00.000Z' }),
      capture({ captureId: 'at-end', email: 'end@example.com', capturedAt: '2026-12-02T05:00:00.000Z' }),
      capture({ captureId: 'before', email: 'before@example.com', capturedAt: '2026-12-01T04:59:59.999Z' }),
      capture({ captureId: 'older', email: 'latest@example.com', capturedAt: '2026-12-01T10:00:00.000Z', firstName: 'Older' }),
      capture({ captureId: 'newer', email: 'latest@example.com', capturedAt: '2026-12-01T11:00:00.000Z', firstName: 'Newer' }),
    ],
  });
  const report = await run(state);
  const byId = Object.fromEntries(report.results.map((result) => [result.captureId, result]));
  assert.equal(byId['at-start'].status, 'planned');
  assert.equal(byId['at-end'].reason, 'outside_previous_eastern_day');
  assert.equal(byId.before.reason, 'outside_previous_eastern_day');
  assert.equal(byId.newer.status, 'planned');
  assert.match(byId.newer.message.text, /^Hi Newer,/);
  assert.equal(byId.older, undefined, 'only the newest capture for an email is planned');
  assert.deepEqual(state.listedWindows[0], json(report.window));
});

test('live happy path uses runtime promo, capture tokens, fixed notices and mocked delivery', async () => {
  const state = createStore({ captures: [capture()] });
  const sent = [];
  let promoNow = null;
  const report = await run(state, {
    mode: 'live',
    resolveActivePromo: async (now) => {
      promoNow = now.toISOString();
      return { code: 'RUNTIME10', description: 'A runtime-only test promotion.' };
    },
    delivery: {
      async send(message) {
        sent.push(json(message));
        return { providerId: 'mock-provider-1' };
      },
    },
  });
  assert.equal(promoNow, NOW);
  assert.equal(report.mode, 'live');
  assert.equal(report.promoCode, 'RUNTIME10');
  assert.equal(report.results[0].status, 'sent');
  assert.equal(sent.length, 1);
  const message = sent[0];
  assert.equal(message.subject, 'You left something fresh behind - your cart is still waiting');
  assert.equal(message.to, 'buyer@example.com');
  assert.match(message.text, /^Hi Ava,/);
  assert.match(message.text, /FreshLock Pro Vacuum Sealer × 1/);
  assert.match(message.text, /Total: \$94\.99/);
  assert.match(message.text, /verification code or approval in its app/);
  assert.match(message.text, /3-D Secure \(3DS\)/);
  assert.match(message.text, /reply "yes" to request a PayPal invoice/);
  assert.match(message.text, /reviewed and approved manually/);
  assert.match(message.text, /https:\/\/wa\.me\/8618316990301/);
  assert.match(message.html, /data-section="promotion"/);
  assert.match(message.html, /RUNTIME10/);
  assert.equal(state.logsByKey.get(message.idempotencyKey).status, 'sent');
  assert.equal(state.logsByKey.get(message.idempotencyKey).providerId, 'mock-provider-1');
});

test('default is dry-run: no delivery/log writes, first-name fallback and no-promo block omitted', async () => {
  const state = createStore({ captures: [capture({ firstName: '  ' })] });
  let deliveries = 0;
  const report = await run(state, {
    delivery: { async send() { deliveries += 1; return {}; } },
  });
  assert.equal(report.mode, 'dry-run');
  assert.equal(report.promoCode, null);
  assert.equal(report.results[0].status, 'planned');
  assert.equal(deliveries, 0);
  assert.equal(state.logsByKey.size, 0);
  assert.equal(state.claimCalls, 0);
  assert.match(report.results[0].message.text, /^Hi there,/);
  assert.doesNotMatch(report.results[0].message.html, /data-section="promotion"|Promo code:/);
  assert.doesNotMatch(report.results[0].message.text, /Promo code:/);
});

test('paid orders suppress for four days while older paid orders do not', async () => {
  const recent = 'recent-paid@example.com';
  const boundary = 'boundary-paid@example.com';
  const older = 'older-paid@example.com';
  const state = createStore({
    captures: [recent, boundary, older].map((email, index) => capture({ captureId: `paid-${index}`, email })),
    paidOrders: {
      [recent]: [{ orderId: 'recent-order', paidAt: '2026-12-02T23:00:00.000Z' }],
      [boundary]: [{ orderId: 'boundary-order', paidAt: '2026-11-29T00:00:00.000Z' }],
      [older]: [{ orderId: 'older-order', paidAt: '2026-11-28T23:59:59.999Z' }],
    },
  });
  const report = await run(state);
  const byEmail = Object.fromEntries(report.results.map((result) => [result.email, result]));
  assert.equal(byEmail[recent].reason, 'paid_order_within_4_days');
  assert.equal(byEmail[boundary].reason, 'paid_order_within_4_days');
  assert.equal(byEmail[older].status, 'planned');
});

test('sent winback logs suppress for four days; older logs and failed logs do not', async () => {
  const recent = 'recent-winback@example.com';
  const boundary = 'boundary-winback@example.com';
  const older = 'older-winback@example.com';
  const failed = 'failed-winback@example.com';
  const state = createStore({
    captures: [recent, boundary, older, failed].map((email, index) => capture({ captureId: `log-${index}`, email })),
    logs: [
      { dedupeKey: 'l1', captureId: 'old-1', email: recent, localDate: '2026-11-30', status: 'sent', createdAt: '2026-12-02T00:00:00.000Z', sentAt: '2026-12-02T00:00:00.000Z' },
      { dedupeKey: 'l2', captureId: 'old-2', email: boundary, localDate: '2026-11-28', status: 'sent', createdAt: '2026-11-29T00:00:00.000Z', sentAt: '2026-11-29T00:00:00.000Z' },
      { dedupeKey: 'l3', captureId: 'old-3', email: older, localDate: '2026-11-27', status: 'sent', createdAt: '2026-11-28T23:59:59.999Z', sentAt: '2026-11-28T23:59:59.999Z' },
      { dedupeKey: 'l4', captureId: 'old-4', email: failed, localDate: '2026-11-30', status: 'failed', createdAt: '2026-12-02T00:00:00.000Z', failedAt: '2026-12-02T00:00:00.000Z', errorCode: 'MockError' },
    ],
  });
  const report = await run(state);
  const byEmail = Object.fromEntries(report.results.map((result) => [result.email, result]));
  assert.equal(byEmail[recent].reason, 'winback_sent_within_4_days');
  assert.equal(byEmail[boundary].reason, 'winback_sent_within_4_days');
  assert.equal(byEmail[older].status, 'planned');
  assert.equal(byEmail[failed].status, 'planned');
});

test('product-page-only leads are excluded without excluding a real checkout capture for the same email', async () => {
  const state = createStore({
    captures: [
      capture({ captureId: 'lead-only', kind: 'product_page_lead', email: 'lead@example.com', items: [] }),
      capture({ captureId: 'lead-mixed', kind: 'product_page_lead', email: 'mixed@example.com', items: [] }),
      capture({ captureId: 'checkout-mixed', kind: 'cart_capture', email: 'mixed@example.com' }),
    ],
  });
  const report = await run(state);
  const byEmail = Object.fromEntries(report.results.map((result) => [result.email, result]));
  assert.equal(byEmail['lead@example.com'].reason, 'product_page_only');
  assert.equal(byEmail['mixed@example.com'].status, 'planned');
  assert.equal(byEmail['mixed@example.com'].captureId, 'checkout-mixed');
});

test('live mode refuses to run without explicit delivery', async () => {
  const state = createStore({ captures: [capture()] });
  await assert.rejects(run(state, { mode: 'live' }), /explicitly injected delivery adapter/);
  assert.equal(state.logsByKey.size, 0);
  assert.equal(state.claimCalls, 0);
});

test('captured and promo HTML tokens are escaped and control characters are removed', async () => {
  const state = createStore({
    captures: [capture({
      firstName: '<img src=x onerror=alert(1)>\nAva',
      items: [{ name: '<script>alert("item")</script>', quantity: 1 }],
    })],
  });
  const report = await run(state, {
    resolveActivePromo: async () => ({ code: '<CODE>', description: '<svg onload=alert(1)>Runtime' }),
  });
  const message = report.results[0].message;
  assert.doesNotMatch(message.html, /<img src=x|<script>alert|<svg onload|<CODE>/);
  assert.match(message.html, /&lt;img src=x onerror=alert\(1\)&gt; Ava/);
  assert.match(message.html, /&lt;script&gt;alert\(&quot;item&quot;\)&lt;\/script&gt;/);
  assert.match(message.html, /&lt;CODE&gt;/);
  assert.match(message.html, /&lt;svg onload=alert\(1\)&gt;Runtime/);
  assert.equal(message.subject, 'You left something fresh behind - your cart is still waiting');
});

test('sent-log reentry and concurrent runs cannot duplicate delivery', async () => {
  const state = createStore({ captures: [capture()] });
  let deliveries = 0;
  const delivery = {
    async send() {
      deliveries += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { providerId: `mock-${deliveries}` };
    },
  };
  const first = await run(state, { mode: 'live', delivery });
  const second = await run(state, { mode: 'live', delivery });
  assert.equal(first.results[0].status, 'sent');
  assert.equal(second.results[0].reason, 'winback_sent_within_4_days');
  assert.equal(deliveries, 1);

  const concurrentState = createStore({ captures: [capture()] });
  let concurrentDeliveries = 0;
  const concurrentDelivery = {
    async send() {
      concurrentDeliveries += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return {};
    },
  };
  const concurrent = await Promise.all([
    run(concurrentState, { mode: 'live', delivery: concurrentDelivery }),
    run(concurrentState, { mode: 'live', delivery: concurrentDelivery }),
  ]);
  assert.equal(concurrentDeliveries, 1);
  assert.equal(concurrent.flatMap((report) => report.results).filter((result) => result.status === 'sent').length, 1);
  assert.equal(concurrent.flatMap((report) => report.results).filter((result) => result.reason === 'already_claimed_or_sent').length, 1);
});

test('failed delivery is logged with a safe code and can be retried without a duplicate sent log', async () => {
  const state = createStore({ captures: [capture()] });
  let attempts = 0;
  const delivery = {
    async send() {
      attempts += 1;
      if (attempts === 1) {
        const error = new Error('sensitive provider response must not be logged');
        error.name = 'MockSMTPError';
        throw error;
      }
      return { providerId: 'retry-success' };
    },
  };
  const first = await run(state, { mode: 'live', delivery });
  assert.equal(first.results[0].status, 'failed');
  assert.equal(first.results[0].errorCode, 'MockSMTPError');
  const failedLog = [...state.logsByKey.values()][0];
  assert.equal(failedLog.status, 'failed');
  assert.equal(failedLog.errorCode, 'MockSMTPError');
  assert.doesNotMatch(JSON.stringify(failedLog), /sensitive provider response/);

  const second = await run(state, { mode: 'live', delivery });
  assert.equal(attempts, 2);
  assert.equal(second.results[0].status, 'sent');
  assert.equal(state.logsByKey.size, 1);
  assert.equal([...state.logsByKey.values()][0].status, 'sent');
});

test('sent-log write failure leaves the claim locked and blocks duplicate delivery on reentry', async () => {
  const state = createStore({ captures: [capture()] });
  let deliveries = 0;
  state.store.markWinbackSent = async () => {
    const error = new Error('durable store unavailable');
    error.name = 'MockLogWriteError';
    throw error;
  };
  const delivery = {
    async send() {
      deliveries += 1;
      return { providerId: 'requires-manual-reconciliation' };
    },
  };
  const first = await run(state, { mode: 'live', delivery });
  assert.equal(first.results[0].status, 'failed');
  assert.equal(first.results[0].reason, 'send_log_failed');
  assert.equal(first.results[0].errorCode, 'MockLogWriteError');
  assert.equal([...state.logsByKey.values()][0].status, 'claimed');

  const second = await run(state, { mode: 'live', delivery });
  assert.equal(second.results[0].status, 'skipped');
  assert.equal(second.results[0].reason, 'already_claimed_or_sent');
  assert.equal(deliveries, 1);
});

test('promo is resolved afresh on every run rather than cached or hardcoded', async () => {
  const state = createStore({ captures: [capture()] });
  const codes = ['FIRST-RUN', 'SECOND-RUN'];
  const seen = [];
  for (const code of codes) {
    const report = await run(state, {
      resolveActivePromo: async () => {
        seen.push(code);
        return { code, description: 'Ephemeral test description.' };
      },
    });
    assert.equal(report.results[0].message.promoCode, code);
    assert.match(report.results[0].message.html, new RegExp(code));
  }
  assert.deepEqual(seen, codes);
});

test('reply yes enters only an idempotent manual PayPal invoice approval queue', async () => {
  const state = createStore();
  const args = {
    store: state.store,
    captureId: 'capture-reply-1',
    email: 'Buyer@Example.com',
    repliedAt: new Date(NOW),
  };
  const first = await winback.queuePayPalInvoiceApprovalFromReply({ ...args, reply: ' yes ' });
  const duplicate = await winback.queuePayPalInvoiceApprovalFromReply({ ...args, reply: 'YES' });
  assert.equal(first.status, 'pending_manual_approval');
  assert.equal(first.approval.created, true);
  assert.equal(first.approval.status, 'pending_manual_approval');
  assert.equal(first.approval.source, 'winback_reply');
  assert.equal(first.approval.email, 'buyer@example.com');
  assert.equal(duplicate.approval.created, false);
  assert.equal(state.approvals.size, 1);
  assert.equal(state.approvalRequests.length, 2);
  assert.equal(state.approvalRequests[0].invoiceUrl, undefined);
  assert.equal(state.approvalRequests[0].send, undefined);

  const ignored = await winback.queuePayPalInvoiceApprovalFromReply({ ...args, captureId: 'capture-reply-2', reply: 'yes please' });
  assert.equal(ignored.status, 'ignored');
  assert.equal(state.approvals.size, 1);
});

let passed = 0;
for (const { name, fn } of tests) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}`);
    throw error;
  }
}
console.log(`\n${passed}/${tests.length} abandoned-cart winback targeted tests passed.`);
