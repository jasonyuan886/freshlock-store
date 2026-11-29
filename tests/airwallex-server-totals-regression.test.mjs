import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);
const routePath = new URL('app/api/airwallex/create-intent/route.ts', root);

const products = [
  { slug: 'test-sealer', name: 'Authoritative Test Sealer', price: 50 },
  { slug: 'at-threshold', name: 'Threshold Product', price: 89 },
  { slug: 'below-threshold', name: 'Below Threshold Product', price: 88.99 },
];

function normalize(value) {
  return JSON.parse(JSON.stringify(value));
}

function loadRoute() {
  const intentCalls = [];
  const orderRecords = [];
  const attributionCalls = [];
  const sideEffects = {
    fetchAttempts: 0,
    realOrderPersistAttempts: 0,
    emailOutboundAttempts: 0,
  };
  let uuidCounter = 0;

  const source = readFileSync(routePath, 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: routePath.pathname,
  }).outputText;

  const mocks = {
    'next/server': {
      NextResponse: {
        json: (data, init = {}) => ({
          data,
          status: init.status || 200,
          ok: (init.status || 200) >= 200 && (init.status || 200) < 300,
        }),
      },
    },
    '@/lib/data': { products, AIR_SHIPPING_US: 10 },
    '@/lib/coupons': {
      lookupCoupon(rawCode) {
        const code = String(rawCode || '').trim().toUpperCase();
        return code === 'SAVE10'
          ? { code, percentOff: 0.1, active: true, description: 'Mock ten percent coupon' }
          : null;
      },
      couponDiscount(coupon, subtotal) {
        return +(subtotal * (coupon.percentOff || 0)).toFixed(2);
      },
    },
    '@/lib/attribution': {
      getAttribution(request) {
        attributionCalls.push(request);
        return { source: 'mock-attribution-only' };
      },
    },
    '@/lib/airwallex': {
      airwallexConfigured: () => true,
      createAirwallexPaymentIntent: async (params) => {
        intentCalls.push(params);
        return {
          id: `int_mock_${intentCalls.length}`,
          clientSecret: `client_secret_mock_${intentCalls.length}`,
          status: 'REQUIRES_PAYMENT_METHOD',
        };
      },
      generateOrderNumber: () => 'AWX-MOCK-0001',
      saveAirwallexOrder: async (record) => {
        orderRecords.push(record);
      },
    },
  };

  const module = { exports: {} };
  const context = {
    console: { log() {}, warn() {}, info() {}, debug() {}, error() {} },
    process: { env: {} },
    URL,
    crypto: {
      randomUUID: () => `00000000-0000-4000-8000-${String(++uuidCounter).padStart(12, '0')}`,
    },
    fetch: async () => {
      sideEffects.fetchAttempts += 1;
      throw new Error('Network access is forbidden in the Airwallex route harness');
    },
  };
  const wrapper = vm.runInNewContext(
    `(function (exports, require, module) { ${output}\n })`,
    context,
    { filename: routePath.pathname },
  );
  wrapper(module.exports, (id) => {
    if (id in mocks) return mocks[id];
    throw new Error(`Unexpected require: ${id}`);
  }, module);

  return { route: module.exports, intentCalls, orderRecords, attributionCalls, sideEffects };
}

function validBody(overrides = {}) {
  return {
    items: [{
      slug: 'test-sealer',
      quantity: 1,
      name: 'Attacker-controlled name',
      price: 0.01,
    }],
    shippingMethod: 'standard',
    couponCode: undefined,
    customer: {
      email: 'buyer@example.test',
      firstName: 'Test',
      lastName: 'Buyer',
      phone: '+1 202 555 0100',
    },
    shippingAddress: {
      address: '1 Mock Street',
      city: 'Mock City',
      state: 'CA',
      postalCode: '90001',
      country: 'US',
    },
    shipping: 0,
    discount: 49.99,
    total: 0.01,
    ...overrides,
  };
}

function apiRequest(body) {
  return {
    json: async () => body,
    headers: { get: () => null },
  };
}

function assertSuccessfulMoneyCase(harness, response, expected) {
  assert.equal(response.status, 200, JSON.stringify(response.data));
  assert.equal(harness.intentCalls.length, 1, 'exactly one mocked Airwallex Intent creation');
  assert.equal(harness.orderRecords.length, 1, 'exactly one mocked order persistence call');

  const intent = normalize(harness.intentCalls[0]);
  const record = normalize(harness.orderRecords[0]);
  const responseData = normalize(response.data);

  assert.deepEqual({
    intentAmount: intent.amount,
    shipping: record.shipping,
    discount: record.discount,
    total: record.total,
    shippingMethod: record.shipping_method,
  }, {
    intentAmount: expected.total,
    shipping: expected.shipping,
    discount: expected.discount,
    total: expected.total,
    shippingMethod: expected.shippingMethod,
  });
  assert.equal(record.subtotal, expected.subtotal);
  assert.equal(record.total, +(record.subtotal - record.discount + record.shipping).toFixed(2));
  assert.equal(intent.amount, record.total, 'Intent amount must equal the persisted authoritative total');
  assert.equal(intent.orderNumber, record.order_number);
  assert.equal(responseData.order_number, record.order_number);

  assert.deepEqual(intent, {
    requestId: '00000000-0000-4000-8000-000000000001',
    amount: expected.total,
    currency: 'USD',
    orderNumber: 'AWX-MOCK-0001',
    customer: {
      email: 'buyer@example.test',
      firstName: 'Test',
      lastName: 'Buyer',
      phone: '+1 202 555 0100',
    },
    returnUrl: 'https://www.freshlocksealer.com/checkout/success?payment_method=airwallex&order_number=AWX-MOCK-0001',
  });
  assert.deepEqual({
    order_number: record.order_number,
    airwallex_intent_id: record.airwallex_intent_id,
    status: record.status,
    payment_method: record.payment_method,
    customer: record.customer,
    shipping_address: record.shipping_address,
    shipping_method: record.shipping_method,
    items: record.items,
    subtotal: record.subtotal,
    shipping: record.shipping,
    discount: record.discount,
    coupon_code: record.coupon_code,
    total: record.total,
    currency: record.currency,
    attribution: record.attribution,
  }, {
    order_number: 'AWX-MOCK-0001',
    airwallex_intent_id: 'int_mock_1',
    status: 'PENDING',
    payment_method: 'airwallex',
    customer: {
      email: 'buyer@example.test',
      first_name: 'Test',
      last_name: 'Buyer',
      phone: '+1 202 555 0100',
    },
    shipping_address: {
      address: '1 Mock Street',
      city: 'Mock City',
      state: 'CA',
      postal_code: '90001',
      country: 'US',
    },
    shipping_method: expected.shippingMethod,
    items: [{
      name: expected.itemName ?? 'Authoritative Test Sealer',
      slug: expected.itemSlug ?? 'test-sealer',
      quantity: 1,
      price: expected.itemPrice ?? 50,
    }],
    subtotal: expected.subtotal,
    shipping: expected.shipping,
    discount: expected.discount,
    coupon_code: expected.couponCode,
    total: expected.total,
    currency: 'USD',
    attribution: { source: 'mock-attribution-only' },
  });
  assert.deepEqual(responseData, {
    intent_id: 'int_mock_1',
    client_secret: 'client_secret_mock_1',
    order_number: 'AWX-MOCK-0001',
    currency: 'USD',
  });
  assert.equal(harness.attributionCalls.length, 1);
  assert.deepEqual(harness.sideEffects, {
    fetchAttempts: 0,
    realOrderPersistAttempts: 0,
    emailOutboundAttempts: 0,
  });
}

test('standard shipping keeps authoritative subtotal, shipping and total despite forged client amounts', async () => {
  const harness = loadRoute();
  const response = await harness.route.POST(apiRequest(validBody()));
  assertSuccessfulMoneyCase(harness, response, {
    subtotal: 50,
    shipping: 5.99,
    discount: 0,
    total: 55.99,
    shippingMethod: 'standard',
  });
});

test('faster uses AIR_SHIPPING_US and persists the UI/PayPal shipping_method semantics', async () => {
  const harness = loadRoute();
  const response = await harness.route.POST(apiRequest(validBody({ shippingMethod: 'faster' })));
  assertSuccessfulMoneyCase(harness, response, {
    subtotal: 50,
    shipping: 10,
    discount: 0,
    total: 60,
    shippingMethod: 'faster',
  });
});

test('legacy express remains bill-compatible and is persisted as canonical faster', async () => {
  const harness = loadRoute();
  const response = await harness.route.POST(apiRequest(validBody({ shippingMethod: 'express' })));
  assertSuccessfulMoneyCase(harness, response, {
    subtotal: 50,
    shipping: 10,
    discount: 0,
    total: 60,
    shippingMethod: 'faster',
  });
});

test('coupon discount is identical in Intent and order records for standard and faster', async () => {
  for (const testCase of [
    { shippingMethod: 'standard', shipping: 5.99, total: 50.99 },
    { shippingMethod: 'faster', shipping: 10, total: 55 },
  ]) {
    const harness = loadRoute();
    const response = await harness.route.POST(apiRequest(validBody({
      shippingMethod: testCase.shippingMethod,
      couponCode: 'SAVE10',
    })));
    assertSuccessfulMoneyCase(harness, response, {
      subtotal: 50,
      shipping: testCase.shipping,
      discount: 5,
      total: testCase.total,
      shippingMethod: testCase.shippingMethod,
      couponCode: 'SAVE10',
    });
  }
});

test('free standard shipping uses the pre-discount threshold while faster always keeps its air fee', async () => {
  for (const testCase of [
    {
      slug: 'at-threshold', itemPrice: 89, shippingMethod: 'standard',
      subtotal: 89, shipping: 0, discount: 8.9, total: 80.1,
    },
    {
      slug: 'below-threshold', itemPrice: 88.99, shippingMethod: 'standard',
      subtotal: 88.99, shipping: 5.99, discount: 8.9, total: 86.08,
    },
    {
      slug: 'at-threshold', itemPrice: 89, shippingMethod: 'faster',
      subtotal: 89, shipping: 10, discount: 8.9, total: 90.1,
    },
  ]) {
    const harness = loadRoute();
    const response = await harness.route.POST(apiRequest(validBody({
      items: [{ slug: testCase.slug, quantity: 1, price: 0.01 }],
      shippingMethod: testCase.shippingMethod,
      couponCode: 'SAVE10',
    })));
    assertSuccessfulMoneyCase(harness, response, {
      subtotal: testCase.subtotal,
      shipping: testCase.shipping,
      discount: testCase.discount,
      total: testCase.total,
      shippingMethod: testCase.shippingMethod,
      couponCode: 'SAVE10',
      itemPrice: testCase.itemPrice,
      itemSlug: testCase.slug,
      itemName: testCase.slug === 'at-threshold' ? 'Threshold Product' : 'Below Threshold Product',
    });
  }
});

test('invalid shipping values retain the existing standard fallback and never create air charges', async () => {
  for (const shippingMethod of ['priority', 'FREE', '', null, undefined, 42]) {
    const harness = loadRoute();
    const response = await harness.route.POST(apiRequest(validBody({ shippingMethod })));
    assertSuccessfulMoneyCase(harness, response, {
      subtotal: 50,
      shipping: 5.99,
      discount: 0,
      total: 55.99,
      shippingMethod: 'standard',
    });
  }
});
