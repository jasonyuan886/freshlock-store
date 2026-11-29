import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function loadTsModule(relativePath) {
  const url = new URL(relativePath, import.meta.url);
  const source = readFileSync(url, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: url.pathname,
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', outputText)(() => {
    throw new Error('Pure helper unexpectedly loaded a runtime dependency');
  }, module, module.exports);
  return module.exports;
}

function parse(relativePath, kind = ts.ScriptKind.TSX) {
  const sourceText = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  const sourceFile = ts.createSourceFile(relativePath, sourceText, ts.ScriptTarget.Latest, true, kind);
  function collect(node, predicate, matches = []) {
    if (predicate(node)) matches.push(node);
    ts.forEachChild(node, (child) => { collect(child, predicate, matches); });
    return matches;
  }
  return { sourceText, sourceFile, collect: (predicate) => collect(sourceFile, predicate) };
}

function propertyNamed(name) {
  return (node) => ts.isPropertyAssignment(node) &&
    (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && node.name.text === name;
}

function loadMerchantNotificationHelpers() {
  const { sourceFile, collect } = parse('../app/api/paypal/route.ts', ts.ScriptKind.TS);
  const nodes = collect((node) => {
    if (ts.isFunctionDeclaration(node) && node.name && ['getPackingWeightKg', 'formatPackingWeight'].includes(node.name.text)) return true;
    if (ts.isVariableStatement(node)) {
      return node.declarationList.declarations.some((declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === 'ORDER_ITEM_PACKING_WEIGHT_KG');
    }
    return false;
  });
  const source = `${nodes.map((node) => node.getText(sourceFile)).join('\n')}\nmodule.exports = { getPackingWeightKg, formatPackingWeight };`;
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const module = { exports: {} };
  new Function('module', 'exports', outputText)(module, module.exports);
  return module.exports;
}

const checkout = loadTsModule('../lib/airwallex-checkout.ts');
const notification = loadMerchantNotificationHelpers();
const customer = {
  email: '  buyer@example.com ',
  firstName: '  Chase ',
  lastName: ' Customer ',
  phone: ' +1 555 0100 ',
  address: ' 123 Main St ',
  city: ' Los Angeles ',
  state: ' CA ',
  postcode: ' 90210 ',
  country: 'us',
};

test('Card confirm receives the complete real billing object at payment_method.billing', () => {
  assert.deepEqual(checkout.buildCardPaymentMethod(customer), {
    card: { name: 'Chase Customer' },
    billing: {
      email: 'buyer@example.com',
      phone_number: '+1 555 0100',
      first_name: 'Chase',
      last_name: 'Customer',
      address: {
        country_code: 'US',
        city: 'Los Angeles',
        state: 'CA',
        street: '123 Main St',
        postcode: '90210',
      },
    },
  });
});

test('HPP fallback collects billing data and offers card plus Google Pay, never Apple Pay', () => {
  const options = checkout.buildHostedCheckoutOptions({
    intentId: 'int_123', clientSecret: 'secret_123', orderNumber: 'A/B 1', country: 'ca',
  });
  assert.equal(options.country_code, 'CA');
  assert.deepEqual(options.methods, ['card', 'googlepay']);
  assert.deepEqual(options.requiredBillingContactFields, ['name', 'email', 'country_code', 'address', 'phone']);
  assert.equal(options.applePayRequestOptions, undefined);
  assert.equal(options.failUrl, undefined);
  assert.match(options.successUrl, /order_number=A%2FB%201$/);
});

test('Dedicated Google Pay route excludes card and Apple Pay without handling a Google token', () => {
  const options = checkout.buildHostedCheckoutOptions({
    intentId: 'int_123', clientSecret: 'secret_123', orderNumber: 'ORDER1', country: 'US', googlePayOnly: true,
  });
  assert.deepEqual(options.methods, ['googlepay']);
  assert.equal(options.applePayRequestOptions, undefined);
  assert.equal(options.failUrl, undefined);
});

test('Form validation blocks missing billing fields before creating an intent', () => {
  assert.equal(checkout.validateAirwallexCustomer(customer), null);
  assert.equal(checkout.validateAirwallexCustomer({ ...customer, phone: '' }).field, 'phone');
  assert.equal(checkout.validateAirwallexCustomer({ ...customer, email: 'bad' }).field, 'email');
});

test('Only explicit declines enter retry UI; network and unknown errors remain unverified', () => {
  assert.equal(checkout.isExplicitPaymentFailure({ code: 'payment_method_declined' }), true);
  assert.equal(checkout.isExplicitPaymentFailure({ code: 'authentication_failed' }), true);
  assert.equal(checkout.isExplicitPaymentFailure(new TypeError('fetch failed')), false);
  assert.equal(checkout.isExplicitPaymentFailure({ code: 'network_error' }), false);
});

test('Packing weights use exact SKU mappings and quantities', () => {
  assert.equal(notification.getPackingWeightKg('freshlock-starter-kit'), 1.25);
  assert.equal(notification.getPackingWeightKg('freshlock-pro'), 0.75);
  assert.equal(notification.formatPackingWeight('freshlock-starter-kit', 2), 'Packing weight: 2.50kg total (1.25kg each)');
  assert.equal(notification.formatPackingWeight('freshlock-pro', '3'), 'Packing weight: 2.25kg total (0.75kg each)');
  assert.equal(notification.getPackingWeightKg('vacuum-seal-bags-30-pack'), null);
  assert.equal(notification.formatPackingWeight('vacuum-seal-bags-30-pack', 1), 'Packing weight: not specified');
});

test('Card Element is mounted once per setup, cleaned up, and uses the explicit 3DS container', () => {
  const { sourceFile, collect } = parse('../components/AirwallexPayment.tsx');
  const createCard = collect((node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'createElement' && node.arguments[0] && ts.isStringLiteral(node.arguments[0]) &&
    node.arguments[0].text === 'card');
  assert.equal(createCard.length, 1);
  const options = createCard[0].arguments[1];
  assert.ok(options && ts.isObjectLiteralExpression(options));
  assert.ok(options.properties.some(propertyNamed('authFormContainer')));

  const mounts = collect((node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'mount');
  const destroys = collect((node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'destroy');
  assert.equal(mounts.length, 1);
  assert.equal(destroys.length, 1);
  assert.ok(ts.isReturnStatement(collect((node) => ts.isReturnStatement(node) && node.expression && ts.isArrowFunction(node.expression))[0]));
  assert.ok(sourceFile);
});

test('Card flow contains exactly one browser confirm and no manual Native API device package', () => {
  const { sourceText, collect } = parse('../components/AirwallexPayment.tsx');
  const confirms = collect((node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'confirm');
  assert.equal(confirms.length, 1);
  const request = confirms[0].arguments[0];
  assert.ok(request && ts.isObjectLiteralExpression(request));
  for (const field of ['intent_id', 'client_secret', 'payment_method']) {
    assert.ok(request.properties.some(propertyNamed(field)), `Missing ${field}`);
  }
  assert.equal(sourceText.includes('getDeviceFingerprint('), false);
  assert.equal(sourceText.includes('device_data'), false);
  assert.equal(sourceText.includes('/api/airwallex/confirm'), false);
  assert.match(sourceText, /event\.detail\.completed/);
});

test('Failure recovery has the required copy and PayPal switch; unknown outcomes cannot resubmit', () => {
  const { sourceText } = parse('../components/AirwallexPayment.tsx');
  assert.match(sourceText, /Your bank may ask you to verify this purchase with a code or app approval — that&apos;s normal, just follow the prompt\./);
  assert.match(sourceText, /Payment didn&apos;t go through/);
  assert.match(sourceText, />\s*Try again\s*</);
  assert.match(sourceText, />\s*Or pay with PayPal\s*</);
  assert.match(sourceText, /phase === 'unverified' \|\| !validateForm/);
  assert.match(sourceText, /paymentLocked \|\| !cardReady/);
  assert.match(sourceText, /Do not submit another payment/);
  assert.match(sourceText, /confirmationStarted/);
});

test('Checkout parent locks both channels while Airwallex is confirming or unverified', () => {
  const { sourceText, sourceFile, collect } = parse('../app/checkout/page.tsx');
  assert.equal((sourceText.match(/disabled=\{airwallexLocked\}/g) || []).length, 2);
  assert.match(sourceText, /onPaymentLockChange=\{handleAirwallexLockChange\}/);
  assert.match(sourceText, /Please do not start another payment/);

  const component = parse('../components/AirwallexPayment.tsx');
  assert.match(component.sourceText, /props\.onPaymentLockChange\(paymentLocked\)/);
  assert.match(component.sourceText, /props\.onPaymentLockChange\(false\)/);
  assert.match(component.sourceText, /const paymentLocked = processing \|\| phase === 'unverified'/);
  assert.ok(sourceFile && collect);
});

test('Checkout removes the duplicate Airwallex submit button and keeps PayPal props intact', () => {
  const { sourceText, sourceFile, collect } = parse('../app/checkout/page.tsx');
  const airwallex = collect((node) => (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(sourceFile) === 'AirwallexPayment');
  assert.equal(airwallex.length, 1);
  assert.ok(airwallex[0].attributes.properties.some((node) => ts.isJsxAttribute(node) && node.name.getText(sourceFile) === 'onUsePayPal'));
  assert.equal(sourceText.includes('`Pay $${total.toFixed(2)} USD`'), false);
  for (const prop of ['items', 'totalPrice', 'shipping', 'shippingMethod', 'couponCode', 'shippingInfo', 'contactEmail', 'onSuccess', 'onError']) {
    assert.ok(sourceText.includes(`${prop}=`), `PayPal prop ${prop} missing`);
  }
});

test('Airwallex polling timeout is unverified, not a decline or a retry invitation', () => {
  const { sourceText } = parse('../app/checkout/success/page.tsx');
  assert.match(sourceText, /'unverified' \| 'success'/);
  assert.match(sourceText, /Polling exhaustion only means the server could not confirm payment/);
  assert.match(sourceText, /Payment status needs checking/);
  assert.match(sourceText, /Please do not submit another payment/);
});

test('NEW ORDER uses SKU weights and replaces the obsolete extra-bags reminder', () => {
  const { sourceText } = parse('../app/api/paypal/route.ts', ts.ScriptKind.TS);
  assert.match(sourceText, /formatPackingWeight\(item\.sku, item\.quantity\)/);
  assert.match(sourceText, /item\.name\} &times;\$\{item\.quantity/);
  assert.match(sourceText, /white round foam in the valve must stay in place/);
  assert.match(sourceText, /阀门白海绵垫勿丢/);
  assert.equal(sourceText.includes('add 5 extra medium + 5 extra large bags'), false);
  assert.equal(sourceText.includes('Packing reminder: 1.5kg parcel'), false);
});
