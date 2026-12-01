import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function loadIdentityModule() {
  const relativePath = '../lib/airwallex-card-identity.ts';
  const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: relativePath,
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', outputText)((id) => {
    if (id === 'node:crypto') return { createHash };
    throw new Error(`Unexpected runtime dependency: ${id}`);
  }, module, module.exports);
  return module.exports;
}

const identity = loadIdentityModule();
const routeSource = readFileSync(new URL('../app/api/airwallex/card-attempt/route.ts', import.meta.url), 'utf8');

function loadRouteModule() {
  const relativePath = '../app/api/airwallex/card-attempt/route.ts';
  const { outputText } = ts.transpileModule(routeSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: relativePath,
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', outputText)((id) => {
    if (id === 'next/server') return { NextResponse: { json: (body, init) => ({ body, init }) } };
    if (id === '@/lib/airwallex') return { airwallexConfigured: () => true, getAirwallexToken: async () => 'synthetic-token' };
    if (id === '@/lib/airwallex-card-identity') return identity;
    throw new Error(`Unexpected runtime dependency: ${id}`);
  }, module, module.exports);
  return module.exports;
}

function payload(card) {
  return {
    id: 'int_synthetic',
    status: 'REQUIRES_PAYMENT_METHOD',
    latest_payment_attempt: {
      id: 'att_synthetic',
      status: 'FAILED',
      payment_method: {
        type: 'card',
        card: {
          number: '4111111111111111',
          cvc: '123',
          last4: '1111',
          ...card,
        },
      },
    },
  };
}

test('RED/GREEN: provider fingerprint becomes a stable SHA-256 card key without exposing card data', () => {
  const first = identity.cardKeyFromPaymentIntent(payload({ fingerprint: 'provider-fingerprint-A' }));
  const second = identity.cardKeyFromPaymentIntent(payload({ fingerprint: 'provider-fingerprint-A' }));
  const other = identity.cardKeyFromPaymentIntent(payload({ fingerprint: 'provider-fingerprint-B' }));
  const expected = createHash('sha256').update('freshlock-card-retry-v1:provider-fingerprint-A', 'utf8').digest('hex');
  assert.equal(first, expected);
  assert.equal(first, second);
  assert.notEqual(first, other);
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(first, /411111|fingerprint/);
});

test('Missing, non-card or malformed provider identity fails closed without PAN fallback', () => {
  assert.equal(identity.cardKeyFromPaymentIntent(payload({ fingerprint: undefined })), null);
  assert.equal(identity.cardKeyFromPaymentIntent(payload({ fingerprint: '' })), null);
  assert.equal(identity.cardKeyFromPaymentIntent(payload({ fingerprint: 'x'.repeat(513) })), null);
  assert.equal(identity.cardKeyFromPaymentIntent({}), null);
  const successful = payload({ fingerprint: 'provider-fingerprint-A' });
  successful.status = 'SUCCEEDED';
  assert.equal(identity.cardKeyFromPaymentIntent(successful), null);
  const pendingAttempt = payload({ fingerprint: 'provider-fingerprint-A' });
  pendingAttempt.latest_payment_attempt.status = 'PENDING';
  assert.equal(identity.cardKeyFromPaymentIntent(pendingAttempt), null);
  const wallet = payload({ fingerprint: 'provider-fingerprint-A' });
  wallet.latest_payment_attempt.payment_method.type = 'google_pay';
  assert.equal(identity.cardKeyFromPaymentIntent(wallet), null);
  assert.equal(identity.cardKeyFromPaymentIntent({ latest_payment_attempt: { payment_method: { card: { number: '4111111111111111' } } } }), null);
});

test('The server route returns only the opaque cardKey and never logs or serializes provider card details', () => {
  assert.match(routeSource, /export const runtime = 'nodejs'/);
  assert.match(routeSource, /Cache-Control.*no-store/);
  assert.match(routeSource, /getAirwallexToken/);
  assert.match(routeSource, /payment_intents\/\$\{encodeURIComponent\(intentId\)\}/);
  assert.match(routeSource, /cardKeyFromPaymentIntent/);
  assert.match(routeSource, /return json\(\{ cardKey \}\)/);
  assert.doesNotMatch(routeSource, /last4|card_number|cardNumber|\bcvc\b|\bcvv\b|console\.(?:log|error)\([^\n]*(?:data|body|payload)/i);
});

test('Route behavior uses a mocked provider retrieval and returns only the opaque key', async (t) => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(payload({ fingerprint: 'provider-fingerprint-A' })), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  const route = loadRouteModule();
  const response = await route.POST(new Request('https://local.invalid/api/airwallex/card-attempt', {
    method: 'POST',
    body: JSON.stringify({ intent_id: 'int_synthetic' }),
  }));
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /payment_intents\/int_synthetic$/);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer synthetic-token');
  assert.match(response.body.cardKey, /^[a-f0-9]{64}$/);
  assert.deepEqual(Object.keys(response.body), ['cardKey']);
  assert.doesNotMatch(JSON.stringify(response.body), /411111|synthetic-token|provider-fingerprint|cvc|last4/);
});
