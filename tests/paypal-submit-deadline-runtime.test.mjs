import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FakeClock, React, jsxRuntime, createRuntime, deferred, findNode, findNodes,
  jsonResponse, loadTsModule, textOf,
} from './round5_test_harness.mjs';

const SUBMIT_DEADLINE_MS = 300_000;
const shippingInfo = {
  name: 'Test Buyer', firstName: 'Test', lastName: 'Buyer', email: 'buyer@example.test', phone: '+10000000000',
  address: '1 Test Street', city: 'Testville', state: 'CA', postalCode: '90001', postcode: '90001', country: 'US',
};
const paypalProps = {
  items: [{ product: { name: 'FreshLock Starter Kit', price: 29.99, slug: 'freshlock-starter-kit' }, quantity: 1 }],
  totalPrice: 29.99, shipping: 0, shippingMethod: 'standard', couponCode: undefined,
  shippingInfo, contactEmail: 'buyer@example.test',
};
const storage = () => ({ setItem() {}, getItem() { return null; }, removeItem() {} });

async function makePayPal({ fetchImpl, submitImpl, orderId = 'ORDER-ROUND5' } = {}) {
  const clock = new FakeClock();
  const runtime = createRuntime();
  const phaseEvents = [], successCalls = [], errorCalls = [], requests = [];
  let walletConfig, cardConfig;
  const submitCalls = [];
  const windowMock = {
    localStorage: storage(), sessionStorage: storage(),
    paypal: {
      Buttons(config) {
        walletConfig = config;
        return { render: async () => {} };
      },
      CardFields(config) {
        cardConfig = config;
        return {
          isEligible: () => true,
          NameField: () => ({ render: async () => {} }),
          NumberField: () => ({ render: async () => {} }),
          ExpiryField: () => ({ render: async () => {} }),
          CVVField: () => ({ render: async () => {} }),
          submit: (submission) => {
            submitCalls.push(submission);
            return submitImpl ? submitImpl(submission) : Promise.resolve();
          },
        };
      },
    },
  };
  const fetchGuard = async (url, init = {}) => {
    requests.push({ url, method: init.method || 'GET', body: init.body });
    if (fetchImpl) return fetchImpl(url, init);
    if (url === '/api/paypal/card-error') return jsonResponse({}, 500);
    if (url === '/api/paypal' && init.method === 'PUT') return jsonResponse({ success: true, orderId });
    if (url === '/api/paypal' && init.method === 'POST') return jsonResponse({ orderId });
    throw new Error(`Unexpected mock fetch: ${url}`);
  };
  const globals = {
    window: windowMock, document: { getElementById: () => null },
    localStorage: windowMock.localStorage, sessionStorage: windowMock.sessionStorage,
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval, clearInterval: clock.clearInterval,
    fetch: fetchGuard,
    process: { env: { NEXT_PUBLIC_PAYPAL_CLIENT_ID: 'mock-paypal-client' } },
  };
  const component = loadTsModule('components/PayPalButtons.tsx', {
    react: React, 'react/jsx-runtime': jsxRuntime,
    '@/lib/attribution': { getAttribution: () => ({ mock: true }) },
    '@/lib/card-billing': { resolveCardBilling: () => ({ submission: { payment_source: { card: { name: 'Test Buyer' } } }, error: null }) },
    '@/lib/card-error': {
      extractCardErrorMeta: () => ({ issue: 'MOCK_CARD_ERROR', debugId: 'MOCK-DEBUG' }),
      getCardErrorMessage: () => 'Mock card error',
    },
    '@/lib/countries': { COUNTRIES: [{ code: 'US', name: 'United States' }] },
  }, globals);
  const props = {
    ...paypalProps,
    onSuccess: (id) => successCalls.push(id), onError: (message) => errorCalls.push(message),
    onPaymentPhaseChange: (phase, id) => phaseEvents.push({ phase, orderId: id }),
  };
  let tree;
  const render = () => { tree = runtime.render(component.default, props); return tree; };
  render();
  runtime.refs[0].current = {};
  await runtime.flushEffects(); await clock.flush();
  render(); await runtime.flushEffects(); await clock.flush();
  render(); await runtime.flushEffects(); await clock.flush();
  assert.ok(walletConfig && cardConfig, 'both SDK configs must be initialized by mocks');
  const harness = {
    runtime, clock, walletConfig, cardConfig, phaseEvents, successCalls, errorCalls, requests, submitCalls,
    get tree() { return tree; }, render,
    async flush() { await runtime.flushEffects(); await clock.flush(); },
    async renderAndFlush() { render(); await runtime.flushEffects(); await clock.flush(); return tree; },
    clickPay() {
      const button = findNode(tree, (node) => node.type === 'button' && textOf(node).trim() === 'Pay $29.99');
      assert.ok(button, 'an enabled-state Pay button must exist before submission');
      assert.notEqual(button.props.disabled, true);
      return button.props.onClick();
    },
    paypalRequestCount(method) {
      return requests.filter((request) => request.url === '/api/paypal' && request.method === method).length;
    },
  };
  return harness;
}

function lastPhase(harness) {
  return harness.phaseEvents.at(-1);
}
function assertNoEnabledPayButton(harness) {
  const enabledPay = findNode(harness.tree, (node) => node.type === 'button' && textOf(node).trim() === 'Pay $29.99' && !node.props.disabled);
  assert.equal(enabledPay, null, 'unknown/submitted payment must never expose an enabled Pay button');
}
function assertNoIdleAfter(harness, startIndex) {
  assert.equal(harness.phaseEvents.slice(startIndex).some((event) => event.phase === 'idle'), false);
}

test('never-settling submit without an order ID reaches unverified at the 5-minute deadline and stays resubmission-safe', async () => {
  const submission = deferred();
  const harness = await makePayPal({ submitImpl: () => submission.promise });
  void harness.clickPay();
  await harness.flush();
  assert.deepEqual(lastPhase(harness), { phase: 'submitting', orderId: undefined });
  await harness.clock.advance(SUBMIT_DEADLINE_MS - 1);
  assert.deepEqual(lastPhase(harness), { phase: 'submitting', orderId: undefined });
  await harness.clock.advance(1);
  await harness.renderAndFlush();
  assert.deepEqual(lastPhase(harness), { phase: 'unverified', orderId: undefined });
  assertNoEnabledPayButton(harness);
  assert.equal(harness.paypalRequestCount('POST'), 0);
  assert.equal(harness.paypalRequestCount('PUT'), 0);
  assert.match(harness.errorCalls.join('\n'), /result is unknown|could not confirm/i);
  assert.match(harness.errorCalls.join('\n'), /do not (pay|submit) again/i);
  assert.doesNotMatch(harness.errorCalls.join('\n'), /approved/i);
});

test('createOrder persists its pending ID so submit timeout exposes the same ID through unverified without capture', async () => {
  const submission = deferred();
  const harness = await makePayPal({
    orderId: 'ORDER-PENDING-ROUND5',
    submitImpl: async () => {
      await harness.cardConfig.createOrder();
      return submission.promise;
    },
  });
  void harness.clickPay();
  await harness.flush();
  assert.equal(harness.paypalRequestCount('POST'), 1);
  assert.deepEqual(lastPhase(harness), { phase: 'awaiting_approval', orderId: 'ORDER-PENDING-ROUND5' });
  await harness.clock.advance(SUBMIT_DEADLINE_MS);
  await harness.renderAndFlush();
  assert.deepEqual(lastPhase(harness), { phase: 'unverified', orderId: 'ORDER-PENDING-ROUND5' });
  assert.equal(harness.paypalRequestCount('POST'), 1);
  assert.equal(harness.paypalRequestCount('PUT'), 0);
  assertNoEnabledPayButton(harness);
});

test('create deadline expiry during an unresolved submit is orderless unverified; an ignored late response cannot unlock or fabricate approval', async () => {
  const submission = deferred();
  const create = deferred();
  const harness = await makePayPal({
    fetchImpl: (url, init) => {
      if (url === '/api/paypal' && init.method === 'POST') return create.promise;
      return jsonResponse({}, 500);
    },
    submitImpl: () => {
      void harness.cardConfig.createOrder().catch(() => {});
      return submission.promise;
    },
  });
  void harness.clickPay();
  await harness.flush();
  await harness.clock.advance(50_000);
  const timeoutIndex = harness.phaseEvents.length - 1;
  assert.deepEqual(lastPhase(harness), { phase: 'unverified', orderId: undefined });
  create.resolve(jsonResponse({ orderId: 'ORDER-LATE-CREATE' }));
  await harness.renderAndFlush();
  assert.deepEqual(lastPhase(harness), { phase: 'unverified', orderId: undefined });
  await harness.clock.advance(SUBMIT_DEADLINE_MS - 50_000);
  await harness.renderAndFlush();
  assertNoIdleAfter(harness, timeoutIndex);
  assert.equal(harness.phaseEvents.slice(timeoutIndex).some((event) => event.phase === 'awaiting_approval'), false);
  assertNoEnabledPayButton(harness);
  assert.equal(harness.paypalRequestCount('POST'), 1);
  assert.equal(harness.paypalRequestCount('PUT'), 0);
});

for (const outcome of ['resolve', 'reject']) {
  test(`late submit ${outcome} after timeout cannot unlock, recreate, capture, or enable Pay`, async () => {
    const submission = deferred();
    const harness = await makePayPal({
      submitImpl: async () => {
        await harness.cardConfig.createOrder();
        return submission.promise;
      },
    });
    void harness.clickPay();
  await harness.flush();
    await harness.clock.advance(SUBMIT_DEADLINE_MS);
    await harness.renderAndFlush();
    const timeoutIndex = harness.phaseEvents.length - 1;
    if (outcome === 'resolve') submission.resolve();
    else submission.reject(new Error('late mock submit rejection'));
    await harness.renderAndFlush();
    assert.deepEqual(lastPhase(harness), { phase: 'unverified', orderId: 'ORDER-ROUND5' });
    assertNoIdleAfter(harness, timeoutIndex);
    assertNoEnabledPayButton(harness);
    assert.equal(harness.submitCalls.length, 1);
    assert.equal(harness.paypalRequestCount('POST'), 1);
    assert.equal(harness.paypalRequestCount('PUT'), 0);
  });
}

test('late CardFields onError and cancellation after timeout keep the unknown lock and issue no new order', async () => {
  const submission = deferred();
  const harness = await makePayPal({
    submitImpl: async () => {
      await harness.cardConfig.createOrder();
      return submission.promise;
    },
  });
  void harness.clickPay();
  await harness.flush();
  await harness.clock.advance(SUBMIT_DEADLINE_MS);
  const timeoutIndex = harness.phaseEvents.length - 1;
  await harness.cardConfig.onError(new Error('late mock SDK error'));
  harness.walletConfig.onCancel();
  await harness.renderAndFlush();
  assert.deepEqual(lastPhase(harness), { phase: 'unverified', orderId: 'ORDER-ROUND5' });
  assertNoIdleAfter(harness, timeoutIndex);
  assertNoEnabledPayButton(harness);
  assert.equal(harness.paypalRequestCount('POST'), 1);
  assert.equal(harness.paypalRequestCount('PUT'), 0);
});

test('late and repeated onApprove share one order-level capture, including repeats after capture completed', async () => {
  const submission = deferred();
  const capture = deferred();
  const harness = await makePayPal({
    orderId: 'ORDER-LATE-APPROVE',
    fetchImpl: (url, init) => {
      if (url === '/api/paypal' && init.method === 'PUT') return capture.promise;
      if (url === '/api/paypal' && init.method === 'POST') return jsonResponse({ orderId: 'ORDER-LATE-APPROVE' });
      return jsonResponse({}, 500);
    },
    submitImpl: async () => {
      await harness.cardConfig.createOrder();
      return submission.promise;
    },
  });
  void harness.clickPay();
  await harness.flush();
  await harness.clock.advance(SUBMIT_DEADLINE_MS);
  const firstApproval = harness.cardConfig.onApprove({ orderID: 'ORDER-LATE-APPROVE' });
  await harness.flush();
  assert.equal(harness.paypalRequestCount('PUT'), 1);
  const duplicateInFlight = harness.cardConfig.onApprove({ orderID: 'ORDER-LATE-APPROVE' });
  await harness.flush();
  assert.equal(harness.paypalRequestCount('PUT'), 1, 'in-flight duplicate must not PUT twice');
  capture.resolve(jsonResponse({ success: true, orderId: 'ORDER-LATE-APPROVE' }));
  await Promise.all([firstApproval, duplicateInFlight]);
  await harness.renderAndFlush();
  assert.deepEqual(harness.successCalls, ['ORDER-LATE-APPROVE']);
  await harness.cardConfig.onApprove({ orderID: 'ORDER-LATE-APPROVE' });
  await harness.cardConfig.onApprove({ orderID: 'ORDER-LATE-APPROVE' });
  await harness.renderAndFlush();
  assert.equal(harness.paypalRequestCount('PUT'), 1, 'post-completion duplicates must reuse the original capture');
  assert.equal(harness.paypalRequestCount('POST'), 1);
  assert.deepEqual(harness.successCalls, ['ORDER-LATE-APPROVE']);
  assert.deepEqual(lastPhase(harness), { phase: 'succeeded', orderId: 'ORDER-LATE-APPROVE' });
  assertNoEnabledPayButton(harness);
});

test('failed late capture and subsequent SDK callbacks stay unverified and never issue a second PUT', async () => {
  const submission = deferred();
  const capture = deferred();
  const harness = await makePayPal({
    orderId: 'ORDER-CAPTURE-UNKNOWN',
    fetchImpl: (url, init) => {
      if (url === '/api/paypal' && init.method === 'PUT') return capture.promise;
      if (url === '/api/paypal' && init.method === 'POST') return jsonResponse({ orderId: 'ORDER-CAPTURE-UNKNOWN' });
      return jsonResponse({}, 500);
    },
    submitImpl: async () => {
      await harness.cardConfig.createOrder();
      return submission.promise;
    },
  });
  void harness.clickPay();
  await harness.flush();
  await harness.clock.advance(SUBMIT_DEADLINE_MS);
  const approval = harness.cardConfig.onApprove({ orderID: 'ORDER-CAPTURE-UNKNOWN' });
  capture.reject(new Error('mock capture network failure'));
  await approval;
  await harness.renderAndFlush();
  const unknownIndex = harness.phaseEvents.length - 1;
  assert.deepEqual(lastPhase(harness), { phase: 'unverified', orderId: 'ORDER-CAPTURE-UNKNOWN' });
  await harness.cardConfig.onApprove({ orderID: 'ORDER-CAPTURE-UNKNOWN' });
  await harness.cardConfig.onError(new Error('late post-capture error'));
  harness.walletConfig.onCancel();
  await harness.renderAndFlush();
  assertNoIdleAfter(harness, unknownIndex);
  assert.deepEqual(lastPhase(harness), { phase: 'unverified', orderId: 'ORDER-CAPTURE-UNKNOWN' });
  assert.equal(harness.paypalRequestCount('PUT'), 1);
  assertNoEnabledPayButton(harness);
});

test('an explicit pre-approval submit rejection can return to idle and permits a fresh deliberate attempt', async () => {
  const harness = await makePayPal({ submitImpl: () => Promise.reject(new Error('explicit pre-approval rejection')) });
  const first = harness.clickPay();
  await first;
  await harness.renderAndFlush();
  assert.deepEqual(lastPhase(harness), { phase: 'idle', orderId: undefined });
  const button = findNode(harness.tree, (node) => node.type === 'button' && textOf(node).trim() === 'Pay $29.99');
  assert.ok(button && !button.props.disabled);
  const second = harness.clickPay();
  await second;
  await harness.renderAndFlush();
  assert.equal(harness.submitCalls.length, 2);
  assert.equal(harness.paypalRequestCount('POST'), 0);
  assert.equal(harness.paypalRequestCount('PUT'), 0);
});

test('normal submit to approve to capture to success uses existing onSuccess once and never regresses at the old deadline', async () => {
  const harness = await makePayPal({
    orderId: 'ORDER-NORMAL-SUCCESS',
    submitImpl: async () => {
      await harness.cardConfig.createOrder();
    },
  });
  const submission = harness.clickPay();
  await harness.flush();
  await submission;
  await harness.cardConfig.onApprove({ orderID: 'ORDER-NORMAL-SUCCESS' });
  await harness.renderAndFlush();
  assert.deepEqual(lastPhase(harness), { phase: 'succeeded', orderId: 'ORDER-NORMAL-SUCCESS' });
  assert.deepEqual(harness.successCalls, ['ORDER-NORMAL-SUCCESS']);
  assert.equal(harness.paypalRequestCount('POST'), 1);
  assert.equal(harness.paypalRequestCount('PUT'), 1);
  await harness.clock.advance(SUBMIT_DEADLINE_MS);
  await harness.renderAndFlush();
  assert.deepEqual(lastPhase(harness), { phase: 'succeeded', orderId: 'ORDER-NORMAL-SUCCESS' });
  assertNoEnabledPayButton(harness);
});

const PayPalStub = () => null;
const AirwallexStub = () => null;
function makeStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}
async function makeCheckout() {
  const runtime = createRuntime();
  const localStorage = makeStorage({ 'freshlock-checkout-form': JSON.stringify(shippingInfo) });
  const sessionStorage = makeStorage();
  let dynamicCalls = 0;
  const globals = {
    window: { location: { origin: 'https://preview-freshlock.vercel.app', href: '', search: '' }, localStorage, sessionStorage },
    localStorage, sessionStorage, URLSearchParams,
  };
  const component = loadTsModule('app/checkout/page.tsx', {
    react: React, 'react/jsx-runtime': jsxRuntime,
    'next/link': { __esModule: true, default: 'a' },
    'next/image': { __esModule: true, default: 'img' },
    'next/dynamic': { __esModule: true, default: () => (++dynamicCalls === 1 ? PayPalStub : AirwallexStub) },
    '@/lib/cart-context': { useCart: () => ({
      items: [{ product: { name: 'FreshLock Starter Kit', price: 29.99, slug: 'freshlock-starter-kit', image: '/mock.webp' }, quantity: 1 }],
      totalPrice: 29.99, clearCart() {},
    }) },
    '@/lib/ga4': { trackBeginCheckout() {} },
    '@/lib/attribution': { getAttribution: () => ({ mock: true }) },
    '@/components/CountrySelect': { __esModule: true, default: 'select' },
    '@/lib/data': { FREE_SHIPPING_THRESHOLD: 39, SHIPPING_FEE_UNDER: 6.99, AIR_SHIPPING_US: 12.99 },
    '@/lib/coupons': { couponDiscount: () => 0 },
  }, globals);
  let tree = runtime.render(component.default);
  await runtime.flushEffects();
  tree = runtime.render(component.default);
  await runtime.flushEffects();
  return {
    get tree() { return tree; },
    async render() { tree = runtime.render(component.default); await runtime.flushEffects(); return tree; },
  };
}
function assertParentLocked(tree) {
  const radios = findNodes(tree, (node) => node.type === 'input' && node.props.name === 'payment');
  assert.equal(radios.length, 2);
  assert.ok(radios.every((node) => node.props.disabled), 'both payment channels must stay disabled');
  const firstName = findNode(tree, (node) => node.type === 'input' && node.props.name === 'firstName');
  const coupon = findNode(tree, (node) => node.type === 'input' && node.props.placeholder === 'Promo code');
  assert.equal(firstName.props.disabled, true, 'checkout signature field must stay disabled');
  assert.equal(coupon.props.disabled, true, 'coupon/signature control must stay disabled');
}

test('checkout parent keeps bidirectional/signature locks and a live status link for unverified with an order ID', async () => {
  const harness = await makeCheckout();
  const paypal = findNode(harness.tree, (node) => node.type === PayPalStub);
  paypal.props.onPaymentPhaseChange('unverified', 'ORDER-PARENT-ROUND5');
  await harness.render();
  assertParentLocked(harness.tree);
  const link = findNode(harness.tree, (node) => node.type === 'a' && textOf(node).includes('Check payment status'));
  assert.ok(link);
  assert.equal(link.props.href, '/checkout/success?payment_method=paypal&token=ORDER-PARENT-ROUND5');
  assert.doesNotMatch(textOf(harness.tree), /PayPal approved the order/i);
});

test('checkout parent orderless unverified remains fully locked, gives unknown-result support copy, and fabricates no status token', async () => {
  const harness = await makeCheckout();
  const paypal = findNode(harness.tree, (node) => node.type === PayPalStub);
  paypal.props.onPaymentPhaseChange('unverified', undefined);
  await harness.render();
  assertParentLocked(harness.tree);
  assert.equal(findNode(harness.tree, (node) => node.type === 'a' && textOf(node).includes('Check payment status')), null);
  const copy = textOf(harness.tree);
  assert.match(copy, /submission result is unknown/i);
  assert.match(copy, /no PayPal order ID/i);
  assert.match(copy, /contact support|check your payment status later/i);
  assert.doesNotMatch(copy, /PayPal approved the order/i);
});
