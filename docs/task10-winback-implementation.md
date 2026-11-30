# Task 10 — Abandoned-cart winback implementation

## Status and safety boundary

Implemented as a new, framework-independent TypeScript module with targeted mocked tests.

**Not enabled in production.** This change does not add a cron/schedule, SMTP transport, real delivery, payment call, PayPal invoice creation, or a production storage adapter. The default execution mode is `dry-run`.

Files added:

- `lib/abandoned-cart-winback.ts`
- `tests/abandoned-cart-winback.test.mjs`
- `docs/task10-winback-implementation.md`

Intentionally unchanged:

- `app/api/abandoned-cart/route.ts` and its existing recovery email path
- `components/AirwallexPayment.tsx`
- `lib/airwallex-finalize.ts`, `lib/airwallex.ts`, `lib/airwallex-checkout.ts`
- `app/api/airwallex/create-intent/route.ts`
- PayPal, Google Pay, Feed, SEO, AdBeacon, and blog code

## Public entry points

### `previousEasternDayWindow(now)`

Returns the previous complete calendar day in `America/New_York`:

```ts
{
  localDate: 'YYYY-MM-DD',
  startUtc: '...', // inclusive
  endUtc: '...',   // exclusive
}
```

The conversion uses `Intl.DateTimeFormat`, not a fixed `-05:00` offset. EDT, EST, daylight-saving transitions, month boundaries, and year boundaries are covered by tests.

`WINBACK_SCHEDULE` describes the intended external trigger as 19:00 US Eastern. It is only a constant; **no scheduler has been installed**. At that trigger, the module selects captures from the preceding Eastern natural day.

### `runAbandonedCartWinback(args)`

Dependencies are injected:

```ts
await runAbandonedCartWinback({
  now,
  store,
  resolveActivePromo,
  // mode: 'dry-run' is the default
  // mode: 'live',
  // delivery, // mandatory only for live mode
});
```

- `store` supplies captures, paid orders, send logs, atomic claims, and the manual approval queue.
- `resolveActivePromo(now)` is called on every run. The module contains no promo code or promo selection policy.
- `delivery` is an interface only. Tests use mocks; there is no nodemailer/SMTP import.
- Omitting `mode` always means `dry-run`, even if a delivery object is present.
- `mode: 'live'` without an explicit delivery adapter throws before claims or sends.

Dry-run returns the exact candidate messages but does not call delivery, claim a dedupe key, or write a send log.

### `buildWinbackMessage(capture, promo, idempotencyKey)`

Builds both plain text and HTML from the capture. It does not recalculate prices.

Fixed contract:

- Subject: `You left something fresh behind - your cart is still waiting`
- Greeting: `Hi {firstName},`; missing/blank first name becomes `Hi there,`
- Product names, quantities, total, and currency come from the capture
- Checkout link points to the FreshLock checkout
- Fixed 3DS explanation covers bank verification codes and in-app approval as normal security checks
- Persistent-failure copy invites an exact `yes` reply to request a PayPal invoice and states that every request is manually approved
- Reply contact and WhatsApp: `https://wa.me/8618316990301`
- Captured names, first names, promo codes, and promo descriptions are HTML-escaped; control characters are removed
- With no active promo, the complete promotion section is absent from both HTML and text

### `queuePayPalInvoiceApprovalFromReply(args)`

Only an exact case-insensitive `yes` (surrounding whitespace allowed) creates a durable queue request. Phrases such as `yes please` are intentionally ignored to avoid ambiguous payment action.

The queue record has:

- `status: 'pending_manual_approval'`
- `source: 'winback_reply'`
- capture ID, normalized email, request time, and a deterministic dedupe key

There is no PayPal SDK/API call, invoice URL, automatic approval, or email delivery in this path. Repeated replies are idempotent through the store's dedupe key.

## Capture and persistence contract

A checkout capture supplied to this module contains:

```ts
{
  captureId: string,
  kind: 'cart_capture' | 'product_page_lead',
  capturedAt: string, // ISO timestamp
  email: string,
  firstName?: string,
  items: Array<{ name: string, quantity: number }>,
  cartTotal: number,  // major units, as captured
  currency: string,   // ISO 4217, e.g. USD
}
```

The store interface requires:

- capture listing for the calculated window
- paid-order lookup for the previous four days
- winback-log lookup for the previous four days
- atomic `claimWinback` (unique insert or compare-and-set)
- sent/failed completion markers
- idempotent insertion into the manual PayPal invoice approval queue

The current `app/api/abandoned-cart/route.ts` sends a support notification but does not persist this structured capture contract. A future integration therefore needs a new durable capture/store adapter; it must not be assumed that the existing route is already a candidate database.

## Selection and suppression rules

For each run:

1. Calculate the previous US Eastern day and enforce `[startUtc, endUtc)` again in code, even if the store over-fetches.
2. Normalize email addresses to lowercase and group records by email.
3. Use the latest real `cart_capture` for an email when multiple captures exist.
4. If only `product_page_lead` records exist, skip with `product_page_only`.
5. Require a valid email, capture ID/timestamp, non-empty valid items, positive finite total, and three-letter currency.
6. Skip when a paid order timestamp falls in the rolling four-day window ending at the injected run time. Pending/failed attempts must not be returned as paid orders by the adapter.
7. Skip when a `sent` winback log falls in the same rolling four-day window.
8. Resolve the currently active promo at run time. `null` omits the promo block; invalid promo data fails the run rather than silently sending malformed copy.
9. In dry-run, return `planned`; in live mode, atomically claim before delivery.

The four-day checks are inclusive at the exact `now - 4 days` boundary. Failed send logs alone do not suppress a retry.

## Logging, re-entry, and failure behavior

The live dedupe key is deterministic for normalized email plus Eastern processing date. The four-day sent-log check provides the longer suppression window, while the atomic claim closes same-date/concurrent races.

States:

- `claimed`: delivery is in progress or requires reconciliation
- `sent`: successful delivery and durable sent marker; suppresses for four days
- `failed`: delivery threw before acceptance; a later run may reclaim and retry

Only a safe provider error name/code is stored. Provider response bodies and potentially sensitive error messages are not persisted by the module.

If delivery succeeds but the sent-log update fails, the row remains `claimed`. A later entrant cannot claim or send it again. The result is `send_log_failed` and requires provider/mailbox reconciliation before an operator changes the log. This deliberately avoids automatically converting an uncertain send into a retryable failure.

The delivery adapter receives the deterministic `idempotencyKey`. A production adapter should use any provider-side idempotency support available. SMTP without provider idempotency cannot provide a universal exactly-once guarantee after an ambiguous network failure; operational reconciliation remains necessary.

## Targeted verification

Executed:

```bash
node tests/abandoned-cart-winback.test.mjs
```

Result: **15/15 passed**.

Coverage:

1. EDT and EST windows
2. Spring DST 23-hour day
3. Month/year crossing
4. Start-inclusive/end-exclusive capture filtering
5. Latest capture per email
6. Live happy path with fully mocked delivery and runtime promo
7. Default dry-run and explicit-delivery requirement
8. First-name fallback and complete no-promo omission
9. Paid-order four-day suppression and older-order allowance
10. Sent-log four-day suppression and failed-log retry eligibility
11. Product-page-only exclusion, including mixed lead/checkout records
12. HTML/template injection and control-character handling
13. Sent-log re-entry and concurrent-run dedupe
14. Delivery failure logging/retry plus sent-log-write failure locking
15. Fresh promo resolution and manual-only PayPal invoice approval queue

No full build was run, as requested. No real SMTP, payment, invoice, cron, deploy, commit, or push action was performed.

## Future activation gates (not part of this change)

Before any real winback can be enabled, a separate reviewed change must provide:

1. Durable checkout capture recording with explicit consent/source classification.
2. A production `WinbackStore` with atomic claims, retention, and paid-order lookup.
3. A promo resolver with an explicit selection policy and live validity checks.
4. A reviewed delivery adapter with tested idempotency behavior.
5. An external scheduler invoking the module at 19:00 `America/New_York`.
6. A manual review UI/process for PayPal invoice requests.
7. Dry-run evidence, mocked failure drills, and explicit approval to enable external delivery.

Until those gates are completed, this is testable orchestration only—not an active automation.
