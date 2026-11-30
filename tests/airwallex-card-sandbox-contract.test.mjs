import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { loadTsModule } from './round5_test_harness.mjs';

const result = loadTsModule('lib/airwallex-card-sandbox-result.ts');
const shared = loadTsModule('lib/airwallex-card-sandbox-shared.ts');
const adapter = loadTsModule('lib/airwallex-card-sandbox.ts', {
  '@/lib/airwallex-card-sandbox-result': result,
  '@/lib/airwallex-card-sandbox-shared': shared,
});
const config = {
  apiBase: 'https://api.sandbox.airwallex.com',
  sdkEnv: 'demo',
  currency: 'USD',
  clientId: 'sandbox-client',
  apiKey: 'sandbox-key',
  webhookSecret: 'sandbox-webhook',
};

function fetchMock(intentResponse) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/authentication/login')) {
      return new Response(JSON.stringify({ token: 'sandbox-token' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify(intentResponse), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { calls, fetchImpl };
}

test('Creates only a server-priced USD sandbox intent and never sends production credentials', async () => {
  const { calls, fetchImpl } = fetchMock({ id: 'int_sandbox', client_secret: 'secret-for-browser', status: 'REQUIRES_PAYMENT_METHOD' });
  const created = await adapter.createCardSandboxIntent({
    config,
    reference: 'CARD3DS-12345678-1234-1234-1234-123456789012',
    scenario: 'insufficient_funds',
    returnUrl: 'https://preview.vercel.app/card-3ds-sandbox?sandbox_reference=CARD3DS-12345678-1234-1234-1234-123456789012',
    fetchImpl,
  });
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.url.startsWith('https://api.sandbox.airwallex.com/')));
  assert.equal(calls[0].init.headers['x-client-id'], 'sandbox-client');
  assert.equal(calls[0].init.headers['x-api-key'], 'sandbox-key');
  const payload = JSON.parse(calls[1].init.body);
  assert.equal(payload.amount, 80.51);
  assert.equal(payload.currency, 'USD');
  assert.equal(payload.merchant_order_id, created.reference);
  assert.match(payload.return_url, /^https:\/\/preview\.vercel\.app\/card-3ds-sandbox/);
  assert.equal(payload.metadata.freshlock_test, 'CARD3DS');
  assert.equal(created.intent_id, 'int_sandbox');
  assert.equal(created.client_secret, 'secret-for-browser');
});

test('Retrieve status exposes safe evidence and preserves latest attempt failure code', async () => {
  const { fetchImpl } = fetchMock({
    id: 'int_sandbox',
    merchant_order_id: 'CARD3DS-test',
    status: 'REQUIRES_PAYMENT_METHOD',
    amount: 1,
    currency: 'USD',
    client_secret: 'must-not-leave-the-adapter',
    latest_payment_attempt: { id: 'att_sandbox', status: 'FAILED', code: 'authentication_declined', message: 'provider detail not forwarded' },
  });
  const status = await adapter.retrieveCardSandboxIntent({ config, intentId: 'int_sandbox', fetchImpl });
  assert.deepEqual(JSON.parse(JSON.stringify(status)), {
    intent_id: 'int_sandbox',
    reference: 'CARD3DS-test',
    status: 'REQUIRES_PAYMENT_METHOD',
    amount: 1,
    currency: 'USD',
    attempt_id: 'att_sandbox',
    attempt_status: 'FAILED',
    failure_code: 'authentication_declined',
  });
  assert.doesNotMatch(JSON.stringify(status), /client_secret|must-not-leave|provider detail/);
});

test('Provider failures return a safe code, not response bodies or credentials', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ code: 'invalid_request', message: 'do not forward sandbox-key' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
  await assert.rejects(
    adapter.retrieveCardSandboxIntent({ config, intentId: 'int_sandbox', fetchImpl }),
    (error) => {
      assert.equal(error.providerCode, 'invalid_request');
      assert.doesNotMatch(error.message, /do not forward|sandbox-key/);
      return true;
    },
  );
});

test('Scenario resolver ignores client amounts and fixes all official authorization-test totals', () => {
  assert.deepEqual(shared.CARD_SANDBOX_SCENARIOS.three_ds.amount, 1);
  assert.deepEqual(shared.CARD_SANDBOX_SCENARIOS.insufficient_funds.amount, 80.51);
  assert.deepEqual(shared.CARD_SANDBOX_SCENARIOS.suspected_fraud.amount, 80.59);
  assert.equal(shared.resolveCardSandboxScenario('suspected_fraud'), 'suspected_fraud');
  assert.equal(shared.resolveCardSandboxScenario('unknown'), 'three_ds');
});

test('Isolated Card Element uses demo, autoCapture, 3DS container and exactly one browser confirm', () => {
  const component = readFileSync(new URL('../components/AirwallexCardSandbox.tsx', import.meta.url), 'utf8');
  assert.match(component, /sdk\.init\(\{ env: 'demo', enabledElements: \['payments'\] \}\)/);
  assert.match(component, /autoCapture: true/);
  assert.match(component, /authFormContainer: AUTH_FORM_CONTAINER_ID/);
  assert.equal((component.match(/cardRef\.current\.confirm\(/g) || []).length, 1);
  assert.doesNotMatch(component, /localStorage|sessionStorage|env: 'prod'|api\.airwallex\.com|saveAirwallexOrder|finalizeAirwallexOrder|sendGA4Event/);
  assert.match(component, /classifySandboxIntent/);
  assert.match(component, /Check same PaymentIntent/);
});

test('Standalone Pages route avoids production root layout, GA4, Header, AdBeacon and FomoPop', () => {
  const page = readFileSync(new URL('../pages/card-3ds-sandbox.tsx', import.meta.url), 'utf8');
  assert.match(page, /noindex,nofollow,noarchive/);
  assert.match(page, /isExplicitCardSandboxPreview/);
  assert.doesNotMatch(page, /Layout|GA4|sendGA4Event|AdBeacon|FomoPop|Header|Attribution/);
});

test('All isolated routes exclude production order, SMTP, GA4, capture, refund and legacy finalize', () => {
  for (const file of ['intent', 'status', 'webhook']) {
    const route = readFileSync(new URL(`../app/api/airwallex/card-sandbox/${file}/route.ts`, import.meta.url), 'utf8');
    assert.doesNotMatch(route, /saveAirwallexOrder|finalizeAirwallexOrder|sendOrder|sendGA4Event|nodemailer|smtp|\.capture\(|\.refund\(/i, file);
    assert.match(route, /Cache-Control': 'no-store'/, file);
  }
});
