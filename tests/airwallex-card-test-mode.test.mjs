import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function loadPureTs(relativePath) {
  const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: relativePath,
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', outputText)((id) => {
    throw new Error(`Unexpected runtime dependency: ${id}`);
  }, module, module.exports);
  return module.exports;
}

const config = loadPureTs('../lib/airwallex-card-test-mode.ts');
const helperSource = readFileSync(new URL('../lib/airwallex-card-test-mode.ts', import.meta.url), 'utf8');
const enabled = {
  AIRWALLEX_CARD_TEST_MODE: 'true',
  NEXT_PUBLIC_AIRWALLEX_CARD_TEST_MODE: 'true',
  AIRWALLEX_SANDBOX_CLIENT_ID: 'sandbox-client',
  AIRWALLEX_SANDBOX_API_KEY: 'sandbox-key',
  AIRWALLEX_SANDBOX_WEBHOOK_SECRET: 'sandbox-webhook',
};
const preview = {
  ...enabled,
  VERCEL_ENV: 'preview',
  VERCEL_URL: 'freshlock-store-git-card-test-qili.vercel.app',
};

test('Default and request-origin injection retain the exact production return URL', () => {
  assert.deepEqual(config.resolveCardSandboxConfig({}), { requested: false });
  assert.equal(config.AIRWALLEX_PRODUCTION_API_BASE, 'https://api.airwallex.com');
  assert.equal(config.AIRWALLEX_CARD_CURRENCY, 'USD');
  const result = config.buildCardSandboxReturnUrl({
    env: {},
    orderNumber: 'FL-1001',
    requestUrl: 'https://attacker.example/steal',
    originHeader: 'https://attacker.example',
  });
  assert.equal(result, 'https://www.freshlocksealer.com/checkout/success?payment_method=airwallex&order_number=FL-1001');

  const airwallex = readFileSync(new URL('../lib/airwallex.ts', import.meta.url), 'utf8');
  const component = readFileSync(new URL('../components/AirwallexPayment.tsx', import.meta.url), 'utf8');
  const route = readFileSync(new URL('../app/api/airwallex/create-intent/route.ts', import.meta.url), 'utf8');
  assert.match(airwallex, /const API_BASE = 'https:\/\/api\.airwallex\.com'/);
  assert.equal((component.match(/sdk\.init\(\{ env: 'prod', enabledElements: \['payments'\] \}\)/g) || []).length, 2);
  assert.match(route, /const CURRENCY = 'USD'/);
  assert.match(route, /currency: CURRENCY/);
  assert.match(route, /const returnUrl = `https:\/\/www\.freshlocksealer\.com\/checkout\/success/);
});

test('Explicit sandbox mode fails closed for flag mismatch and every missing sandbox credential', () => {
  for (const env of [
    { AIRWALLEX_CARD_TEST_MODE: 'true' },
    { NEXT_PUBLIC_AIRWALLEX_CARD_TEST_MODE: 'true' },
  ]) {
    const result = config.resolveCardSandboxConfig(env);
    assert.equal(result.requested, true);
    assert.equal(result.ready, false);
    assert.match(result.issues.join('\n'), /must both be/);
  }

  for (const key of config.CARD_TEST_CREDENTIAL_KEYS) {
    const env = { ...enabled };
    delete env[key];
    const result = config.resolveCardSandboxConfig(env);
    assert.equal(result.ready, false);
    assert.ok(result.issues.includes(`Missing ${key}`));
  }

  const productionCredentialsOnly = {
    AIRWALLEX_CARD_TEST_MODE: 'true',
    NEXT_PUBLIC_AIRWALLEX_CARD_TEST_MODE: 'true',
    AIRWALLEX_CLIENT_ID: 'production-client',
    AIRWALLEX_API_KEY: 'production-key',
    AIRWALLEX_WEBHOOK_SECRET: 'production-webhook',
  };
  const result = config.resolveCardSandboxConfig(productionCredentialsOnly);
  assert.equal(result.ready, false);
  assert.equal(result.issues.length, 3);
});

test('The official sandbox/demo mapping is explicit and uses the installed SDK environment type', () => {
  const result = config.resolveCardSandboxConfig(enabled);
  assert.equal(result.ready, true);
  assert.equal(result.apiBase, 'https://api.sandbox.airwallex.com');
  assert.equal(result.sdkEnv, 'demo');
  assert.equal(result.currency, 'USD');

  const declarations = readFileSync(new URL('../node_modules/@airwallex/components-sdk/lib/index.d.ts', import.meta.url), 'utf8');
  assert.match(declarations, /declare enum ENV \{[\s\S]*?staging = "staging",[\s\S]*?demo = "demo",[\s\S]*?prod = "prod",[\s\S]*?sandbox = "sandbox"[\s\S]*?\}/);
  assert.match(declarations, /export type Env = keyof typeof ENV;/);
});

test('Preview return URLs require request URL, Origin, and platform VERCEL_URL to match', () => {
  const result = config.buildCardSandboxReturnUrl({
    env: preview,
    orderNumber: 'CARD3DS-preview-1001',
    requestUrl: `https://${preview.VERCEL_URL}/api/airwallex/card-sandbox/intent`,
    originHeader: `https://${preview.VERCEL_URL}`,
  });
  assert.equal(result, `https://${preview.VERCEL_URL}/card-3ds-sandbox?sandbox_reference=CARD3DS-preview-1001`);

  for (const override of [
    { requestUrl: 'https://attacker.vercel.app/api/airwallex/card-sandbox/intent' },
    { originHeader: 'https://attacker.vercel.app' },
    { originHeader: null },
    { originHeader: `https://${preview.VERCEL_URL}/redirect` },
    { requestUrl: 'http://localhost:3000/api/airwallex/card-sandbox/intent' },
  ]) {
    assert.throws(() => config.buildCardSandboxReturnUrl({
      env: preview,
      orderNumber: 'CARD3DS-1001',
      requestUrl: `https://${preview.VERCEL_URL}/api/airwallex/card-sandbox/intent`,
      originHeader: `https://${preview.VERCEL_URL}`,
      ...override,
    }), config.CardTestModeConfigError);
  }

  assert.throws(() => config.buildCardSandboxReturnUrl({
    env: { ...preview, VERCEL_ENV: 'production' },
    orderNumber: 'CARD3DS-1001',
    requestUrl: `https://${preview.VERCEL_URL}/api/airwallex/card-sandbox/intent`,
    originHeader: `https://${preview.VERCEL_URL}`,
  }), /restricted to an explicit Vercel preview/);
  assert.throws(() => config.buildCardSandboxReturnUrl({
    env: { ...preview, VERCEL_URL: 'attacker.example' },
    orderNumber: 'CARD3DS-1001',
    requestUrl: 'https://attacker.example/api/airwallex/card-sandbox/intent',
    originHeader: 'https://attacker.example',
  }), /verified Vercel preview origin/);
});

test('Server-to-server webhook guard needs no Origin but still rejects URL/platform mismatch', () => {
  const result = config.verifyCardSandboxServerRequest({
    env: preview,
    requestUrl: `https://${preview.VERCEL_URL}/api/airwallex/card-sandbox/webhook`,
  });
  assert.equal(result.origin, `https://${preview.VERCEL_URL}`);
  assert.throws(() => config.verifyCardSandboxServerRequest({ env: preview, requestUrl: 'https://attacker.vercel.app/api/airwallex/card-sandbox/webhook' }), config.CardTestModeConfigError);
});

test('Sandbox guard stays unwired from production order, email, status, webhook and payment code', () => {
  assert.doesNotMatch(helperSource, /\bfetch\s*\(|saveAirwallexOrder|finalizeAirwallexOrder|sendOrder|node-mailer|nodemailer|smtp/i);
  for (const file of [
    '../components/AirwallexPayment.tsx',
    '../lib/airwallex.ts',
    '../lib/airwallex-checkout.ts',
    '../app/layout.tsx',
    '../app/api/airwallex/create-intent/route.ts',
    '../app/api/airwallex/status/route.ts',
    '../app/api/airwallex/webhook/route.ts',
  ]) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /airwallex-card-test-mode|airwallex-card-sandbox/, `${file} must stay on the production path`);
  }
});
