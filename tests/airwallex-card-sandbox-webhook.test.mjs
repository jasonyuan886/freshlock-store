import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../lib/airwallex-card-sandbox-webhook.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } });
const module = { exports: {} };
new Function('require', 'module', 'exports', outputText)((id) => {
  if (id === 'node:crypto') return crypto;
  throw new Error(`Unexpected dependency ${id}`);
}, module, module.exports);
const verifier = module.exports;

const rawBody = JSON.stringify({ name: 'payment_intent.succeeded', data: { object: { id: 'int_sandbox', status: 'SUCCEEDED' } } });
const timestamp = '1764482400000';
const now = Number(timestamp) + 1000;
const secret = 'sandbox-only-webhook-secret';
const sign = (payload) => crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('hex');

test('Accepts documented timestamp.rawBody HMAC and the compatibility concatenation', () => {
  for (const payload of [`${timestamp}.${rawBody}`, `${timestamp}${rawBody}`]) {
    assert.equal(verifier.verifyCardSandboxWebhookSignature({ rawBody, timestamp, signature: sign(payload), secret, now }), true);
  }
});

test('Rejects stale replay, bad signature, bad JSON-independent input and header-secret confusion', () => {
  assert.equal(verifier.verifyCardSandboxWebhookSignature({ rawBody, timestamp, signature: sign(`${timestamp}.${rawBody}`), secret, now: now + 300001 }), false);
  assert.equal(verifier.verifyCardSandboxWebhookSignature({ rawBody, timestamp, signature: '00'.repeat(32), secret, now }), false);
  assert.equal(verifier.verifyCardSandboxWebhookSignature({ rawBody, timestamp, signature: secret, secret, now }), false);
  assert.equal(verifier.verifyCardSandboxWebhookSignature({ rawBody: `${rawBody} `, timestamp, signature: sign(`${timestamp}.${rawBody}`), secret, now }), false);
});

test('Sandbox webhook route acknowledges without any production side effect', () => {
  const route = readFileSync(new URL('../app/api/airwallex/card-sandbox/webhook/route.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(route, /saveAirwallexOrder|finalizeAirwallexOrder|sendOrder|sendGA4Event|nodemailer|smtp|capture|refund/i);
  assert.match(route, /verifyCardSandboxWebhookSignature/);
  assert.match(route, /test_only: true/);
});
