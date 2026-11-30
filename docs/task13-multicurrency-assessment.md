# Task 13 — CAD/EUR multi-currency assessment

## Decision

**Keep USD as the production default.** This document is an assessment only; no multi-currency production code, account setting, payment method, feed, SEO, AdBeacon, blog, PayPal, or Google Pay behavior has been changed.

CAD/EUR can be evaluated in two distinct steps:

1. **Localized display only**, while clearly charging USD.
2. **Actual CAD/EUR payment**, which requires an isolated payment flow, authoritative server quotes, amount/currency verification at finalization, account configuration, reconciliation, and staged sandbox evidence.

Do not conflate the two. Showing CAD/EUR while reusing the current USD payment total is not a safe implementation of local-currency payment.

## 1. Current USD baseline observed in the repository

| Area | Current behavior | Multi-currency implication |
|---|---|---|
| Catalog | `lib/data.ts` stores product prices and shipping thresholds as USD amounts. | A currency-aware quote must start from a defined USD base or a new authoritative local-price table; client-submitted prices cannot become authoritative. |
| Airwallex order creation | `app/api/airwallex/create-intent/route.ts` looks up SKUs server-side, calculates subtotal/shipping/coupon/total, and sets `CURRENCY = 'USD'`. | This is the correct server-authority boundary to preserve, but its quote model currently has only USD amounts. |
| Airwallex browser checkout | `lib/airwallex-checkout.ts` sets hosted checkout `currency: 'USD'`; `components/AirwallexPayment.tsx` can offer both card and Google Pay in the same hosted flow. | Changing shared currency/options would also affect the existing Google Pay path and is therefore not an isolated CAD/EUR change. |
| Airwallex finalization | `lib/airwallex-finalize.ts` server-checks `SUCCEEDED`; the current `getAirwallexPaymentIntent` wrapper returns ID/status/merchant order ID, not amount or currency. | Before accepting variable currencies, finalization must also verify the paid intent ID, merchant order ID, exact expected amount, and exact expected currency against a server-held quote/order. Status alone is insufficient for a multi-currency contract. |
| Airwallex order schema | `lib/airwallex.ts` stores one `currency` plus subtotal/shipping/discount/total. | A future schema needs unambiguous base, shopper/charge, FX quote, and settlement fields while defaulting old records to USD. |
| PayPal | `components/PayPalButtons.tsx` loads the SDK with `currency=USD`; `app/api/paypal/route.ts` recalculates server-side and constructs USD order/breakdown amounts. | Keep this as an independent USD fallback. Never send a CAD/EUR display total into this USD path. |
| Client GA4 | `lib/ga4.ts` currently emits ecommerce values with `currency: 'USD'`. | Localized display and true local charging need an explicit analytics currency policy; mixed USD items with CAD/EUR event value would be incorrect. |
| Server GA4 | `lib/ga4-server.ts` accepts `currency`, and Airwallex finalization passes `paidRecord.currency` and `paidRecord.total`. | This is an extension point, but all item prices and the persisted record must describe the same charge currency. Existing dedupe by order/transaction ID must remain intact. |
| Customer/admin output | Several current email/formatting helpers render `$` amounts. | True CAD/EUR charges require currency-aware formatting in confirmation, admin alerts, success/status views, refunds, and invoices. |

No production multi-currency readiness is inferred from the presence of a `currency` field alone.

## 2. Authoritative pricing, shipping, and promo model

### Required server quote contract

A future implementation should create one server-side quote used by both display and payment creation. It should contain at least:

- catalog/base currency (`USD` during migration)
- SKU, quantity, unit prices, and subtotal in integer minor units
- shipping destination/method and shipping amount
- coupon code, rule version, minimum-subtotal evaluation, and discount
- shopper/charge currency
- FX provider quote ID, rate, creation/expiry time, and rounding policy when conversion is used
- displayed and chargeable totals, with any rounding difference explicit
- immutable quote/order ID and expiry

The browser may submit SKU, quantity, destination, shipping method, coupon code, and requested display currency. It must not submit an authoritative unit price, discount, shipping fee, FX rate, total, or payment currency without server validation.

### Amount calculation order

Choose and test one deterministic order; do not independently convert every UI component:

1. Recalculate USD catalog subtotal on the server.
2. Evaluate free-shipping thresholds and shipping method against the documented base-currency policy.
3. Evaluate coupon eligibility and discount against that same policy.
4. Calculate the base total.
5. If using Airwallex conversion, apply the provider quote and its specified rounding to the total.
6. Persist the exact charge amount/currency and use it for intent creation, finalization, GA4, receipts, and refunds.

CAD and EUR both use two decimal places, but the money abstraction should still use ISO currency exponents/minor units rather than hardcoded floating-point dollars.

### Shipping and coupon decisions that must be explicit

- Whether the current USD 89 free-shipping threshold remains a USD-base threshold or becomes a separately merchandised CAD/EUR threshold.
- Whether fixed-amount coupons are USD-base discounts converted by quote, or new currency-specific amounts.
- Whether percentage coupons are applied before conversion (recommended for one consistent base quote).
- How minimum-subtotal rules are evaluated and how rounding affects eligibility.
- Whether shipping is converted as part of the final total or calculated locally. Airwallex's MCP documentation specifically warns against summing separately rounded converted lines when that differs from rounding the converted total.

Do not let the browser and server apply different threshold or rounding rules.

## 3. Airwallex product fit and account prerequisites

### Official product behavior relevant to FreshLock

Airwallex's official documentation distinguishes two products:

- **Automatic Currency Conversion (ACC)** supports Hosted Payment Page and other listed integrations. It can localize price/payment methods, is enabled in Payments settings, and may update the payment intent amount/currency to the shopper's selection. Its documented currency list includes CAD and EUR.
- **Multi-Currency Pricing (MCP) API** supports Native API, Drop-in, Card Element, and Split Card Element. It uses convertible-currency discovery, conversion quotes, and payment-intent quote association. The documentation directs Hosted Payment Page users to ACC instead.

FreshLock currently uses a hosted Airwallex flow. Therefore MCP is **not** a drop-in change to the current integration, and ACC cannot be treated as a harmless display toggle because official documentation says the intent amount/currency may change.

### Account/configuration checklist — all currently unverified

The following are **待账户核实**, not assumptions about FreshLock's account:

| Prerequisite | Required evidence before implementation |
|---|---|
| Airwallex entity and product eligibility | Confirm the account's registered entity/region and ACC/MCP eligibility in the actual dashboard or with Airwallex support. ACC's public regional list is not proof of enablement for this account. |
| Sandbox and production feature state | Record whether ACC/MCP is available and enabled separately in sandbox and production. No setting was changed for this assessment. |
| CAD/EUR shopper/payment support | Retrieve the account's supported/convertible currencies and verify CAD and EUR for the intended integration. |
| Payment methods by currency/country | Confirm card and every intended local method for CAD/EUR. For MCP, official documentation requires re-querying available payment method types after applying a quote. **Google Pay CAD/EUR support is unverified and must not be inferred.** |
| Settlement currencies | Verify configured principal settlement currencies and fallback currency. Enable/view the intended Wallet balances if like-for-like CAD/EUR settlement is desired. |
| FX costs | Obtain the account's actual conversion fee/markup and who bears it. Public docs describe typical shopper conversion fees, not this account's contracted rate. |
| Fees, reserve, and timing | Record per-method processing fees, settlement schedule, reserve plan, capture cutoff, and business/calendar-day behavior from account settings. |
| Capture timing | Confirm operational capture timing. Airwallex's conversion documentation states a capture within 12 hours is required for its stated settlement guarantee. |
| Refunds/disputes | Confirm refund workflow, fees, FX treatment, dispute evidence, and whether staff can issue refunds in the shopper currency. |
| Reporting/permissions | Verify transaction exports expose original and shopper amounts/currencies, and that finance can reconcile Wallet, fees, FX, refunds, and reserves. |
| Webhooks/API | Confirm sandbox/production credentials and webhook events needed to reconcile amount/currency changes. Do not reuse an unverified success redirect as proof of payment. |

### Settlement implications from official documentation

Airwallex states that payment can settle in the original currency when it is a configured settlement currency; otherwise it settles into the default/fallback settlement currency with applicable conversion. Its settlement documentation recommends configuring principal settlement currencies and a fallback during onboarding and checking Wallet balances to avoid unexpected conversion.

Consequently, “customer pays CAD/EUR” does not imply “FreshLock receives/holds CAD/EUR.” Finance must choose between:

- like-for-like CAD/EUR balances and later supplier use/withdrawal; or
- fallback settlement with explicit FX cost and reconciliation.

This choice affects cash flow, refund funding, reserve reporting, and accounting; it is not only a frontend feature.

## 4. Display-only CAD/EUR versus actual local payment

### Option A — display-only estimate; charge USD

**Impact:** lower payment risk, but still requires server-generated estimates and transparent checkout copy.

- Keep all existing payment intents in USD.
- Label CAD/EUR amounts as estimates and show the exact final USD charge before payment.
- Do not display a local total beside a button that silently charges a different USD amount.
- Keep purchase analytics in the actual charge currency (USD); optionally add non-revenue display-currency metadata later.
- Do not change PayPal or Google Pay currency.

This can test merchandising demand, but it does not provide local-currency payment and may still cause issuer conversion for the shopper.

### Option B — actual CAD/EUR charge through an isolated Airwallex flow

**Impact:** high; requires all server, finalization, analytics, receipt, refund, and settlement controls in this document.

- Use a new isolated future flow/namespace rather than flipping the shared legacy Airwallex component.
- Persist an immutable quote and exact expected charge amount/currency.
- Handle intent currency/amount changes caused by shopper selection; reprice and reconfirm when the selection changes.
- Verify final paid amount/currency server-side.
- Re-query/validate payment method availability rather than assuming card or wallet parity.
- Start in sandbox with one currency and card only, then reconcile settlement and refunds before any production consideration.

### Option C — merchant-managed FX and direct CAD/EUR intents

This requires FreshLock to own FX sourcing, quote expiry, rounding, markup disclosure, stale-quote handling, and settlement reconciliation. It has the largest control surface and is **not recommended** as the first experiment.

## 5. GA4 `value` / `currency` requirements

Google's official GA4 ecommerce guidance says to set event-level `currency` when sending `value`; the `purchase` reference requires currency when value is set so revenue metrics can be calculated accurately. Item prices and event value should therefore use the same transaction currency.

For actual local charging:

- `purchase.value` must be the actual charge total represented by the accompanying `currency`.
- `purchase.currency` must be the ISO 4217 charge currency (`USD`, `CAD`, or `EUR` in this scope).
- `items[].price` must be expressed in that same currency; do not retain USD item prices beside a CAD/EUR event value.
- Keep the existing transaction/order ID dedupe strategy so client fallback and server finalization cannot double-count a purchase.
- Preserve attribution, but do not add PII to analytics.
- Keep original/base and charged amounts in order/reporting records so finance does not sum unlike currencies.

For display-only estimates, keep revenue events in USD because USD is the actual transaction currency. A CAD/EUR estimate is not a second purchase and must not generate another purchase event.

Future tests should inspect mocked GA4 payloads for `view_item`, `add_to_cart`, `begin_checkout`, and `purchase`, with explicit currency switches and no duplicate `transaction_id`. No live analytics event was sent for this assessment.

## 6. PayPal and Google Pay isolation

### Existing PayPal

The existing PayPal SDK and server order creation are USD-specific. They remain unchanged and USD-only in any first-stage plan.

If the storefront displays CAD/EUR estimates, PayPal selection must clearly return to/show the authoritative USD checkout total. A CAD/EUR charge total must never be inserted into the current USD PayPal request. Actual multi-currency PayPal invoices or checkout would be a separate project requiring account receiving-preference verification and owner approval; Task 10's manual invoice queue does not authorize or implement it.

PayPal's official currency reference lists CAD and EUR, and notes account receiving preferences/conversion behavior. Listing support is not evidence that this merchant account is configured to hold those currencies.

### Existing Google Pay

The current Google Pay option is part of the existing Airwallex hosted checkout alongside card. Therefore:

- do not change the shared hosted-checkout currency or methods for a CAD/EUR experiment;
- do not assume wallet availability or behavior from card support;
- keep the existing Google Pay route/component and its USD behavior untouched;
- if local-currency card payment is later tested, use a separately approved isolated flow with an explicit method list and tests proving no legacy Google Pay regression.

This isolation is a rollout requirement, not a claim that CAD/EUR Google Pay is available.

## 7. Principal risks and controls

| Risk | Severity | Required control |
|---|---|---|
| Displayed currency/total differs from charge | Critical | Server quote, exact final-charge disclosure, payment intent comparison, and end-to-end tests. |
| Finalization accepts wrong amount/currency | Critical | Return amount/currency from the server-side Airwallex lookup and compare exact values with the persisted expected quote before PAID/GA4/receipt side effects. |
| Client tampering or stale browser total | Critical | Server recalculation from SKU/rules; reject expired or changed quotes. |
| FX expiry or shopper currency switch | High | Persist quote ID/expiry, refresh safely, recalculate methods, and require shopper reconfirmation of the changed total. |
| Rounding mismatch | High | Integer minor units and provider-documented total-level rounding; golden tests for subtotal/shipping/discount/total. |
| Promo/shipping threshold inconsistency | High | One documented base-currency rule shared by server display and payment creation. |
| Legacy PayPal/Google Pay regression | Critical | Separate flow and regression tests; no shared currency flip. |
| GA4 mixed currency or duplicate purchase | High | Charge-currency value/items and transaction-ID dedupe tests. |
| Unexpected settlement conversion/fees | High | Account verification and sandbox reconciliation of gross, fee, FX, reserve, and net Wallet credit. |
| Refund/chargeback FX loss | High | Refund in shopper currency, current-FX disclosure internally, and finance-approved procedures. |
| USD-formatted receipts for CAD/EUR | Medium | Currency-aware email/success/admin/status formatting and backward-compatible USD defaults. |
| Old orders become ambiguous | High | Schema version and default missing legacy currency fields to USD; never reinterpret existing orders as CAD/EUR. |
| Regulatory/markup disclosure | High | Show exchange rate/markup and final charge where required; obtain legal review for target markets. Airwallex explicitly leaves applicable disclosure compliance to the merchant. |

## 8. Staged recommendation and gates

### Stage 0 — now: USD only, evidence gathering

- Production remains USD.
- Complete every **待账户核实** item with dated dashboard/support evidence.
- Capture current USD pricing, payment, GA4, refund, and reconciliation baselines.
- Define the base-currency shipping/promo policy and accounting policy.

### Stage 1 — optional display-only CAD/EUR experiment

- Future server-only quote/estimate endpoint; no client-authoritative FX or totals.
- USD remains the explicit charge currency everywhere.
- Clear estimate/final-USD copy and currency-consistent GA4 revenue.
- Legacy payment components unchanged.

Gate: no misleading display, no server/client total drift, no legacy payment regression.

### Stage 2 — sandbox true local charge, CAD first

- New isolated Airwallex card-only flow approved separately.
- Immutable server quote, amount/currency finalization verification, expiry/requote handling, currency-aware order/receipt/GA4 schemas.
- Mocked tests plus sandbox payment, cancellation, failure, duplicate webhook, refund, and dispute-evidence drills.
- Reconcile shopper amount, original amount, fees, FX, reserve, and Wallet settlement.

Gate: exact amount/currency evidence and finance reconciliation pass. No production enablement yet.

### Stage 3 — sandbox EUR and operational readiness

- Repeat the full matrix for EUR rather than assuming CAD results transfer.
- Verify local methods independently per currency/country.
- Complete refund support, reporting, customer support copy, and legal disclosure review.

### Stage 4 — limited production consideration

- Separate feature flag per currency with immediate USD rollback.
- Initially card-only; no change to old PayPal or Google Pay.
- Monitor amount/currency mismatches, FX expiry, conversion, payment success, refund, chargeback, and settlement discrepancies.
- Expand only after reviewed evidence, not merely a successful hosted-checkout redirect.

## 9. Minimum future test matrix

No production code is proposed here, but implementation approval should require:

- USD legacy orders and missing-new-field records remain valid.
- CAD/EUR quote golden cases for percentage/fixed coupons, shipping thresholds, rounding, and expiry.
- Client-tampered price/total/currency rejected.
- Currency change after quote/intent creation requires valid requote and shopper confirmation.
- Finalization rejects wrong intent, order number, amount, or currency even when status is successful.
- Duplicate success return/webhook causes no duplicate PAID side effects, receipt, or GA4 purchase.
- PayPal stays USD and legacy Google Pay behavior is unchanged.
- GA4 value/currency/item prices agree and transaction IDs dedupe.
- Receipts/admin/status pages format the stored charge currency correctly.
- Sandbox refund uses shopper currency and finance can reconcile FX/fees/net settlement.

## 10. Official references

Consulted for this assessment on 2026-12-01. These sources support product behavior only; all FreshLock account-specific capabilities remain **待账户核实**.

1. **Airwallex — Multi-Currency Pricing API**
   https://www.airwallex.com/docs/payments__multi-currency-pricing-api
   Integration methods, conversion quotes, payment-method re-query, settlement behavior, capture timing, rounding, refunds/chargebacks, reporting, and disclosure considerations.

2. **Airwallex — Automatic Currency Conversion**
   https://www.airwallex.com/docs/payments/optimize-your-integration/increase-conversion/automatic-currency-conversion
   Hosted Payment Page applicability, account-setting enablement, CAD/EUR list, intent amount/currency changes, settlement, reporting, and refunds.

3. **Airwallex — Settlements**
   https://www.airwallex.com/docs/payments/get-started-with-payments/settle-into-your-airwallex-balance
   Principal/fallback settlement currencies, Wallet balances, FX fallback, per-method schedules, reserves, fees, and reconciliation.

4. **Google for Developers — GA4 recommended events (`purchase`)**
   https://developers.google.cn/analytics/devguides/collection/ga4/reference/events?hl=en#purchase
   `value`, ISO 4217 `currency`, transaction ID, and item parameter requirements.

5. **Google for Developers — Measure GA4 ecommerce**
   https://developers.google.cn/analytics/devguides/collection/ga4/ecommerce?hl=en&client_type=gtag
   Event-level currency guidance for revenue values and purchase implementation.

6. **PayPal Developer — Currency codes**
   https://developer.paypal.com/reference/currency-codes
   CAD/EUR codes and account payment-receiving preference considerations. This does not authorize changing FreshLock's USD PayPal integration.

## Final recommendation

Proceed only with Stage 0 now. If stakeholder approval is later obtained, prefer a narrowly scoped, server-driven display-only test before true local charging. For actual CAD/EUR payment, use a new isolated Airwallex flow and make exact amount/currency finalization verification a hard gate. Keep the existing PayPal and Google Pay USD paths untouched throughout.
