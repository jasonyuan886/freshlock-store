import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const sdkPackage = JSON.parse(readFileSync(new URL('../node_modules/@airwallex/components-sdk/package.json', import.meta.url), 'utf8'));
const declarations = readFileSync(new URL('../node_modules/@airwallex/components-sdk/lib/index.d.ts', import.meta.url), 'utf8');
const component = readFileSync(new URL('../components/AirwallexPayment.tsx', import.meta.url), 'utf8');
const sourceFile = ts.createSourceFile('index.d.ts', declarations, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

function findInterface(name) {
  let match;
  function visit(node) {
    if (ts.isInterfaceDeclaration(node) && node.name.text === name) match = node;
    if (!match) ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  assert.ok(match, `Missing SDK interface ${name}`);
  return match;
}

test('Installed SDK 1.37.1 Card confirm has no device_data field in its request contract', () => {
  assert.equal(sdkPackage.version, '1.37.1');
  const request = findInterface('PaymentMethodRequestData');
  const paymentMethod = findInterface('PaymentMethodObjType');
  const cardElement = findInterface('CardElementType');
  const requestText = request.getText(sourceFile);
  const paymentMethodText = paymentMethod.getText(sourceFile);
  const cardElementText = cardElement.getText(sourceFile);

  assert.doesNotMatch(requestText, /\bdevice_data\b/);
  assert.doesNotMatch(paymentMethodText, /\bdevice_data\b/);
  assert.match(paymentMethodText, /card:\s*\{[\s\S]*?name\?: string;[\s\S]*?\};/);
  assert.match(paymentMethodText, /billing\?: Billing;/);
  assert.match(cardElementText, /confirm\(data: PaymentMethodRequestData\): Promise<Intent>;/);

  // A standalone fingerprint helper exists, but its output is not an accepted
  // CardElement.confirm argument and therefore must not be grafted onto confirm.
  assert.match(declarations, /getDeviceFingerprint: \(props: GetDeviceFingerprintRequest\) => string;/);
  assert.doesNotMatch(requestText, /getDeviceFingerprint|fingerprint/);
});

test('FreshLock keeps one SDK-managed Card confirm and no Native API device package', () => {
  const confirmCalls = (component.match(/\bcard\.confirm\s*\(/g) || []).length;
  assert.equal(confirmCalls, 1);
  assert.doesNotMatch(component, /\bdevice_data\b|getDeviceFingerprint/);
  assert.match(component, /Card Element already handles 3DS and fingerprinting/);
  const createRoute = readFileSync(new URL('../app/api/airwallex/create-intent/route.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(createRoute, /payment_intents\/confirm|device_data|cardNumber|card_number|\bcvv\b|\bcvc\b/);
});
