import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function loadPureTs(relativePath) {
  const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: relativePath,
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', outputText)((id) => { throw new Error(`Unexpected dependency ${id}`); }, module, module.exports);
  return module.exports;
}

const result = loadPureTs('../lib/airwallex-card-sandbox-result.ts');

test('Official Airwallex 3DS and authorization failure codes are explicit failures', () => {
  for (const code of ['authentication_declined', 'authentication_failed', 'authentication_rejected', '3ds_authentication_failed', 'no_3ds_liability_shift', '3ds_not_supported', 'issuer_declined', 'insufficient_funds', 'risk_declined']) {
    assert.equal(result.isExplicitSandboxFailure({ code }), true, code);
    assert.equal(result.classifySandboxBrowserFailure({ code }).phase, 'failed', code);
  }
});

test('Cancelled is explicit but timeout/network/unknown errors remain unverified', () => {
  assert.equal(result.classifySandboxBrowserFailure({ code: 'cancelled' }).phase, 'failed');
  for (const error of [new Error('Payment timed out'), { code: 'status_unavailable' }, { code: 'network_error' }, {}]) {
    assert.equal(result.classifySandboxBrowserFailure(error).phase, 'unverified');
  }
});

test('Only server SUCCEEDED is success', () => {
  for (const status of ['SUCCEEDED', 'PROCESSING', 'REQUIRES_CUSTOMER_ACTION', 'REQUIRES_PAYMENT_METHOD', 'CANCELLED', 'UNRECOGNISED']) {
    const classification = result.classifySandboxIntent({ status, attempt_status: null, failure_code: null });
    assert.equal(classification.phase === 'succeeded', status === 'SUCCEEDED');
  }
});

test('Customer action keeps the 3DS container pending and forbids a new payment', () => {
  const classification = result.classifySandboxIntent({ status: 'REQUIRES_CUSTOMER_ACTION', attempt_status: 'PENDING', failure_code: null });
  assert.equal(classification.phase, 'pending');
  assert.match(classification.message, /3D Secure container visible/);
});

test('Failed latest attempt preserves the provider code and allows only an explicit new test', () => {
  const classification = result.classifySandboxIntent({ status: 'REQUIRES_PAYMENT_METHOD', attempt_status: 'FAILED', failure_code: 'authentication_declined' });
  assert.deepEqual({ phase: classification.phase, code: classification.code }, { phase: 'failed', code: 'authentication_declined' });
  assert.match(classification.message, /another card or payment method/);
});

test('Fresh intent awaiting a payment method is pending, not a false failure', () => {
  const classification = result.classifySandboxIntent({ status: 'REQUIRES_PAYMENT_METHOD', attempt_status: null, failure_code: null });
  assert.equal(classification.phase, 'pending');
});

test('Server cancellation and unknown state are never displayed as success', () => {
  assert.equal(result.classifySandboxIntent({ status: 'CANCELLED', attempt_status: 'FAILED', failure_code: null }).phase, 'failed');
  assert.equal(result.classifySandboxIntent({ status: 'UNKNOWN', attempt_status: null, failure_code: null }).phase, 'unverified');
});
