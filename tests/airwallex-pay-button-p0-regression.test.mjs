import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function parse(relativePath) {
  const sourceText = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  const sourceFile = ts.createSourceFile(relativePath, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  function collect(node, predicate, matches = []) {
    if (predicate(node)) matches.push(node);
    ts.forEachChild(node, (child) => { collect(child, predicate, matches); });
    return matches;
  }
  return { sourceText, sourceFile, collect: (predicate) => collect(sourceFile, predicate) };
}

function cardEventCallback(component, eventName) {
  const { sourceFile, collect } = component;
  const calls = collect((node) => ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'card' &&
    node.expression.name.text === 'on' &&
    node.arguments.length >= 2 && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === eventName);
  assert.equal(calls.length, 1, `expected one card ${eventName} listener`);
  const callback = calls[0].arguments[1];
  assert.ok(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback));
  return callback.body.getText(sourceFile);
}

const component = parse('../components/AirwallexPayment.tsx');
const checkout = parse('../app/checkout/page.tsx');

test('A completed Card Element is an interactive fallback without weakening payment locks or hosted Google Pay', () => {
  assert.match(component.sourceText, /disabled=\{paymentLocked \|\| !isCardElementInteractive\(cardReady, cardComplete\)\}/);
  assert.match(cardEventCallback(component, 'ready'), /setCardReady\(true\)/);
  assert.doesNotMatch(cardEventCallback(component, 'change'), /setCardReady\(/,
    'The change handler must not invent a ready event; completed is an independent interactive signal.');
  const start = component.collect((node) => ts.isFunctionDeclaration(node) && node.name?.text === 'startCardPayment');
  assert.equal(start.length, 1);
  const body = start[0].body.getText(component.sourceFile);
  assert.match(body, /if \(!card \|\| !isCardElementInteractive\(cardReady, cardComplete\)\)/);
  assert.ok(body.indexOf('if (!cardComplete)') > body.indexOf('if (!card ||'),
    'The complete-card submission guard must remain after the interactive guard.');
  assert.match(component.sourceText, /onClick=\{\(\) => void startHostedPayment\(true\)\}/);
  assert.match(component.sourceText, /const paymentLocked = processing \|\| phase === 'unverified'/);
});

test('The ready-or-completed helper rejects an unmounted or incomplete card and accepts either valid interactive signal', () => {
  const helper = component.collect((node) => ts.isFunctionDeclaration(node) && node.name?.text === 'isCardElementInteractive');
  assert.equal(helper.length, 1);
  const js = ts.transpileModule(helper[0].getText(component.sourceFile), {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const isInteractive = new Function(`${js}; return isCardElementInteractive;`)();
  assert.equal(isInteractive(false, false), false);
  assert.equal(isInteractive(true, false), true);
  assert.equal(isInteractive(false, true), true);
  assert.equal(isInteractive(true, true), true);
});

test('Card change consumes the live SDK detail.complete field for complete and incomplete input', () => {
  const callback = cardEventCallback(component, 'change');
  const js = ts.transpileModule(callback, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText;
  function runChange(detail) {
    const completionStates = [];
    const clearedMessages = [];
    new Function('event', 'cancelled', 'setCardComplete', 'setFormMessage', js)(
      { detail }, false,
      (value) => completionStates.push(value),
      (value) => clearedMessages.push(value),
    );
    return { completionStates, clearedMessages };
  }
  assert.deepEqual(runChange({ type: 'card', complete: true, empty: false }), {
    completionStates: [true], clearedMessages: [''],
  });
  assert.deepEqual(runChange({ type: 'card', complete: false, empty: true }), {
    completionStates: [false], clearedMessages: [],
  });
  assert.deepEqual(runChange({ type: 'card', completed: true, empty: false }), {
    completionStates: [false], clearedMessages: [],
  }, 'the declaration-only completed field must not mask the live SDK contract');
});

test('Rebuilding Card Element clears stale ready and completed state', () => {
  assert.match(component.sourceText, /let cancelled = false;\s+setCardReady\(false\);\s+setCardComplete\(false\);/);
  const reload = component.sourceText.indexOf('Reload card form');
  const setupError = component.sourceText.lastIndexOf('setSetupError', reload);
  const reloadBlock = component.sourceText.slice(setupError, reload);
  assert.match(reloadBlock, /setCardReady\(false\);\s+setCardComplete\(false\);\s+setSetupAttempt/);
});

test('Customer validation produces inline field errors, a valid retry clears them, and the first error receives focus', () => {
  const validate = component.collect((node) => ts.isFunctionDeclaration(node) && node.name?.text === 'validateForm');
  assert.equal(validate.length, 1);
  const body = validate[0].body.getText(component.sourceFile);
  assert.match(body, /props\.onValidationError\(validation\)/);
  assert.match(body, /props\.onValidationError\(null\)/);
  assert.match(body, /focusCheckoutField\(validation\.field\)/);
  assert.match(component.sourceText, /input\?\.scrollIntoView\(\{ behavior: 'smooth', block: 'center' \}\)/);
  assert.match(component.sourceText, /window\.setTimeout\(\(\) => input\?\.focus\(\), 300\)/);
});

test('Error summary and disabled explanation render immediately above Pay by Card', () => {
  assert.match(component.sourceText, /const payHelpMessage = formMessage/);
  assert.match(component.sourceText, /id="airwallex-pay-help"/);
  assert.match(component.sourceText, /Enter your card details to enable Pay by Card/);
  assert.match(component.sourceText, /aria-describedby=\{payHelpMessage \? 'airwallex-pay-help' : undefined\}/);
  const help = component.sourceText.indexOf('id="airwallex-pay-help"');
  const button = component.sourceText.indexOf('disabled={paymentLocked || !isCardElementInteractive(cardReady, cardComplete)}');
  assert.ok(help >= 0 && button > help && button - help < 1200, 'pay help must be immediately above the Pay button');
});

test('Incomplete card submission scrolls to and focuses Card Element without creating an intent', () => {
  const incomplete = component.sourceText.indexOf("setFormMessage('Please complete your card details before paying.');");
  const begin = component.sourceText.indexOf('const attempt = beginAttempt();', incomplete);
  assert.ok(incomplete > 0 && begin > incomplete);
  const branch = component.sourceText.slice(incomplete, begin);
  assert.match(branch, /container\?\.scrollIntoView\(\{ behavior: 'smooth', block: 'center' \}\)/);
  assert.match(branch, /cardRef\.current\?\.focus\(\)/);
  assert.doesNotMatch(branch, /ensureIntent|create-intent|confirm\(/);
});

test('Checkout renders and clears field-level errors and moves cancellation notice out of the page-top error', () => {
  assert.match(checkout.sourceText, /onValidationError=\{handleAirwallexValidationError\}/);
  assert.match(checkout.sourceText, /setAirwallexFieldError\(current => current\?\.field === field \? null : current\)/);
  assert.match(component.sourceText, /previousCustomerRef\.current = customer/);
  for (const field of ['firstName', 'lastName', 'email', 'phone', 'address', 'city', 'state', 'postcode', 'country']) {
    assert.match(checkout.sourceText, new RegExp(`renderAirwallexFieldError\\('${field}'\\)`), `missing inline error for ${field}`);
  }
  assert.match(checkout.sourceText, /setAirwallexNotice\('Airwallex checkout was cancelled/);
  assert.doesNotMatch(checkout.sourceText, /setError\('Airwallex checkout was cancelled/);
  assert.match(checkout.sourceText, /airwallexNotice && \(/);
});

test('Card Element mounts before registering its DOM-backed ready and change listeners', () => {
  const mount = component.sourceText.indexOf('card.mount(CARD_CONTAINER_ID);');
  const ready = component.sourceText.indexOf("card.on('ready'");
  const change = component.sourceText.indexOf("card.on('change'");
  assert.ok(mount >= 0 && ready >= 0 && change >= 0, 'expected mount, ready and change calls');
  assert.ok(mount < ready, 'mount must happen before ready listener registration so the SDK can bind the DOM event');
  assert.ok(mount < change, 'mount must happen before change listener registration so the SDK can bind the DOM event');
});

test('PayPal radio and fallback callback remain the original production logic', () => {
  assert.match(checkout.sourceText, /onChange=\{\(e\) => setPaymentMethod\(e\.target\.value\)\}/);
  assert.match(checkout.sourceText, /onUsePayPal=\{\(\) => \{\s+setProcessing\(false\);\s+setAirwallexLocked\(false\);\s+setPaymentMethod\('paypal'\);\s+\}\}/);
});
