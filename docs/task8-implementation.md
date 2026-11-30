# Task 7 / 8 / 9 implementation evidence

Date: 2026-12-01

Scope: Airwallex finalization only. No commit, push, deployment, real payment, real SMTP, real GitHub write, or real GA4 delivery was performed. No historical confirmation email was backfilled.

## Files in this patch

- `lib/airwallex-finalize.ts` — customer email copy, confirmation state machine orchestration, and Airwallex-only GA4 argument correction.
- `lib/airwallex-order-store.ts` — new Airwallex-only conditional persistence for the customer confirmation claim.
- `tests/airwallex-finalize-reliability.test.mjs` — new fully mocked state-machine, concurrency, content, and GA4 contract tests.
- `docs/task8-implementation.md` — this implementation and recovery record.

No PayPal route, success page, `components/AirwallexPayment.tsx`, `lib/airwallex.ts`, `lib/airwallex-checkout.ts`, `app/api/airwallex/create-intent/route.ts`, Feed/SEO/AdBeacon, blog, or shared `admin-gh` file was changed by this patch.

## Task 7 — customer confirmation content

Status: implemented and tested.

The Airwallex customer confirmation retains every item name and quantity and adds an exact-SKU packing-weight line:

| SKU | Meaning | Unit packing weight |
| --- | --- | ---: |
| `freshlock-starter-kit` | Sealer + 30-bag kit | `1.25kg` |
| `freshlock-pro` | Sealer + 10-bag kit | `0.75kg` |

Quantity is included: two Starter Kits render as `2.50kg (2 × 1.25kg)`. The standalone 30-bag refill SKU is deliberately **not** mapped to the Starter Kit weight. An unmapped item omits the weight line entirely; it never exposes an internal `Packing weight not specified` note to the customer.

Both HTML and text customer messages contain:

- `Packing reminder: Tell the customer the white round foam in the valve must stay in place.`
- `阀门白海绵垫勿丢`

The obsolete `add 5 extra bags to my order` copy is absent and covered by a regression assertion. The internal NEW ORDER template was not expanded, and PayPal email code was not edited.

## Task 8 — durable confirmation state machine

Status: state-machine code implemented and tested; historical production order/mailbox reconciliation not run.

No historical confirmation was classified as missing or resent. That real-order audit remains a separate operational step with explicit evidence review.

### Eligibility and side effects

| Persisted state | Result | Customer email | Internal NEW ORDER | Server purchase |
| --- | --- | --- | --- | --- |
| `PAID + sent` | `sent` | Never resend | No | No |
| `PAID + sending` (any age) | `skipped` | No hot retry | No | No |
| `PAID + failed` | Claim and retry | Yes, once for the winning claim | No | No |
| `PAID + pending`, `skipped`, or legacy status missing | `skipped` | No; requires mailbox/SMTP reconciliation | No | No |
| Fresh `PENDING` payment | Persist `PAID + sending`, then finalize | Yes | Existing notice, fresh claimant only | Fresh claimant only |
| Claim conflict | `skipped` | No | No | No |
| Claim persistence failure | `failed` | No | No | No |

### Atomic claim protocol

1. Airwallex is still queried first; a client/webhook alone cannot finalize an order.
2. The order file is read for terminal-state fast paths.
3. An eligible operation reads the current order and its GitHub Contents SHA again, revalidates eligibility, and writes `status=PAID` plus `confirmation_email_status=sending` with that SHA as a precondition.
4. The claim stores a random claim ID, claim timestamp, attempt count, and status-update timestamp.
5. SMTP is entered **only after** GitHub accepts the claim and returns the new content revision. A failed, conflicted, or unproven claim cannot send.
6. Concurrent webhook/success-page requests can read the same old SHA, but only one conditional PUT can succeed. The loser receives a conflict and exits without SMTP/admin/GA4 side effects.
7. Completion writes `sent` or `failed` using the revision returned by the successful claim. A completion conflict/error is logged and never followed by a blind SMTP retry.

This uses GitHub's conditional Contents update rather than an in-process mutex, so the gate also applies across serverless instances.

### SMTP failure and crash semantics

- Customer SMTP failure with a successful completion write persists `failed`; a later finalize may explicitly retry that customer email.
- Claim save failure means zero email attempts.
- SMTP success followed by completion-save failure leaves the durable state as `sending`. Polling and webhook retries return `skipped`, preventing a duplicate customer email.
- A crash after the claim but before SMTP acceptance leaves the same conservative `sending` state. There is intentionally **no stale-claim timeout**, because a timeout cannot distinguish “crashed before send” from “SMTP accepted, then crashed.”
- If the completion write fails after a fresh payment, the already-started GA4 call is not repeated on later entries because those entries observe `sending`.

### Manual recovery for a persisted `sending` claim

1. Reconcile the order number, recipient, claim ID/timestamp, application logs, and SMTP provider/mailbox evidence.
2. If delivery is proven, update the claim to `sent` using the current order SHA.
3. Only if non-delivery is proven, reset it to `failed` using the current order SHA; the next normal finalize can then make one new claim.
4. If delivery remains uncertain, leave it `sending` and continue investigation. Do not reset solely because the claim is old.

This conservative policy can require manual reconciliation after an ambiguous crash, but it cannot create an automatic repeat-send loop.

## Task 9 — Airwallex purchase audit

Status: existing single emission point retained; Airwallex-only argument incompatibility fixed and tested.

No browser/server duplicate event was added. Only the fresh `PENDING -> PAID` claim invokes `sendServerPurchaseEvent`; sent records, email retries, sending/conflict states, and success-page reentry do not invoke it again.

The Airwallex call now matches the existing helper signature:

- `orderId` -> GA4 `transaction_id` = order number.
- `value` = authoritative order `total`.
- `currency` = persisted order currency (`USD` for the current Airwallex intent flow).
- `items[]` = `item_id`, `item_name`, `price`, `quantity`, `item_category` using the same shape as the existing PayPal caller.
- `cookieHeader: null` because this shared finalize has no request cookie; the existing helper therefore uses its deterministic order-based client ID.
- The invalid extra `attribution` argument and incompatible item `name` key were removed from this Airwallex call.

`lib/ga4-server.ts` itself was not changed, and old PayPal purchase instrumentation was not changed.

## Verification evidence

Consolidated main-session verification on the final isolated source:

- Airwallex reliability, Card, SDK contract, amount and test-mode suites: **58/58 passed**.
- Legacy PayPal, coupon and Stripe amount/configuration regression suites: **94/94 passed**.
- Task10 abandoned-cart orchestration: **15/15 passed**.
- `npm run build`: **compiled successfully and generated 210/210 static pages**. The existing `writeOrdersJson` admin warning remains unchanged. Next.js skips full type and lint validation during this build.
- The four new production modules have no TypeScript diagnostics. Full-repository `tsc --noEmit` still reports five diagnostics in unchanged baseline files; none was silently classified as a new regression.

The Airwallex tests cover exact SKU weights, bilingual foam copy, conservative PAID-state handling, CAS claims, ambiguous SMTP outcomes, concurrent entry, fresh-payment purchase events and GA4 request compatibility. SMTP, Airwallex, GitHub and GA4 calls are all mocks/fakes; no real external side effect occurred.

Raw logs are retained in the sibling `freshlock_task14_review` audit directory.
