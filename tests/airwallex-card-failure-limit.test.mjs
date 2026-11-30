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
  new Function('require', 'module', 'exports', outputText)((id) => {
    throw new Error(`Unexpected runtime dependency: ${id}`);
  }, module, module.exports);
  return module.exports;
}

const failures = loadPureTs('../lib/airwallex-card-failures.ts');
const component = readFileSync(new URL('../components/AirwallexPayment.tsx', import.meta.url), 'utf8');
const helperSource = readFileSync(new URL('../lib/airwallex-card-failures.ts', import.meta.url), 'utf8');

test('Only explicit Card confirmation failures increment the two-attempt session limit', () => {
  assert.equal(failures.CARD_EXPLICIT_FAILURE_LIMIT, 2);
  let count = 0;
  assert.equal(failures.nextCardFailureCount(count, 'unknown'), 0);
  assert.equal(failures.nextCardFailureCount(count, 'pre_confirmation_failure'), 0);
  assert.equal(failures.nextCardFailureCount(count, 'succeeded'), 0);

  count = failures.nextCardFailureCount(count, 'explicit_failure');
  assert.equal(count, 1);
  assert.equal(failures.isCardDisabledForSession(count), false);
  assert.equal(failures.nextCardFailureCount(count, 'unknown'), 1);
  assert.equal(failures.nextCardFailureCount(count, 'pre_confirmation_failure'), 1);
  assert.equal(failures.nextCardFailureCount(count, 'succeeded'), 0, 'a successful payment clears the old checkout strikes');

  count = failures.nextCardFailureCount(count, 'explicit_failure');
  assert.equal(count, 2);
  assert.equal(failures.isCardDisabledForSession(count), true);
  assert.equal(failures.nextCardFailureCount(count, 'explicit_failure'), 2);
  assert.equal(failures.nextCardFailureCount(count, 'unknown'), 2);
});

test('The counter is bounded, non-sensitive, and has no durable or cross-session storage', () => {
  assert.equal(failures.nextCardFailureCount(-10, 'explicit_failure'), 1);
  assert.equal(failures.nextCardFailureCount(Number.NaN, 'unknown'), 0);
  assert.equal(failures.nextCardFailureCount(99, 'unknown'), 2);
  assert.doesNotMatch(helperSource, /localStorage|sessionStorage|indexedDB|document\.cookie|fetch\s*\(/);
  assert.doesNotMatch(helperSource + component, /localStorage|indexedDB|document\.cookie/);
  assert.match(component, /window\.sessionStorage/, 'only tab-scoped browser session storage is used');
  assert.doesNotMatch(helperSource, /cardNumber|card_number|\bcvv\b|\bcvc\b|billingAddress/);
});

test('Only a bounded numeric count survives a component remount; denied storage is non-fatal', () => {
  const values = new Map();
  const store = {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, value); },
    removeItem(key) { values.delete(key); },
  };
  assert.equal(failures.readCardFailureCount(store), 0);
  failures.writeCardFailureCount(store, 1);
  assert.equal(failures.readCardFailureCount(store), 1, 'a remount retains the first explicit failure');
  failures.writeCardFailureCount(store, 2);
  assert.equal(failures.readCardFailureCount(store), 2);
  assert.deepEqual([...values.entries()], [[failures.CARD_FAILURE_SESSION_KEY, '2']]);
  failures.writeCardFailureCount(store, 0);
  assert.equal(values.size, 0, 'success or a new checkout cycle removes the key');

  values.set(failures.CARD_FAILURE_SESSION_KEY, 'not-a-number');
  assert.equal(failures.readCardFailureCount(store), 0);
  values.set(failures.CARD_FAILURE_SESSION_KEY, '99');
  assert.equal(failures.readCardFailureCount(store), 2, 'tampered counts remain bounded');

  const denied = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); },
    removeItem() { throw new Error('denied'); },
  };
  assert.equal(failures.readCardFailureCount(denied), 0);
  assert.doesNotThrow(() => failures.writeCardFailureCount(denied, 1));
  assert.doesNotThrow(() => failures.writeCardFailureCount(null, 1));
});

test('Two explicit failures remove Card actions and expose PayPal plus the existing Google Pay choice', () => {
  assert.match(component, /const \[cardFailureCount, setCardFailureCount\] = useState\(0\)/);
  assert.match(component, /useEffect\(\(\) => \{\s*mountedRef\.current = true;\s*const storedCardFailureCount = readCardFailureCount\(getCardFailureSessionStore\(\)\);\s*cardFailureCountRef\.current = storedCardFailureCount;\s*setCardFailureCount\(storedCardFailureCount\);/, 'restore only after mount to avoid an SSR hydration mismatch');
  assert.match(component, /const cardDisabled = isCardDisabledForSession\(cardFailureCount\)/);
  assert.match(component, /writeCardFailureCount\(getCardFailureSessionStore\(\), next\)/);
  assert.match(component, /async function startCardPayment\(\) \{\s*if \(cardDisabled \|\| inFlightRef\.current/);
  assert.match(component, /\{!cardDisabled && \(\s*<button[\s\S]*?disabled=\{paymentLocked \|\| !isCardElementInteractive\(cardReady, cardComplete\)\}/);
  assert.match(component, /id=\{CARD_CONTAINER_ID\} hidden=\{cardDisabled\}/);
  assert.match(component, /\{phase === 'failed' && !cardDisabled && \(/);
  assert.match(component, /data-testid="card-session-fallback"/);
  const fallback = component.slice(component.indexOf('data-testid="card-session-fallback"'), component.indexOf("{phase === 'unverified'"));
  assert.match(fallback, /Two card attempts were not completed/);
  assert.match(fallback, /onClick=\{props\.onUsePayPal\}/);
  assert.match(fallback, /Google Pay/);
  assert.doesNotMatch(fallback, /Try again|startCardPayment/);
  assert.match(component, /onClick=\{\(\) => void startHostedPayment\(true\)\}/);
});

test('Every Card result branch preserves the explicit-versus-unknown boundary', () => {
  const explicitResult = component.indexOf("if (result.status === 'REQUIRES_PAYMENT_METHOD' || result.status === 'CANCELLED')");
  assert.ok(explicitResult > 0);
  assert.match(component.slice(explicitResult, explicitResult + 500), /recordCardOutcome\('explicit_failure'\)/);
  const unknownResult = component.indexOf("recordCardOutcome('unknown')", explicitResult);
  assert.ok(unknownResult > explicitResult);
  assert.match(component.slice(unknownResult, unknownResult + 100), /setPhase\('unverified'\)/);

  const explicitCatch = component.indexOf('if (isExplicitPaymentFailure(error))');
  assert.match(component.slice(explicitCatch, explicitCatch + 250), /recordCardOutcome\('explicit_failure'\)/);
  const preConfirmation = component.indexOf('} else if (!confirmationStarted)', explicitCatch);
  assert.match(component.slice(preConfirmation, preConfirmation + 250), /recordCardOutcome\('pre_confirmation_failure'\)/);
  assert.match(component.slice(preConfirmation), /recordCardOutcome\('unknown'\);[\s\S]*?setPhase\('unverified'\)/);
});
