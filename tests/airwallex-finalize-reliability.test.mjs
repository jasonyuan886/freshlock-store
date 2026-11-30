import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORDER_PATH = 'orders/airwallex/FL-TEST-CLAIM.json';

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function loadTsModule(relativePath, mocks, context) {
  const filename = path.join(ROOT, relativePath);
  const source = fs.readFileSync(filename, 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
    fileName: filename,
    reportDiagnostics: true,
  });
  const errors = (output.diagnostics || []).filter((d) => d.category === ts.DiagnosticCategory.Error);
  assert.equal(errors.length, 0, `${relativePath} must transpile without errors`);
  const module = { exports: {} };
  const localRequire = (id) => {
    if (Object.prototype.hasOwnProperty.call(mocks, id)) return mocks[id];
    throw new Error(`Unexpected module in ${relativePath}: ${id}`);
  };
  const wrapper = vm.runInNewContext(
    `(function (exports, require, module) { ${output.outputText}\n })`,
    context,
    { filename },
  );
  wrapper(module.exports, localRequire, module);
  return module.exports;
}

function baseRecord(overrides = {}) {
  return {
    order_number: 'FL-TEST-CLAIM',
    payment_intent_id: 'pi_test_succeeded',
    status: 'PENDING',
    amount_cents: 14900,
    subtotal: 149,
    shipping: 0,
    discount: 0,
    total: 149,
    currency: 'USD',
    items: [
      {
        slug: 'freshlock-starter-kit',
        name: 'FreshLock Starter Kit (Sealer + 30 Bags)',
        price: 99,
        quantity: 1,
      },
    ],
    customer: {
      email: 'buyer@example.com',
      first_name: 'Test',
      last_name: 'Buyer',
      phone: '+15550000000',
    },
    shipping_address: {
      address: '1 Test Street',
      city: 'Austin',
      state: 'TX',
      postal_code: '78701',
      country: 'US',
    },
    created_at: '2026-12-01T00:00:00.000Z',
    ...clone(overrides),
  };
}

function githubResponse(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return clone(data); },
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

async function waitFor(predicate, label) {
  for (let i = 0; i < 30; i += 1) {
    if (predicate()) return;
    await tick();
  }
  assert.fail(`Timed out waiting for ${label}`);
}

function createHarness(initialRecord, options = {}) {
  const remote = { sha: 'sha-1', record: clone(initialRecord) };
  let version = 1;
  let claimSaveFailures = options.failClaimSave ? 1 : 0;
  let completionSaveFailures = options.failCompletionSave ? 1 : 0;
  let uuid = 0;
  const writes = [];
  const requests = [];
  const emails = [];
  const emailObservedStates = [];
  const ga4Calls = [];
  const errors = [];

  const fetchMock = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    requests.push({ method, url, headers: init.headers || {} });
    await tick();
    if (method === 'GET') {
      return githubResponse(200, {
        content: Buffer.from(JSON.stringify(remote.record), 'utf8').toString('base64'),
        sha: remote.sha,
      });
    }
    assert.equal(method, 'PUT');
    const body = JSON.parse(init.body);
    const nextRecord = JSON.parse(Buffer.from(body.content, 'base64').toString('utf8'));
    const nextStatus = nextRecord.confirmation_email_status;
    if (nextStatus === 'sending' && claimSaveFailures > 0) {
      claimSaveFailures -= 1;
      return githubResponse(500, { message: 'injected claim persistence failure' });
    }
    if ((nextStatus === 'sent' || nextStatus === 'failed') && completionSaveFailures > 0) {
      completionSaveFailures -= 1;
      return githubResponse(500, { message: 'injected completion persistence failure' });
    }

    // Force concurrent claimants to use the same base SHA before either PUT completes.
    await tick();
    if (body.sha !== remote.sha) {
      return githubResponse(409, { message: 'sha conflict' });
    }
    version += 1;
    remote.sha = `sha-${version}`;
    remote.record = nextRecord;
    writes.push({ record: clone(nextRecord), body, revision: remote.sha });
    return githubResponse(200, { content: { sha: remote.sha } });
  };

  const context = {
    Buffer,
    console: {
      log() {},
      warn() {},
      error(...args) { errors.push(args.map((arg) => arg?.message ? `${arg.name}: ${arg.message}` : String(arg))); },
    },
    crypto: { randomUUID: () => `claim-${++uuid}` },
    fetch: fetchMock,
    process: {
      env: {
        GITHUB_TOKEN: 'fake-test-token',
        GITHUB_OWNER: 'test-owner',
        GITHUB_REPO: 'test-repo',
        GITHUB_BRANCH: 'main',
        SMTP_HOST: 'smtp.example.com',
        SMTP_PORT: '587',
        SMTP_USER: 'sender@example.com',
        SMTP_PASS: 'fake-smtp-password',
        CONTACT_TO_EMAIL: 'merchant@example.com',
        NEXT_PUBLIC_SITE_URL: 'https://www.freshlocksealer.com',
      },
    },
    setTimeout,
    clearTimeout,
    URLSearchParams,
  };

  const store = loadTsModule('lib/airwallex-order-store.ts', {
    '@/lib/airwallex': { airwallexOrderPath: () => ORDER_PATH },
  }, context);

  let releaseCustomerEmail = null;
  const smtp = {
    async sendEmail(mail) {
      emails.push(clone(mail));
      if (mail.to === initialRecord.customer.email) {
        emailObservedStates.push(remote.record.confirmation_email_status);
        if (options.holdCustomerEmail) {
          await new Promise((resolve) => { releaseCustomerEmail = resolve; });
        }
        if (options.failCustomerEmail) throw new Error('injected SMTP failure');
      }
      return { messageId: `mock-${emails.length}` };
    },
  };
  const ga4 = {
    async sendServerPurchaseEvent(args) {
      ga4Calls.push(clone(args));
      return { status: 'sent' };
    },
  };
  const airwallex = {
    async getAirwallexPaymentIntent(orderNumber) {
      assert.equal(orderNumber, initialRecord.order_number);
      return options.intent || {
        id: initialRecord.payment_intent_id,
        status: 'SUCCEEDED',
        amount: initialRecord.total,
        currency: initialRecord.currency,
        merchantOrderId: initialRecord.order_number,
        metadata: { merchant_order_id: initialRecord.order_number },
      };
    },
  };

  const finalizeModule = loadTsModule('lib/airwallex-finalize.ts', {
    '@/lib/airwallex': airwallex,
    '@/lib/airwallex-order-store': store,
    '@/lib/smtp': smtp,
    '@/lib/ga4-server': ga4,
  }, context);

  return {
    remote,
    writes,
    requests,
    emails,
    emailObservedStates,
    ga4Calls,
    errors,
    finalize: () => finalizeModule.finalizeAirwallexOrder(initialRecord.order_number),
    releaseCustomerEmail: () => releaseCustomerEmail?.(),
  };
}

function customerMail(harness) {
  return harness.emails.find((mail) => mail.to === 'buyer@example.com');
}

test('Task7: customer confirmation retains names/quantities and uses exact per-SKU packing weights', async () => {
  const record = baseRecord({
    items: [
      { slug: 'freshlock-starter-kit', name: 'FreshLock Starter Kit (Sealer + 30 Bags)', price: 99, quantity: 2 },
      { slug: 'freshlock-pro', name: 'FreshLock Pro (Sealer + 10 Bags)', price: 79, quantity: 3 },
      { slug: 'freshlock-bag-30', name: '30 Extra Bags', price: 20, quantity: 1 },
    ],
  });
  const h = createHarness(record);
  const result = await h.finalize();
  assert.equal(result.paid, true);
  assert.equal(result.confirmationEmailStatus, 'sent', JSON.stringify({ result, requests: h.requests, errors: h.errors }));
  assert.equal(h.emails.length, 2, 'fresh payment sends customer + unchanged internal notification');
  const mail = customerMail(h);
  assert.ok(mail);
  for (const body of [mail.html, mail.text]) {
    assert.match(body, /FreshLock Starter Kit \(Sealer \+ 30 Bags\)/);
    assert.match(body, /FreshLock Pro \(Sealer \+ 10 Bags\)/);
    assert.match(body, /× 2/);
    assert.match(body, /× 3/);
    assert.match(body, /2\.50kg \(2 × 1\.25kg\)/);
    assert.match(body, /2\.25kg \(3 × 0\.75kg\)/);
    assert.match(body, /30 Extra Bags × 1/);
    assert.doesNotMatch(body, /Packing weight not specified/, 'unmapped refills omit the internal weight note');
    assert.match(body, /Tell the customer the white round foam in the valve must stay in place/);
    assert.match(body, /阀门白海绵垫勿丢/);
    assert.doesNotMatch(body, /Add 5 extra bags to my order|add 5 extra bags to my order/i);
  }
  assert.deepEqual(h.emailObservedStates, ['sending'], 'claim is durable before SMTP starts');
  assert.deepEqual(h.writes.map((w) => w.record.confirmation_email_status), ['sending', 'sent']);
  assert.equal(h.writes[0].body.sha, 'sha-1', 'claim is conditional on the preceding read revision');
  assert.equal(h.writes[1].body.sha, h.writes[0].revision, 'completion is conditional on the claim revision');
  const admin = h.emails.find((mail) => mail.to === 'merchant@example.com');
  assert.ok(admin);
  assert.doesNotMatch(admin.html, /Packing reminder|white round foam|Packing weight/, 'internal NEW ORDER template is unchanged');
});

test('Task8: PAID + sent is terminal and never resends email or purchase', async () => {
  const h = createHarness(baseRecord({ status: 'PAID', confirmation_email_status: 'sent', paid_at: '2026-12-01T00:01:00.000Z' }));
  const result = await h.finalize();
  assert.equal(result.confirmationEmailStatus, 'sent');
  assert.equal(h.emails.length, 0);
  assert.equal(h.ga4Calls.length, 0);
  assert.equal(h.writes.length, 0);
});

test('Task8: explicit failed customer email retries, then becomes sent without duplicating admin/GA4', async () => {
  const h = createHarness(baseRecord({ status: 'PAID', confirmation_email_status: 'failed', paid_at: '2026-12-01T00:01:00.000Z' }));
  const first = await h.finalize();
  assert.equal(first.confirmationEmailStatus, 'sent');
  assert.equal(h.emails.length, 1);
  assert.ok(customerMail(h));
  assert.equal(h.ga4Calls.length, 0);
  assert.equal(h.remote.record.confirmation_email_status, 'sent');
  assert.equal(h.remote.record.confirmation_email_attempts, 1);
  assert.ok(h.remote.record.confirmation_email_claim_id);
  assert.ok(h.remote.record.confirmation_email_claimed_at);

  const second = await h.finalize();
  assert.equal(second.confirmationEmailStatus, 'sent');
  assert.equal(h.emails.length, 1, 'successful retry is also terminal on reentry');
  assert.equal(h.ga4Calls.length, 0);
});

test('Task8: PAID pending, skipped and legacy missing email status require reconciliation, never automatic resend', async () => {
  for (const state of ['pending', 'skipped', undefined]) {
    const record = baseRecord({ status: 'PAID', paid_at: '2026-12-01T00:01:00.000Z' });
    if (state === undefined) delete record.confirmation_email_status;
    else record.confirmation_email_status = state;
    const h = createHarness(record);
    const result = await h.finalize();
    assert.equal(result.confirmationEmailStatus, 'skipped');
    assert.equal(h.emails.length, 0, `must not infer non-delivery from ${String(state)}`);
    assert.equal(h.ga4Calls.length, 0, 'ambiguous historical state does not emit a fresh purchase');
    assert.equal(h.writes.length, 0, 'ambiguous historical state is not rewritten');
    assert.equal(h.remote.record.confirmation_email_status, state);
    await h.finalize();
    assert.equal(h.emails.length, 0);
  }
});

test('Task8/Task9: fresh PENDING payment emits one correctly typed purchase and one internal notice', async () => {
  const h = createHarness(baseRecord());
  const result = await h.finalize();
  assert.equal(result.confirmationEmailStatus, 'sent');
  assert.equal(h.emails.length, 2);
  assert.equal(h.ga4Calls.length, 1);
  assert.deepEqual(h.ga4Calls[0], {
    orderId: 'FL-TEST-CLAIM',
    value: 149,
    currency: 'USD',
    items: [{
      item_id: 'freshlock-starter-kit',
      item_name: 'FreshLock Starter Kit (Sealer + 30 Bags)',
      price: 99,
      quantity: 1,
      item_category: 'sealer',
    }],
    cookieHeader: null,
  });
  assert.equal('attribution' in h.ga4Calls[0], false);
  assert.equal(h.remote.record.status, 'PAID');
});

test('Task8: SMTP failure persists failed and allows an explicit later retry', async () => {
  const h = createHarness(
    baseRecord({ status: 'PAID', confirmation_email_status: 'failed', paid_at: '2026-12-01T00:01:00.000Z' }),
    { failCustomerEmail: true },
  );
  const result = await h.finalize();
  assert.equal(result.confirmationEmailStatus, 'failed');
  assert.equal(h.emails.length, 1);
  assert.equal(h.remote.record.confirmation_email_status, 'failed');
  assert.deepEqual(h.writes.map((w) => w.record.confirmation_email_status), ['sending', 'failed']);
  assert.equal(h.ga4Calls.length, 0);
});

test('Task8: failed claim persistence means zero SMTP, admin and GA4 side effects', async () => {
  const h = createHarness(
    baseRecord({ status: 'PAID', confirmation_email_status: 'failed', paid_at: '2026-12-01T00:01:00.000Z' }),
    { failClaimSave: true },
  );
  const result = await h.finalize();
  assert.equal(result.confirmationEmailStatus, 'failed');
  assert.equal(h.remote.record.confirmation_email_status, 'failed');
  assert.equal(h.emails.length, 0);
  assert.equal(h.ga4Calls.length, 0);
  assert.equal(h.writes.length, 0);
  assert.match(String(h.errors.at(-1)?.[0]), /claim save failed/);
});

test('Task8: concurrent webhook/success-page entry has one CAS winner and one purchase', async () => {
  const h = createHarness(baseRecord());
  const results = await Promise.all([h.finalize(), h.finalize()]);
  assert.deepEqual(results.map((r) => r.confirmationEmailStatus).sort(), ['sent', 'skipped']);
  assert.equal(h.emails.filter((mail) => mail.to === 'buyer@example.com').length, 1);
  assert.equal(h.emails.filter((mail) => mail.to === 'merchant@example.com').length, 1);
  assert.equal(h.ga4Calls.length, 1);
  assert.equal(h.remote.record.confirmation_email_status, 'sent');
  assert.equal(h.remote.record.confirmation_email_attempts, 1);
  assert.ok(h.requests.some((r) => r.method === 'PUT'));

  await h.finalize();
  assert.equal(h.emails.length, 2);
  assert.equal(h.ga4Calls.length, 1);
});

test('Task8: PAID + sending, including an old claim, never hot-retries', async () => {
  const record = baseRecord({
    status: 'PAID',
    confirmation_email_status: 'sending',
    confirmation_email_claim_id: 'old-claim',
    confirmation_email_claimed_at: '2020-01-01T00:00:00.000Z',
    paid_at: '2020-01-01T00:00:00.000Z',
  });
  const h = createHarness(record);
  const result = await h.finalize();
  assert.equal(result.confirmationEmailStatus, 'skipped');
  assert.equal(h.emails.length, 0);
  assert.equal(h.ga4Calls.length, 0);
  assert.equal(h.writes.length, 0);
  assert.equal(h.remote.record.confirmation_email_claim_id, 'old-claim');
});

test('Task8: reentry while SMTP is in flight sees durable sending and does not send', async () => {
  const h = createHarness(baseRecord(), { holdCustomerEmail: true });
  const firstPromise = h.finalize();
  await waitFor(() => h.emails.length === 1, 'customer SMTP call');
  assert.equal(h.remote.record.confirmation_email_status, 'sending');
  const reentry = await h.finalize();
  assert.equal(reentry.confirmationEmailStatus, 'skipped');
  assert.equal(h.emails.length, 1);
  assert.equal(h.ga4Calls.length, 0);
  h.releaseCustomerEmail();
  const first = await firstPromise;
  assert.equal(first.confirmationEmailStatus, 'sent');
  assert.equal(h.remote.record.confirmation_email_status, 'sent');
  assert.equal(h.emails.length, 2);
  assert.equal(h.ga4Calls.length, 1);
});

test('Task8: SMTP success + completion-save failure leaves sending and suppresses duplicates', async () => {
  const h = createHarness(
    baseRecord({ status: 'PAID', confirmation_email_status: 'failed', paid_at: '2026-12-01T00:01:00.000Z' }),
    { failCompletionSave: true },
  );
  const first = await h.finalize();
  assert.equal(first.confirmationEmailStatus, 'sent', 'SMTP did succeed in this invocation');
  assert.equal(h.emails.length, 1);
  assert.equal(h.remote.record.confirmation_email_status, 'sending', 'durable claim remains conservative');
  assert.deepEqual(h.writes.map((w) => w.record.confirmation_email_status), ['sending']);
  assert.match(String(h.errors.at(-1)?.[0]), /completion save failed/);

  const second = await h.finalize();
  assert.equal(second.confirmationEmailStatus, 'skipped');
  assert.equal(h.emails.length, 1, 'no duplicate after ambiguous SMTP completion');
  assert.equal(h.ga4Calls.length, 0);
});

test('Task8/Task9: fresh payment with completion-save failure cannot duplicate email or purchase', async () => {
  const h = createHarness(baseRecord(), { failCompletionSave: true });
  const first = await h.finalize();
  assert.equal(first.confirmationEmailStatus, 'sent');
  assert.equal(h.remote.record.confirmation_email_status, 'sending');
  assert.equal(h.emails.length, 2);
  assert.equal(h.ga4Calls.length, 1);

  const second = await h.finalize();
  assert.equal(second.confirmationEmailStatus, 'skipped');
  assert.equal(h.emails.length, 2);
  assert.equal(h.ga4Calls.length, 1);
});

test('Task9: existing GA4 helper sends Airwallex transaction/value/currency/items with stable fallback client', async () => {
  const calls = [];
  const context = {
    console: { log() {}, warn() {}, error() {} },
    process: { env: { GA4_MEASUREMENT_ID: 'G-TEST', GA4_API_SECRET: 'secret' } },
    Buffer,
    AbortController,
    setTimeout,
    clearTimeout,
    URLSearchParams,
    fetch: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return { ok: true, status: 200, async text() { return ''; } };
    },
  };
  const ga4 = loadTsModule('lib/ga4-server.ts', {}, context);
  const result = await ga4.sendServerPurchaseEvent({
    orderId: 'FL-TEST-CLAIM',
    value: 149,
    currency: 'USD',
    items: [{ item_id: 'freshlock-starter-kit', item_name: 'FreshLock Starter Kit', price: 99, quantity: 1 }],
    cookieHeader: null,
  });
  assert.equal(result, 'sent');
  assert.equal(calls.length, 1);
  const event = calls[0].body.events[0];
  assert.equal(event.name, 'purchase');
  assert.deepEqual(event.params, {
    transaction_id: 'FL-TEST-CLAIM',
    value: 149,
    currency: 'USD',
    items: [{ item_id: 'freshlock-starter-kit', item_name: 'FreshLock Starter Kit', price: 99, quantity: 1 }],
  });
  assert.equal(calls[0].body.client_id, 'order.FL-TEST-CLAIM');
});
