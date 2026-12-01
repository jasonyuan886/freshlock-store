import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const root = path.resolve(import.meta.dirname, '..');

function loadTypeScriptModule(relativePath) {
  const filename = path.join(root, relativePath);
  const source = fs.readFileSync(filename, 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filename,
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(`(function (exports, require, module) { ${output}\n})(module.exports, require, module);`, {
    module,
    require,
    console,
    crypto: globalThis.crypto,
    Date,
    Math,
    Map,
    Set,
    Promise,
  }, { filename });
  return module.exports;
}

const failures = loadTypeScriptModule('lib/airwallex-card-failures.ts');
const componentSource = fs.readFileSync(path.join(root, 'components/AirwallexPayment.tsx'), 'utf8');
const routeSource = fs.readFileSync(path.join(root, 'app/api/airwallex/card-attempt/route.ts'), 'utf8');
const liveLibrarySource = fs.readFileSync(path.join(root, 'lib/airwallex.ts'), 'utf8');
const T0 = 1_700_000_000_000;
const CARD_A = 'a'.repeat(64);
const CARD_B = 'b'.repeat(64);
const CARD_C = 'c'.repeat(64);

function fail(state, cardKey, at = T0) {
  return failures.nextCardFailureState(state, { outcome: 'explicit_failure', cardKey }, at);
}

function lockFor(state, cardKey) {
  return state.locks.find((lock) => lock.cardKey === cardKey);
}

function createStorage() {
  const values = new Map();
  return {
    values,
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
}

test('two explicit failures on card A lock only A, with an exact 24-hour expiry', () => {
  let state = fail(failures.emptyCardFailureState(), CARD_A, T0);
  assert.equal(state.failures.length, 1);
  assert.equal(failures.isCardLockedForSession(state, CARD_A, T0), false);
  state = fail(state, CARD_A, T0 + 1000);
  assert.equal(failures.isCardLockedForSession(state, CARD_A, T0 + 1000), true);
  assert.equal(failures.isCardLockedForSession(state, CARD_B, T0 + 1000), false);
  assert.equal(lockFor(state, CARD_A).lockedUntil, T0 + 1000 + failures.CARD_FAILURE_WINDOW_MS);
  assert.equal(state.failures.some((failure) => failure.cardKey === CARD_A), false);
});

test('only explicit failures with a verified card identity add strikes', () => {
  for (const outcome of ['unknown', 'pre_confirmation_failure', 'cancelled', 'succeeded']) {
    const next = failures.nextCardFailureState(failures.emptyCardFailureState(), { outcome }, T0);
    assert.equal(next.failures.length, 0, outcome);
    assert.equal(next.locks.length, 0, outcome);
  }
  for (const cardKey of [undefined, null, '', 'not-a-hash', '4111111111111111']) {
    const next = failures.nextCardFailureState(failures.emptyCardFailureState(), { outcome: 'explicit_failure', cardKey }, T0);
    assert.equal(next.failures.length, 0, String(cardKey));
  }
});

test('an A lock does not block B counting, and B has an independent two-failure budget', () => {
  let state = fail(fail(failures.emptyCardFailureState(), CARD_A, T0), CARD_A, T0 + 1);
  const aExpiry = lockFor(state, CARD_A).lockedUntil;
  state = fail(state, CARD_B, T0 + 2);
  assert.equal(failures.isCardLockedForSession(state, CARD_B, T0 + 2), false);
  assert.equal(state.failures.filter((failure) => failure.cardKey === CARD_B).length, 1);
  assert.equal(lockFor(state, CARD_A).lockedUntil, aExpiry);
  state = fail(state, CARD_B, T0 + 3);
  assert.equal(failures.isCardLockedForSession(state, CARD_B, T0 + 3), true);
  assert.equal(lockFor(state, CARD_A).lockedUntil, aExpiry);
  assert.equal(lockFor(state, CARD_B).lockedUntil, T0 + 3 + failures.CARD_FAILURE_WINDOW_MS);
  assert.equal(state.locks.length, 2);
});

test('A remains locked after B succeeds; a keyed success clears only B strikes', () => {
  let state = fail(fail(failures.emptyCardFailureState(), CARD_A, T0), CARD_A, T0 + 1);
  const aExpiry = lockFor(state, CARD_A).lockedUntil;
  state = fail(state, CARD_B, T0 + 2);
  const afterSuccess = failures.nextCardFailureState(state, { outcome: 'succeeded', cardKey: CARD_B }, T0 + 3);
  assert.equal(afterSuccess.failures.some((failure) => failure.cardKey === CARD_B), false);
  assert.equal(lockFor(afterSuccess, CARD_A).lockedUntil, aExpiry);
  const withoutIdentity = failures.nextCardFailureState(state, { outcome: 'succeeded' }, T0 + 3);
  assert.deepEqual(withoutIdentity, state, 'the production no-identity success path cannot clear A or guess B');
});

test('retrying locked A adds no strike and never extends or removes its lock', async () => {
  const locked = fail(fail(failures.emptyCardFailureState(), CARD_A, T0), CARD_A, T0 + 1);
  const aExpiry = lockFor(locked, CARD_A).lockedUntil;
  const result = await failures.recordExplicitCardFailureWithIdentity({
    state: locked,
    lookupCardKey: async () => CARD_A,
    now: T0 + 5000,
  });
  assert.equal(result.identified, true);
  assert.equal(result.alreadyLocked, true);
  assert.equal(result.state.failures.length, 0);
  assert.equal(lockFor(result.state, CARD_A).lockedUntil, aExpiry);
});

test('identity lookup rejection, missing identity and malformed identity add no strike', async () => {
  const state = fail(failures.emptyCardFailureState(), CARD_A, T0);
  for (const lookupCardKey of [
    async () => { throw new Error('synthetic lookup outage'); },
    async () => null,
    async () => 'not-a-card-key',
  ]) {
    const result = await failures.recordExplicitCardFailureWithIdentity({ state, lookupCardKey, now: T0 + 1000 });
    assert.equal(result.identified, false);
    assert.equal(result.cardKey, null);
    assert.deepEqual(result.state, state);
  }
});

test('same-card strikes separated by 24 hours do not combine into a lock', () => {
  let state = fail(failures.emptyCardFailureState(), CARD_A, T0);
  state = fail(state, CARD_A, T0 + failures.CARD_FAILURE_WINDOW_MS);
  assert.equal(state.failures.length, 1);
  assert.equal(state.failures[0].at, T0 + failures.CARD_FAILURE_WINDOW_MS);
  assert.equal(lockFor(state, CARD_A), undefined);
  state = fail(state, CARD_A, T0 + failures.CARD_FAILURE_WINDOW_MS + 1000);
  assert.equal(lockFor(state, CARD_A).lockedUntil, T0 + failures.CARD_FAILURE_WINDOW_MS + 1000 + failures.CARD_FAILURE_WINDOW_MS);
});

test('version-2 non-lock failedAt records migrate with identity and timestamp intact', () => {
  const store = createStorage();
  store.values.set(failures.CARD_FAILURE_SESSION_KEY, JSON.stringify({
    version: 2,
    failures: [
      { cardKey: CARD_A, failedAt: T0 - 2000 },
      { cardKey: CARD_B, failedAt: T0 - 1000 },
    ],
    lockedUntil: 0,
    lockedCardKey: null,
  }));
  const restored = failures.readCardFailureState(store, T0);
  assert.equal(restored.version, 3);
  assert.deepEqual(Array.from(restored.failures, (failure) => [failure.cardKey, failure.at]), [[CARD_A, T0 - 2000], [CARD_B, T0 - 1000]]);
  assert.equal(new Set(restored.failures.map((failure) => failure.key)).size, 2);
  failures.writeCardFailureState(store, restored, T0);
  assert.deepEqual(failures.readCardFailureState(store, T0), restored);
  const aged = failures.readCardFailureState(store, T0 + failures.CARD_FAILURE_WINDOW_MS - 1500);
  assert.deepEqual(Array.from(aged.failures, (failure) => failure.cardKey), [CARD_B]);
});

test('locks expire independently at their original timestamps', () => {
  let state = fail(fail(failures.emptyCardFailureState(), CARD_A, T0), CARD_A, T0 + 1);
  state = fail(fail(state, CARD_B, T0 + 2), CARD_B, T0 + 3);
  const aExpiry = lockFor(state, CARD_A).lockedUntil;
  const bExpiry = lockFor(state, CARD_B).lockedUntil;
  assert.equal(failures.nextCardLockExpiry(state, T0 + 4), aExpiry);
  const afterA = failures.sanitizeCardFailureState(state, aExpiry);
  assert.equal(lockFor(afterA, CARD_A), undefined);
  assert.equal(lockFor(afterA, CARD_B).lockedUntil, bExpiry);
  assert.equal(failures.isCardDisabledForSession(afterA, aExpiry), true);
  assert.equal(failures.isCardDisabledForSession(afterA, bExpiry), false);
});

test('version-2 reload migrates the existing lock without extending it', () => {
  const store = createStorage();
  store.values.set(failures.CARD_FAILURE_SESSION_KEY, JSON.stringify({
    version: 2,
    failures: [],
    lockedUntil: T0 + 50_000,
    lockedCardKey: CARD_A,
  }));
  const restored = failures.readCardFailureState(store, T0 + 1000);
  assert.equal(restored.version, 3);
  assert.equal(lockFor(restored, CARD_A).lockedUntil, T0 + 50_000);
  assert.equal(failures.isCardLockedForSession(restored, CARD_A, T0 + 50_000), false);
});

test('reload retains A and B locks plus unrelated strikes, with no sensitive fields', () => {
  const tab = createStorage();
  let state = fail(fail(failures.emptyCardFailureState(), CARD_A, T0), CARD_A, T0 + 1);
  state = fail(state, CARD_C, T0 + 2);
  failures.writeCardFailureState(tab, state, T0 + 2);
  const restored = failures.readCardFailureState(tab, T0 + 3000);
  assert.equal(lockFor(restored, CARD_A).lockedUntil, T0 + 1 + failures.CARD_FAILURE_WINDOW_MS);
  assert.equal(restored.failures.filter((failure) => failure.cardKey === CARD_C).length, 1);
  const raw = tab.values.get(failures.CARD_FAILURE_SESSION_KEY);
  assert.equal(Object.hasOwn(JSON.parse(raw), 'lockedCardKey'), false);
  assert.doesNotMatch(raw, /pan|number|last4|cvc|cvv|billing|fingerprint|cardToken|customer|email/i);
});

test('tabs are isolated and denied storage remains non-fatal', () => {
  const tabA = createStorage();
  const tabB = createStorage();
  failures.writeCardFailureState(tabA, fail(failures.emptyCardFailureState(), CARD_A, T0), T0);
  assert.equal(failures.readCardFailureState(tabA, T0).failures.length, 1);
  assert.equal(failures.readCardFailureState(tabB, T0).failures.length, 0);
  const denied = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); },
    removeItem() { throw new Error('denied'); },
  };
  assert.equal(failures.readCardFailureState(denied, T0).failures.length, 0);
  assert.doesNotThrow(() => failures.writeCardFailureState(denied, fail(failures.emptyCardFailureState(), CARD_A, T0), T0));
  assert.equal(failures.readCardFailureState(null, T0).failures.length, 0);
});

test('hostile persisted lock/failure shapes are stripped, bounded and contain only opaque hashes', () => {
  const store = createStorage();
  store.values.set(failures.CARD_FAILURE_SESSION_KEY, JSON.stringify({
    version: 3,
    failures: [
      { key: 'good_key_1', at: T0 - 1000, cardKey: CARD_A, billing: { number: '4111111111111111' } },
      { key: 'bad identity', at: T0, cardKey: CARD_B },
      { key: 'good_key_2', at: 'not-a-time', cardKey: CARD_B },
    ],
    locks: [
      { cardKey: CARD_A, lockedUntil: T0 + 10_000, cvc: '123' },
      { cardKey: '4111111111111111', lockedUntil: T0 + 20_000 },
      { cardKey: CARD_B, lockedUntil: 'not-a-time' },
    ],
  }));
  const restored = failures.readCardFailureState(store, T0);
  assert.deepEqual(Object.keys(restored.locks[0]), ['cardKey', 'lockedUntil']);
  assert.deepEqual(Object.keys(restored.failures[0] || {}), []);
  const raw = JSON.stringify(restored);
  assert.doesNotMatch(raw, /411111|billing|number|last4|cvc|cvv|fingerprint|cardToken|customer|email/i);
});

test('locked UI exposes an explicit switch entry and remounts Card Element across hide/show', () => {
  assert.match(componentSource, /const cardDisabled = hasLockedCards && !cardSwitching/);
  assert.match(componentSource, /data-testid="use-another-card"/);
  assert.match(componentSource, /onClick=\{useAnotherCard\}/);
  assert.match(componentSource, />\s*Use another card\s*</);
  const switchBody = componentSource.split('function useAnotherCard(): void {')[1].split('\n  useEffect(')[0];
  assert.doesNotMatch(switchBody, /nextCardFailureState|writeCardFailureState|removeItem|lockedUntil|locks\s*:/);
  const setupEffect = 'if (cardDisabled) {' + componentSource.split('  useEffect(() => {\n    if (cardDisabled) {')[1].split('  useEffect(() => {\n    if (previousCustomerRef')[0];
  assert.match(setupEffect, /if \(cardDisabled\)/);
  assert.match(setupEffect, /card\.mount\(CARD_CONTAINER_ID\)/);
  assert.match(setupEffect, /card\.destroy\(\)/);
  assert.match(setupEffect, /\}, \[setupAttempt, cardDisabled\]\)/);
});

test('UI uses bounded identity lookup and keeps all production endpoints Live', () => {
  assert.match(componentSource, /recordExplicitCardFailureWithIdentity/);
  assert.match(componentSource, /if \(!response\.ok\) throw new Error\('Card identity is temporarily unavailable'\)/);
  assert.match(componentSource, /This card is still locked for this checkout session/);
  assert.match(componentSource, /sdk\.init\(\{ env: 'prod', enabledElements: \['payments'\] \}\)/g);
  assert.match(routeSource, /https:\/\/api\.airwallex\.com/);
  assert.match(liveLibrarySource, /https:\/\/api\.airwallex\.com/);
});

test('success and unknown outcomes cannot erase a persisted old-card lock', () => {
  const locked = fail(fail(failures.emptyCardFailureState(), CARD_A, T0), CARD_A, T0 + 1);
  for (const outcome of ['succeeded', 'cancelled', 'unknown', 'pre_confirmation_failure']) {
    const next = failures.nextCardFailureState(locked, { outcome }, T0 + 2);
    assert.equal(lockFor(next, CARD_A).lockedUntil, lockFor(locked, CARD_A).lockedUntil, outcome);
  }
});
