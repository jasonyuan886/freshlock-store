# Airwallex Card isolation — Tasks 2, 12 and 14

## Scope and safety boundary

This patch is local only. It does **not** commit, push, deploy, change Vercel configuration, call Airwallex, send SMTP mail, persist a test order, deliver a webhook, or attempt a real payment. The production Card/HPP/Google Pay/PayPal runtime wiring is not switched to a test environment. Feed, SEO, AdBeacon, blog and abandoned-cart files are outside this patch.

## Task 2 — existing implementation verified; no Native API addition

The installed package is `@airwallex/components-sdk` **1.37.1**. Its bundled declarations were inspected directly:

- `CardElementType.confirm(data: PaymentMethodRequestData)` accepts `payment_method.card` (with optional cardholder `name`) and `billing`, but no `device_data` member.
- `PaymentMethodRequestData` also has no `device_data` member.
- The SDK does expose a standalone `getDeviceFingerprint()` helper. That does **not** make its output an accepted `CardElement.confirm()` argument, so it is deliberately unused.
- Card Element owns its hosted card inputs, 3DS and device-fingerprint flow. FreshLock keeps the single existing `card.confirm()` call and does not collect PAN/CVV.
- Native API is a different architecture: the merchant server confirms a PaymentIntent with raw card details and can send `device_data`. Adding that flow would require a second, server-side confirm plus PCI-sensitive card handling. It was not added.

Official references:

- [Card Element guest checkout](https://www.airwallex.com/docs/payments/integration-options/web-checkout/embedded-elements/card-element/guest-user-checkout) — use the card number Element, which handles payment details and 3DS.
- [Native API 3DS](https://www.airwallex.com/docs/payments/integration-options/web-checkout/native-api/3d-secure-authentication/native-api-(for-api-versions-on-or-after-2024-06-14)) — Native API confirm documents the separate `device_data` object.
- [Native API guest checkout](https://www.airwallex.com/docs/payments/integration-options/web-checkout/native-api/guest-user-checkout) — server-side raw-card confirm and its PCI boundary.

New targeted test: `tests/airwallex-card-sdk-device-contract.test.mjs`.

## Task 12 — new Card-only, current-tab failure limit

`lib/airwallex-card-failures.ts` is a pure bounded counter. `components/AirwallexPayment.tsx` stores only its integer value in the current tab's `sessionStorage`, so switching to PayPal and back cannot reset the count by remounting the component. It is restored after mount to avoid server/client hydration markup differences.

- Counted: only an explicit Card confirmation failure (`REQUIRES_PAYMENT_METHOD`, `CANCELLED`, or the existing explicit pre-capture error classification).
- Not counted: setup/validation failures before confirm, network/unknown post-confirm results, `unverified`, or success.
- Success clears the count. Denied or unavailable browser storage is non-fatal and does not block the existing payment UI.
- Unknown outcomes keep the existing `unverified` lock and never auto-retry Card.
- After two explicit failures, Card inputs, the Card pay button and Card retry action are removed. A PayPal action is shown together with the existing Google Pay option below. The existing HPP/Google Pay handlers are not otherwise changed.
- The counter contains only an integer from 0 to 2 under `freshlock.card.explicit_failures`. No card number, CVV/CVC, complete billing record, card fingerprint, customer/card identity, `localStorage`, cookie, or cross-session identifier is read or stored.

New targeted test: `tests/airwallex-card-failure-limit.test.mjs`.

## Task 14 — safe configuration/test stub added; live Preview activation blocked

### What was added

`lib/airwallex-card-test-mode.ts` is an **unwired pure configuration guard**, plus `tests/airwallex-card-test-mode.test.mjs`. It defines and tests:

- Production API base `https://api.airwallex.com`, SDK `prod`, currency `USD`, and the fixed production FreshLock return URL remain the default.
- Explicit test mode requires both `AIRWALLEX_CARD_TEST_MODE=true` and `NEXT_PUBLIC_AIRWALLEX_CARD_TEST_MODE=true`.
- It requires dedicated `AIRWALLEX_SANDBOX_CLIENT_ID`, `AIRWALLEX_SANDBOX_API_KEY`, and `AIRWALLEX_SANDBOX_WEBHOOK_SECRET`; production credentials are never a fallback. Missing/mismatched configuration fails closed.
- The server target is the current official quickstart target `https://api.sandbox.airwallex.com`; the browser selection is SDK env `demo`, as shown by that quickstart. The `demo` value is checked against SDK 1.37.1's actual `Env` type (the enum also includes `dev`, `staging`, `sandbox`, and `prod`).
- A test return URL is allowed only for `VERCEL_ENV=preview`. The request URL origin, request `Origin` header, and platform-provided `VERCEL_URL` must all be the same verified HTTPS `*.vercel.app` deployment origin. Host/Origin mismatch, non-preview use, HTTP, credentials, or a malformed origin fails closed.
- With test mode absent, hostile request URL/Origin values cannot affect the fixed production return URL.

Official quickstart reference: [Card Element guest checkout](https://www.airwallex.com/docs/payments/integration-options/web-checkout/embedded-elements/card-element/guest-user-checkout).

### Why it is not wired to the running checkout

A live Card-only Preview path cannot currently be isolated without touching prohibited or shared behavior:

1. `lib/airwallex.ts`, the create-intent route, and the browser SDK initialization are shared by Card and HPP/Google Pay. Switching those shared objects to sandbox/demo would also switch legacy hosted payments. Changing that shared code was therefore stopped.
2. The current create-intent route persists an order. Status/webhook finalization can persist orders and send customer/merchant email. A safe live sandbox run needs separate test-only persistence, finalization, status and webhook adapters; the relevant finalize/order-store/webhook files were explicitly off limits.
3. Sandbox credentials and a sandbox webhook endpoint were not provisioned or verified. No Vercel env/config change was made.

Consequently no production source imports the new test-mode module. This is intentional fail-closed behavior, not a claim that Preview works. There is no executable test order/email/webhook path in the stub, and no network or payment side effect. Sandbox 3DS and Preview end-to-end were **not** run or claimed. Activation remains blocked until a separate Card-only adapter and side-effect-free test finalize/webhook boundary are authorized.

## Task disposition

| Task | Disposition | Evidence / boundary |
| --- | --- | --- |
| Task 1 | Already existed; unchanged | Existing upgrade-contract tests run. |
| Task 2 | Existing implementation verified; new focused test | SDK declaration assertions; no `device_data`, no second server confirm. |
| Task 3 | Already existed; unchanged | Existing upgrade-contract tests run. |
| Task 4 | Already existed; unchanged | Existing upgrade-contract tests run. |
| Task 5 | Already existed; unchanged | Existing upgrade-contract and pay-button regression tests run. |
| Task 6 | Already existed; Google Pay unchanged | Existing upgrade-contract tests run; no dedicated Google Pay edit. |
| Task 11 | Already existed; unchanged | Existing pay-button and server-totals regressions run. |
| Task 12 | New isolated fix | Session-only numeric counter, Card-only UI fallback, five focused tests. |
| Task 14 | New safe config/test stub; live activation blocked | Five focused tests; no runtime wiring or external effects. |

## Consolidated verification

- Final Airwallex reliability, Card, SDK contract, amount and sandbox-stub suites: **58/58 passed**.
- Legacy PayPal, coupon and Stripe amount/configuration regression suites: **94/94 passed**.
- Task10 abandoned-cart orchestration: **15/15 passed**.
- The four new production modules have no TypeScript diagnostics. Full-repository `tsc --noEmit` retains five diagnostics in unchanged baseline files; Next.js skips full type and lint validation during build.
- Final `npm run build`: **compiled successfully and generated 210/210 static pages**, with the unchanged baseline `writeOrdersJson` admin warning.

Raw logs are retained in the sibling `freshlock_task14_review` audit directory. These are local/mock/build results only: no real Card sandbox, 3DS, SMTP, GA4 or GitHub order write was performed.
