import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const root = path.resolve(import.meta.dirname, '..');
const cache = new Map();

function load(relativePath) {
  if (cache.has(relativePath)) return cache.get(relativePath);
  const filename = path.join(root, relativePath);
  const source = fs.readFileSync(filename, 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  }).outputText;
  const module = { exports: {} };
  const localRequire = (id) => {
    if (id === '@airwallex/components-sdk') return {};
    if (id.startsWith('@/lib/airwallex-preview-shared')) return load('lib/airwallex-preview-shared.ts');
    if (id.startsWith('@/lib/airwallex-preview-mode')) return load('lib/airwallex-preview-mode.ts');
    return require(id);
  };
  vm.runInNewContext(`(function(exports,require,module){${output}\n})(module.exports,require,module);`, {
    module,
    require: localRequire,
    console,
    URL,
    AbortSignal,
    fetch,
    Response,
    process,
    Date,
    Math,
    Map,
    Set,
    Promise,
  }, { filename });
  cache.set(relativePath, module.exports);
  return module.exports;
}

const shared = load('lib/airwallex-preview-shared.ts');
const mode = load('lib/airwallex-preview-mode.ts');
const provider = load('lib/airwallex-preview-provider.ts');
const componentSource = fs.readFileSync(path.join(root, 'components/AirwallexPayment.tsx'), 'utf8');
const pageSource = fs.readFileSync(path.join(root, 'pages/card-failure-sandbox.tsx'), 'utf8');
const createRouteSource = fs.readFileSync(path.join(root, 'app/api/airwallex/preview/create-intent/route.ts'), 'utf8');
const identityRouteSource = fs.readFileSync(path.join(root, 'app/api/airwallex/preview/card-attempt/route.ts'), 'utf8');

const validEnv = {
  VERCEL_ENV: 'preview',
  VERCEL_URL: 'card-preview.vercel.app',
  AIRWALLEX_CARD_TEST_MODE: 'true',
  NEXT_PUBLIC_AIRWALLEX_CARD_TEST_MODE: 'true',
  AIRWALLEX_SANDBOX_CLIENT_ID: 'synthetic-client',
  AIRWALLEX_SANDBOX_API_KEY: 'synthetic-key',
};

function requestArgs(overrides = {}) {
  return {
    env: validEnv,
    requestUrl: 'https://card-preview.vercel.app/api/airwallex/preview/create-intent',
    originHeader: 'https://card-preview.vercel.app',
    ...overrides,
  };
}

test('Preview requires Vercel preview + both explicit flags + dedicated Sandbox credentials', () => {
  const ready = mode.resolveCardFailurePreviewConfig(validEnv);
  assert.equal(ready.ready, true);
  assert.equal(ready.config.apiBase, 'https://api.sandbox.airwallex.com');
  for (const override of [
    { VERCEL_ENV: 'production' },
    { AIRWALLEX_CARD_TEST_MODE: 'false' },
    { NEXT_PUBLIC_AIRWALLEX_CARD_TEST_MODE: 'false' },
    { AIRWALLEX_SANDBOX_CLIENT_ID: '' },
    { AIRWALLEX_SANDBOX_API_KEY: '' },
    { VERCEL_URL: 'www.freshlocksealer.com' },
  ]) {
    assert.equal(mode.resolveCardFailurePreviewConfig({ ...validEnv, ...override }).ready, false);
  }
  assert.equal(mode.resolveCardFailurePreviewConfig({ ...validEnv, AIRWALLEX_API_BASE: 'https://attacker.invalid' }).config.apiBase, 'https://api.sandbox.airwallex.com');
  assert.doesNotThrow(() => mode.verifyCardFailurePreviewRequest(requestArgs()));
  for (const args of [
    requestArgs({ originHeader: 'https://attacker.invalid' }),
    requestArgs({ requestUrl: 'https://attacker.invalid/api' }),
    requestArgs({ originHeader: null }),
    requestArgs({ env: { ...validEnv, VERCEL_ENV: 'production' } }),
  ]) assert.throws(() => mode.verifyCardFailurePreviewRequest(args));
});

test('Preview success/cancel URLs are fixed to the isolated Vercel test page', () => {
  for (const outcome of ['success', 'cancelled', 'returned', 'unverified']) {
    const url = new URL(shared.buildCardFailurePreviewResultUrl('https://card-preview.vercel.app', 'CARDFAIL-synthetic-1234', outcome, 'int_synthetic'));
    assert.equal(url.origin, 'https://card-preview.vercel.app');
    assert.equal(url.pathname, '/card-failure-sandbox');
    assert.equal(url.searchParams.get('sandbox_outcome'), outcome);
    assert.equal(url.searchParams.get('intent_id'), 'int_synthetic');
  }
  assert.throws(() => shared.buildCardFailurePreviewResultUrl('https://www.freshlocksealer.com', 'CARDFAIL-synthetic-1234', 'success'));
  assert.throws(() => shared.buildCardFailurePreviewResultUrl('http://card-preview.vercel.app', 'CARDFAIL-synthetic-1234', 'success'));
});

test('Mocked Sandbox create uses only fixed provider endpoints and synthetic buyer data', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/authentication/login')) {
      return new Response(JSON.stringify({ token: 'synthetic-token' }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: 'int_synthetic', client_secret: 'synthetic-secret', status: 'REQUIRES_PAYMENT_METHOD' }), { status: 200 });
  };
  const config = mode.resolveCardFailurePreviewConfig(validEnv).config;
  const created = await provider.createCardFailurePreviewIntent({ config, reference: 'CARDFAIL-synthetic-1234', scenario: 'insufficient_funds', fetchImpl });
  assert.equal(created.amount, 80.51);
  assert.equal(created.order_number, 'CARDFAIL-synthetic-1234');
  assert.equal(calls[0].url, 'https://api.sandbox.airwallex.com/api/v1/authentication/login');
  assert.equal(calls[1].url, 'https://api.sandbox.airwallex.com/api/v1/pa/payment_intents/create');
  const body = JSON.parse(calls[1].init.body);
  assert.equal(body.customer.email, 'sandbox.buyer@example.com');
  assert.equal(body.merchant_order_id, 'CARDFAIL-synthetic-1234');
  assert.match(body.return_url, /^https:\/\/card-preview\.vercel\.app\/card-failure-sandbox\?/);
  assert.doesNotMatch(JSON.stringify(body), /real\.buyer|freshlock-pending|attribution|shipping_address/);
});

test('Sandbox retrieval projects safe status and never performs order finalization', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).endsWith('/authentication/login')) return new Response(JSON.stringify({ token: 'synthetic-token' }), { status: 200 });
    return new Response(JSON.stringify({
      id: 'int_synthetic', merchant_order_id: 'CARDFAIL-synthetic-1234', status: 'SUCCEEDED', amount: 1, currency: 'USD',
      latest_payment_attempt: { id: 'att_synthetic', status: 'SUCCEEDED', payment_method: { card: { number: '4111111111111111' } } },
    }), { status: 200 });
  };
  const config = mode.resolveCardFailurePreviewConfig(validEnv).config;
  const raw = await provider.retrieveCardFailurePreviewIntent({ config, intentId: 'int_synthetic', fetchImpl });
  assert.doesNotThrow(() => provider.assertMatchingPreviewIntent(raw, 'int_synthetic', 'CARDFAIL-synthetic-1234'));
  const status = provider.safePreviewStatus(raw);
  assert.equal(status.status, 'SUCCEEDED');
  assert.equal(status.test_only, true);
  assert.equal(Object.hasOwn(status, 'payment_method'), false);
  assert.doesNotMatch(JSON.stringify(status), /411111|payment_method|card|cvc|cvv|last4/);
  assert.equal(calls[1], 'https://api.sandbox.airwallex.com/api/v1/pa/payment_intents/int_synthetic');
  for (const source of [createRouteSource, identityRouteSource, fs.readFileSync(path.join(root, 'app/api/airwallex/preview/status/route.ts'), 'utf8')]) {
    assert.doesNotMatch(source, /saveAirwallexOrder|writeOrders|ordersJson|send.*Email|smtp|ga4|checkout\/success|finalizePaidOrder/);
  }
});

test('The overlay reuses the real production component with explicit Live/Preview branches', () => {
  assert.match(componentSource, /export default function AirwallexPayment\(props: Props\)/);
  assert.match(componentSource, /const sandbox = props\.sandbox === true/);
  assert.match(componentSource, /const sdkEnv = sandbox \? AIRWALLEX_SANDBOX_SDK_ENV : \('prod' as const\)/);
  assert.match(componentSource, /sandbox \? '\/api\/airwallex\/preview\/create-intent' : '\/api\/airwallex\/create-intent'/);
  assert.match(componentSource, /sandbox \? '\/api\/airwallex\/preview\/card-attempt' : '\/api\/airwallex\/card-attempt'/);
  assert.match(componentSource, /body: JSON\.stringify\(sandbox \? \{ scenario: props\.sandboxScenario \|\| 'three_ds' \}/);
  assert.match(componentSource, /buildCardPaymentMethod\(sandbox \? PREVIEW_CUSTOMER : customer\)/);
  assert.match(componentSource, /hostedOptions\.env = AIRWALLEX_SANDBOX_SDK_ENV/);
  assert.match(componentSource, /hostedOptions\.successUrl = buildCardFailurePreviewResultUrl/);
  assert.match(componentSource, /hostedOptions\.cancelUrl = buildCardFailurePreviewResultUrl/);
  assert.doesNotMatch(componentSource, /apiBase\s*:\s*props|sandboxApiBase|checkout\/success\?sandbox/);
});

test('The isolated page uses actual provider identity/status and never auto-passes the six scenarios', () => {
  assert.match(pageSource, /import AirwallexPayment from '@\/components\/AirwallexPayment'/);
  assert.doesNotMatch(pageSource, /AirwallexCardSandbox/);
  assert.match(pageSource, /\/api\/airwallex\/preview\/status/);
  assert.match(pageSource, /CARD_FAILURE_SESSION_KEY/);
  assert.match(pageSource, /all remain UNTESTED here/);
  assert.match(pageSource, /NO PROVIDER RESULT — NOT A PASS/);
  assert.doesNotMatch(pageSource, /clearCart|checkout\/success|send.*Email|GA4|gtag|AdBeacon|auto.*pass/i);
  assert.match(identityRouteSource, /cardKeyFromPaymentIntent/);
  assert.match(identityRouteSource, /retrieveCardFailurePreviewIntent/);
  assert.match(identityRouteSource, /return json\(\{ cardKey \}\)/);
  assert.doesNotMatch(identityRouteSource, /randomUUID\(\).*cardKey|cardKey:\s*['"]|skip.*identity|fake.*identity/i);
});
