'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import type { Payment } from '@airwallex/components-sdk';
import {
  buildAirwallexSuccessUrl,
  buildCardPaymentMethod,
  buildHostedCheckoutOptions,
  fetchAirwallexJsonWithTimeout,
  isExplicitPaymentFailure,
  isPaymentCancellation,
  validateAirwallexCustomer,
  withPaymentDeadline,
  type AirwallexCustomer,
  type CheckoutField,
} from '@/lib/airwallex-checkout';
import {
  emptyCardFailureState,
  isCardDisabledForSession,
  isCardLockedForSession,
  nextCardFailureState,
  nextCardLockExpiry,
  readCardFailureState,
  recordExplicitCardFailureWithIdentity,
  writeCardFailureState,
  type CardAttemptOutcome,
  type CardFailureSessionStore,
  type IdentifiedCardFailure,
} from '@/lib/airwallex-card-failures';
import {
  AIRWALLEX_SANDBOX_SDK_ENV,
  buildCardFailurePreviewResultUrl,
  rememberCardFailurePreviewIntent,
  type CardFailurePreviewScenario,
} from '@/lib/airwallex-preview-shared';

type Props = {
  items: Array<{ slug: string; quantity: number }>;
  shippingMethod: string;
  couponCode?: string;
  customerEmail: string;
  customerFirstName: string;
  customerLastName: string;
  customerPhone?: string;
  shippingAddress: string;
  shippingCity: string;
  shippingState: string;
  shippingPostalCode: string;
  shippingCountry: string;
  onPaymentLockChange: (locked: boolean) => void;
  onValidationError: (validation: { field: CheckoutField; message: string } | null) => void;
  onUsePayPal: () => void;
  /** Enabled only by the isolated, server-gated Vercel Preview page. */
  sandbox?: boolean;
  sandboxScenario?: CardFailurePreviewScenario;
};

type Phase = 'idle' | 'preparing' | 'confirming' | 'redirecting' | 'failed' | 'unverified';

type CreatedIntent = {
  intent_id: string;
  client_secret: string;
  order_number: string;
  checkoutSignature: string;
};

const CARD_CONTAINER_ID = 'freshlock-airwallex-card';
const AUTH_FORM_CONTAINER_ID = 'freshlock-airwallex-3ds';
const SDK_INIT_TIMEOUT_MS = 20_000;
const CREATE_INTENT_TIMEOUT_MS = 30_000;
const CARD_ATTEMPT_LOOKUP_TIMEOUT_MS = 10_000;
// Allow a hosted 3DS challenge, but never leave checkout pending forever.
const CARD_CONFIRM_TIMEOUT_MS = 300_000;
const HPP_REDIRECT_RECOVERY_MS = 20_000;

const PREVIEW_CUSTOMER: AirwallexCustomer = {
  email: 'sandbox.buyer@example.com',
  firstName: 'Sandbox',
  lastName: 'Buyer',
  phone: '+14155552671',
  address: '1 Market Street',
  city: 'San Francisco',
  state: 'CA',
  postcode: '94105',
  country: 'US',
};

function isTimeoutError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'name' in error && error.name === 'TimeoutError');
}

function getPaymentErrorMessage(error: unknown, fallback: string): string {
  return error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
    ? error.message
    : fallback;
}

function isCardElementInteractive(ready: boolean, complete: boolean): boolean {
  // A completed change event proves that the mounted iframe accepted input,
  // even if its earlier one-shot ready notification was not delivered.
  return ready || complete;
}

function getCardFailureSessionStore(): CardFailureSessionStore | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export default function AirwallexPayment(props: Props) {
  const sandbox = props.sandbox === true;
  // The official demo SDK uses https://checkout-demo.airwallex.com. The server
  // independently restricts every API route to api.sandbox.airwallex.com.
  const sdkEnv = sandbox ? AIRWALLEX_SANDBOX_SDK_ENV : ('prod' as const);
  const [phase, setPhase] = useState<Phase>('idle');
  const [errorMessage, setErrorMessage] = useState('');
  const [formMessage, setFormMessage] = useState('');
  const [setupError, setSetupError] = useState('');
  const [setupAttempt, setSetupAttempt] = useState(0);
  const [cardReady, setCardReady] = useState(false);
  const [cardComplete, setCardComplete] = useState(false);
  // Only SHA-256 provider-fingerprint keys and timestamps survive a remount in
  // this browser tab. No PAN, CVC, billing, customer or durable identifier is stored.
  // Restore after hydration so persisted state cannot make server/client markup differ.
  const [cardFailureState, setCardFailureState] = useState(emptyCardFailureState);
  const cardFailureStateRef = useRef(cardFailureState);
  cardFailureStateRef.current = cardFailureState;
  const [cardSwitching, setCardSwitching] = useState(false);
  const hasLockedCards = isCardDisabledForSession(cardFailureState);
  const cardDisabled = hasLockedCards && !cardSwitching;
  const cardLockExpiry = nextCardLockExpiry(cardFailureState);
  const [pendingOrderNumber, setPendingOrderNumber] = useState('');
  const paymentsRef = useRef<Payment.Airwallex | null>(null);
  const cardRef = useRef<Payment.CardElementType | null>(null);
  const intentRef = useRef<CreatedIntent | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(false);
  const attemptRef = useRef(0);
  const phaseRef = useRef<Phase>(phase);
  phaseRef.current = phase;
  const redirectRecoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const customer: AirwallexCustomer = useMemo(() => ({
    email: props.customerEmail,
    firstName: props.customerFirstName,
    lastName: props.customerLastName,
    phone: props.customerPhone,
    address: props.shippingAddress,
    city: props.shippingCity,
    state: props.shippingState,
    postcode: props.shippingPostalCode,
    country: props.shippingCountry,
  }), [
    props.customerEmail,
    props.customerFirstName,
    props.customerLastName,
    props.customerPhone,
    props.shippingAddress,
    props.shippingCity,
    props.shippingState,
    props.shippingPostalCode,
    props.shippingCountry,
  ]);

  const checkoutSignature = useMemo(() => JSON.stringify({
    items: props.items,
    shippingMethod: props.shippingMethod,
    couponCode: props.couponCode || '',
    customer,
    sandboxScenario: sandbox ? props.sandboxScenario || 'three_ds' : '',
  }), [props.items, props.shippingMethod, props.couponCode, customer, sandbox, props.sandboxScenario]);
  const latestCheckoutSignatureRef = useRef(checkoutSignature);
  latestCheckoutSignatureRef.current = checkoutSignature;
  const previousCustomerRef = useRef(customer);

  function isAttemptActive(attempt: number): boolean {
    return mountedRef.current && attemptRef.current === attempt;
  }

  function assertAttemptActive(attempt: number): void {
    if (!isAttemptActive(attempt)) {
      const error = new Error('Payment attempt is no longer active');
      error.name = 'StalePaymentAttemptError';
      throw error;
    }
  }

  function assertCheckoutUnchanged(signature: string): void {
    if (latestCheckoutSignatureRef.current !== signature) {
      const error = new Error('Checkout details changed while payment was being prepared. Review the updated total and try again.');
      error.name = 'CheckoutChangedError';
      throw error;
    }
  }

  function clearRedirectRecovery(): void {
    if (redirectRecoveryTimerRef.current) {
      clearTimeout(redirectRecoveryTimerRef.current);
      redirectRecoveryTimerRef.current = null;
    }
  }

  function beginAttempt(): number {
    clearRedirectRecovery();
    const attempt = ++attemptRef.current;
    inFlightRef.current = true;
    phaseRef.current = 'preparing';
    return attempt;
  }

  function finishAttempt(attempt: number): void {
    if (attemptRef.current === attempt) inFlightRef.current = false;
  }

  function updateCardFailureState(outcome: CardAttemptOutcome, cardKey?: string): void {
    if (!mountedRef.current) return;
    const next = nextCardFailureState(cardFailureStateRef.current, { outcome, cardKey });
    cardFailureStateRef.current = next;
    writeCardFailureState(getCardFailureSessionStore(), next);
    setCardFailureState(next);
  }

  function presentIdentifiedCardFailure(result: IdentifiedCardFailure): void {
    if (!result.identified) {
      setErrorMessage('We could not verify which card was used. No additional failure was counted. You can manually try another card or use PayPal or Google Pay.');
      return;
    }
    if (result.cardKey && isCardLockedForSession(result.state, result.cardKey)) {
      // A retry of the already locked card never clears or extends its lock.
      // Hiding the container triggers the SDK cleanup; a later manual switch
      // creates and mounts a fresh Card Element instead of reusing dead DOM.
      setCardSwitching(false);
      if (result.alreadyLocked) {
        setErrorMessage('This card is still locked for this checkout session. Use another card, PayPal, or Google Pay.');
      }
      return;
    }
    if (cardSwitching) {
      setErrorMessage('Card identity confirmed. This card is not locked; you can retry it or choose another payment method.');
    }
  }

  async function recordExplicitCardFailure(intentId: string, attempt: number): Promise<void> {
    const result = await recordExplicitCardFailureWithIdentity({
      state: cardFailureStateRef.current,
      lookupCardKey: async () => {
        // Card details never leave Airwallex's iframe. The server resolves the
        // latest PaymentAttempt and returns only its hashed provider fingerprint.
        const reference = intentRef.current?.order_number;
        if (sandbox && !reference) throw new Error('Sandbox reference is unavailable');
        const { response, data } = await fetchAirwallexJsonWithTimeout(
          sandbox ? '/api/airwallex/preview/card-attempt' : '/api/airwallex/card-attempt',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(sandbox ? { intent_id: intentId, reference } : { intent_id: intentId }),
          },
          CARD_ATTEMPT_LOOKUP_TIMEOUT_MS,
        );
        if (!isAttemptActive(attempt)) throw new Error('Payment attempt is no longer active');
        if (!response.ok) throw new Error('Card identity is temporarily unavailable');
        return data?.cardKey;
      },
    });
    if (!isAttemptActive(attempt)) return;
    cardFailureStateRef.current = result.state;
    writeCardFailureState(getCardFailureSessionStore(), result.state);
    setCardFailureState(result.state);
    presentIdentifiedCardFailure(result);
  }

  function useAnotherCard(): void {
    if (inFlightRef.current) return;
    // Do not clear or shorten any persisted lock. This explicit manual entry
    // only reveals a freshly mounted Card Element for provider identification.
    setCardSwitching(true);
    phaseRef.current = 'idle';
    setPhase('idle');
    setErrorMessage('');
    setFormMessage('');
    setSetupError('');
  }

  useEffect(() => {
    mountedRef.current = true;
    const storedState = readCardFailureState(getCardFailureSessionStore());
    cardFailureStateRef.current = storedState;
    setCardFailureState(storedState);
    return () => {
      mountedRef.current = false;
      attemptRef.current += 1;
      inFlightRef.current = false;
      clearRedirectRecovery();
    };
  }, []);

  useEffect(() => {
    if (!cardLockExpiry) return;
    const remaining = cardLockExpiry - Date.now();
    const timer = window.setTimeout(() => {
      const restored = readCardFailureState(getCardFailureSessionStore());
      cardFailureStateRef.current = restored;
      writeCardFailureState(getCardFailureSessionStore(), restored);
      setCardFailureState(restored);
    }, Math.max(0, remaining) + 10);
    return () => window.clearTimeout(timer);
  }, [cardLockExpiry]);

  useEffect(() => {
    if (cardDisabled) {
      setCardReady(false);
      setCardComplete(false);
      paymentsRef.current = null;
      return;
    }
    let cancelled = false;
    setCardReady(false);
    setCardComplete(false);

    async function setupCardElement() {
      try {
        const sdk = await withPaymentDeadline(
          import('@airwallex/components-sdk'),
          SDK_INIT_TIMEOUT_MS,
          'Airwallex SDK import',
        );
        if (cancelled || !mountedRef.current) return;
        const { payments } = await withPaymentDeadline(
          sdk.init({ env: sdkEnv, enabledElements: ['payments'] }),
          SDK_INIT_TIMEOUT_MS,
          'Airwallex SDK initialization',
        );
        if (cancelled || !mountedRef.current) return;
        if (!payments) throw new Error('Airwallex Payments is unavailable');
        paymentsRef.current = payments;

        const card = payments.createElement('card', {
          // The container exists before setup runs. Airwallex renders any bank
          // 3DS challenge here; the SDK also handles device fingerprinting.
          authFormContainer: AUTH_FORM_CONTAINER_ID,
          // Keep capture with this confirmed PaymentIntent; never create a
          // second capture action after an embedded 3DS challenge completes.
          autoCapture: true,
        });
        if (!card) throw new Error('Airwallex Card Element is unavailable');
        cardRef.current = card;
        // This SDK binds DOM event listeners in on() only after mount() has
        // established domElement. Registering earlier leaves callbacks stored
        // but disconnected from the real Airwallex ready/change events.
        card.mount(CARD_CONTAINER_ID);
        card.on('ready', () => {
          if (!cancelled) setCardReady(true);
        });
        card.on('change', (event) => {
          if (cancelled) return;
          // The live payments bundle emits detail.complete. The installed SDK
          // declaration incorrectly calls this field completed.
          const complete = (event.detail as unknown as { complete?: boolean }).complete === true;
          setCardComplete(complete);
          if (complete) setFormMessage('');
        });
      } catch {
        if (!cancelled) {
          setCardReady(false);
          setSetupError('The secure card form could not be loaded. Try again or use PayPal.');
        }
      }
    }

    void setupCardElement();
    return () => {
      cancelled = true;
      const card = cardRef.current;
      cardRef.current = null;
      paymentsRef.current = null;
      if (card) {
        try { card.destroy(); } catch {}
      }
    };
  }, [setupAttempt, cardDisabled, sdkEnv]);

  useEffect(() => {
    if (previousCustomerRef.current === customer) return;
    previousCustomerRef.current = customer;
    // Remove a stale validation summary as soon as the buyer edits the form.
    setFormMessage('');
  }, [customer]);

  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      if (!event.persisted || !mountedRef.current || phaseRef.current !== 'redirecting') return;
      clearRedirectRecovery();
      inFlightRef.current = false;
      setPhase('unverified');
      setErrorMessage('We could not confirm the payment after returning to checkout. Do not start another payment; use Check payment status or contact support.');
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, []);

  function focusCheckoutField(field: CheckoutField) {
    const input = (document.querySelector(`[name="${field}"]`) ||
      (field === 'country' ? document.querySelector('[aria-label="Country"]') : null)) as HTMLElement | null;
    input?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    window.setTimeout(() => input?.focus(), 300);
  }

  function validateForm(): boolean {
    const validation = validateAirwallexCustomer(customer);
    if (validation) {
      setFormMessage(validation.message);
      props.onValidationError(validation);
      focusCheckoutField(validation.field);
      return false;
    }
    setFormMessage('');
    props.onValidationError(null);
    return true;
  }

  async function ensureIntent(attempt: number): Promise<CreatedIntent> {
    const requestSignature = checkoutSignature;
    assertAttemptActive(attempt);
    assertCheckoutUnchanged(requestSignature);
    const existing = intentRef.current;
    if (existing?.checkoutSignature === requestSignature) return existing;

    const { response: res, data } = await fetchAirwallexJsonWithTimeout(
      sandbox ? '/api/airwallex/preview/create-intent' : '/api/airwallex/create-intent',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // No real cart, contact, attribution or address reaches the Preview route.
        body: JSON.stringify(sandbox ? { scenario: props.sandboxScenario || 'three_ds' } : {
          items: props.items,
          shippingMethod: props.shippingMethod,
          couponCode: props.couponCode || undefined,
          customer: {
            email: customer.email,
            firstName: customer.firstName,
            lastName: customer.lastName,
            phone: customer.phone || undefined,
          },
          shippingAddress: {
            address: customer.address,
            city: customer.city,
            state: customer.state,
            postalCode: customer.postcode,
            country: customer.country,
          },
        }),
      },
      CREATE_INTENT_TIMEOUT_MS,
    );
    assertAttemptActive(attempt);
    assertCheckoutUnchanged(requestSignature);
    if (!res.ok) throw new Error(data?.error || 'Could not initialize card payment.');
    if (!data?.intent_id || !data?.client_secret || !data?.order_number || (sandbox && data?.test_only !== true)) {
      throw new Error('Payment initialization incomplete.');
    }

    const created: CreatedIntent = {
      intent_id: data.intent_id,
      client_secret: data.client_secret,
      order_number: data.order_number,
      checkoutSignature: requestSignature,
    };
    intentRef.current = created;
    if (sandbox) rememberCardFailurePreviewIntent(created.intent_id, created.order_number);
    setPendingOrderNumber(created.order_number);
    return created;
  }

  async function getPayments(attempt: number, requestSignature: string): Promise<Payment.Airwallex> {
    if (paymentsRef.current) return paymentsRef.current;
    const sdk = await withPaymentDeadline(
      import('@airwallex/components-sdk'),
      SDK_INIT_TIMEOUT_MS,
      'Airwallex SDK import',
    );
    assertAttemptActive(attempt);
    assertCheckoutUnchanged(requestSignature);
    const { payments } = await withPaymentDeadline(
      sdk.init({ env: sdkEnv, enabledElements: ['payments'] }),
      SDK_INIT_TIMEOUT_MS,
      'Airwallex SDK initialization',
    );
    assertAttemptActive(attempt);
    assertCheckoutUnchanged(requestSignature);
    if (!payments) throw new Error('Airwallex Payments is unavailable');
    paymentsRef.current = payments;
    return payments;
  }

  async function startCardPayment() {
    if (cardDisabled || inFlightRef.current || ['preparing', 'confirming', 'redirecting', 'unverified'].includes(phase) || !validateForm()) return;
    const card = cardRef.current;
    if (!card || !isCardElementInteractive(cardReady, cardComplete)) {
      setSetupError('The secure card form is not ready yet. Please try again in a moment.');
      return;
    }
    if (!cardComplete) {
      setFormMessage('Please complete your card details before paying.');
      const container = document.getElementById(CARD_CONTAINER_ID);
      container?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      window.setTimeout(() => cardRef.current?.focus(), 300);
      return;
    }

    const attempt = beginAttempt();
    let confirmationStarted = false;
    let confirmedIntentId = '';
    setErrorMessage('');
    setSetupError('');
    setPhase('preparing');
    try {
      const intent = await ensureIntent(attempt);
      assertAttemptActive(attempt);
      assertCheckoutUnchanged(intent.checkoutSignature);
      confirmedIntentId = intent.intent_id;
      confirmationStarted = true;
      phaseRef.current = 'confirming';
      setPhase('confirming');
      // One browser-side confirmation only. Do not add a server-side Native API
      // confirm after this call; Card Element already handles 3DS and fingerprinting.
      const result = await withPaymentDeadline(
        card.confirm({
          intent_id: intent.intent_id,
          client_secret: intent.client_secret,
          payment_method: buildCardPaymentMethod(sandbox ? PREVIEW_CUSTOMER : customer),
        }),
        CARD_CONFIRM_TIMEOUT_MS,
        'Airwallex card confirmation',
      );
      if (!isAttemptActive(attempt)) return;
      assertCheckoutUnchanged(intent.checkoutSignature);

      if (result.status === 'SUCCEEDED') {
        updateCardFailureState('succeeded');
        phaseRef.current = 'redirecting';
        setPhase('redirecting');
        window.location.assign(sandbox
          ? buildCardFailurePreviewResultUrl(window.location.origin, intent.order_number, 'success', intent.intent_id)
          : buildAirwallexSuccessUrl(intent.order_number, window.location.origin));
        return;
      }
      if (result.status === 'REQUIRES_PAYMENT_METHOD') {
        setPhase('failed');
        setErrorMessage('Your card or bank verification was not completed. No payment has been confirmed.');
        await recordExplicitCardFailure(intent.intent_id, attempt);
        return;
      }
      if (result.status === 'CANCELLED') {
        updateCardFailureState('cancelled');
        intentRef.current = null;
        setPhase('failed');
        setErrorMessage('Card verification was cancelled. No payment has been confirmed; you can retry or choose PayPal or Google Pay.');
        if (sandbox) window.location.assign(buildCardFailurePreviewResultUrl(window.location.origin, intent.order_number, 'cancelled', intent.intent_id));
        return;
      }

      updateCardFailureState('unknown');
      setPhase('unverified');
    } catch (error) {
      if (!isAttemptActive(attempt)) return;
      if (isPaymentCancellation(error)) {
        intentRef.current = null;
        updateCardFailureState('cancelled');
        setPhase('failed');
        setErrorMessage('Card verification was cancelled. No payment has been confirmed; you can retry or choose PayPal or Google Pay.');
        if (sandbox && intentRef.current === null && pendingOrderNumber) {
          window.location.assign(buildCardFailurePreviewResultUrl(window.location.origin, pendingOrderNumber, 'cancelled'));
        }
      } else if (isExplicitPaymentFailure(error)) {
        setPhase('failed');
        setErrorMessage('Your bank declined the payment or could not verify it. Check the details, try another card, or use PayPal or Google Pay.');
        if (confirmedIntentId) await recordExplicitCardFailure(confirmedIntentId, attempt);
      } else if (!confirmationStarted) {
        updateCardFailureState('pre_confirmation_failure');
        // Creating an intent does not charge the buyer, so an initialization
        // failure is safe to retry with the same cart and coupon.
        setPhase('failed');
        setErrorMessage(isTimeoutError(error)
          ? 'Secure payment setup timed out before card confirmation was sent. No payment has been confirmed; please try again.'
          : getPaymentErrorMessage(error, 'Card payment could not be started.'));
      } else {
        updateCardFailureState('unknown');
        // Once confirm was called, a network/timeout error has an unknown
        // outcome. Status verification is safe; another charge is not.
        setPhase('unverified');
      }
    } finally {
      finishAttempt(attempt);
    }
  }

  async function startHostedPayment(googlePayOnly = false) {
    if (inFlightRef.current || ['preparing', 'confirming', 'redirecting', 'unverified'].includes(phase) || !validateForm()) return;
    const attempt = beginAttempt();
    let redirectStarted = false;
    setErrorMessage('');
    setSetupError('');
    setPhase('preparing');
    try {
      const [intent, payments] = await Promise.all([ensureIntent(attempt), getPayments(attempt, checkoutSignature)]);
      assertAttemptActive(attempt);
      assertCheckoutUnchanged(intent.checkoutSignature);
      phaseRef.current = 'redirecting';
      setPhase('redirecting');
      redirectStarted = true;
      // Local 1.37.1 types redirectToCheckout as void | string. That return
      // value does not establish payment/navigation status, so do not await or
      // interpret it as a success/failure signal.
      const hostedOptions = buildHostedCheckoutOptions({
        intentId: intent.intent_id,
        clientSecret: intent.client_secret,
        orderNumber: intent.order_number,
        country: sandbox ? PREVIEW_CUSTOMER.country : customer.country,
        googlePayOnly,
        origin: window.location.origin,
      });
      if (sandbox) {
        hostedOptions.env = AIRWALLEX_SANDBOX_SDK_ENV;
        hostedOptions.successUrl = buildCardFailurePreviewResultUrl(window.location.origin, intent.order_number, 'success', intent.intent_id);
        hostedOptions.cancelUrl = buildCardFailurePreviewResultUrl(window.location.origin, intent.order_number, 'cancelled', intent.intent_id);
      }
      payments.redirectToCheckout(hostedOptions);
      redirectRecoveryTimerRef.current = setTimeout(() => {
        if (!isAttemptActive(attempt) || phaseRef.current !== 'redirecting') return;
        inFlightRef.current = false;
        setPhase('unverified');
        setErrorMessage('Hosted checkout did not complete its redirect. The payment result is unknown; use Check payment status instead of starting another payment.');
      }, HPP_REDIRECT_RECOVERY_MS);
    } catch (error) {
      if (!isAttemptActive(attempt)) return;
      if (redirectStarted) {
        setPhase('unverified');
        setErrorMessage('The hosted checkout result is unknown. Use Check payment status before considering another payment.');
      } else {
        setPhase('failed');
        setErrorMessage(isTimeoutError(error)
          ? 'Secure payment setup timed out before hosted checkout opened. No payment has been confirmed; please try again.'
          : getPaymentErrorMessage(error, 'Secure checkout could not be started.'));
      }
    } finally {
      finishAttempt(attempt);
    }
  }

  const processing = phase === 'preparing' || phase === 'confirming' || phase === 'redirecting';
  const paymentLocked = processing || phase === 'unverified';
  const payHelpMessage = formMessage || (paymentLocked
    ? phase === 'unverified'
      ? 'Payment status is being checked. Do not submit another payment.'
      : 'Payment is in progress. Please wait without submitting again.'
    : !isCardElementInteractive(cardReady, cardComplete) && !setupError
      ? 'Enter your card details to enable Pay by Card.'
      : '');

  // Lock both payment-method radios in the parent while a charge is in flight
  // or its outcome is unknown. Only an explicit failure releases the channel.
  useEffect(() => {
    props.onPaymentLockChange(paymentLocked);
  }, [paymentLocked, props.onPaymentLockChange]);
  useEffect(() => () => props.onPaymentLockChange(false), [props.onPaymentLockChange]);

  return (
    <div className="w-full">
      <label htmlFor={CARD_CONTAINER_ID} hidden={cardDisabled} className="mb-2 block text-sm font-medium text-gray-700">
        Card details
      </label>
      <div id={CARD_CONTAINER_ID} hidden={cardDisabled} className="min-h-[48px] w-full rounded-lg border border-gray-300 bg-white p-3" />
      <div id={AUTH_FORM_CONTAINER_ID} hidden={cardDisabled} className="mt-3 w-full overflow-auto" aria-live="polite" />

      {setupError && !cardDisabled && (
        <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3" role="alert">
          <p className="text-sm text-amber-800">{setupError}</p>
          <button
            type="button"
            onClick={() => {
              setSetupError('');
              setCardReady(false);
              setCardComplete(false);
              setSetupAttempt((attempt) => attempt + 1);
            }}
            className="mt-2 text-sm font-semibold text-primary underline"
          >
            Reload card form
          </button>
        </div>
      )}

      <p hidden={cardDisabled} className="mt-3 text-xs leading-5 text-gray-600">
        Your bank may ask you to verify this purchase with a code or app approval — that&apos;s normal, just follow the prompt.
      </p>

      {payHelpMessage && !cardDisabled && (
        <p
          id="airwallex-pay-help"
          className={formMessage
            ? 'mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700'
            : 'mt-3 text-sm text-gray-600'}
          role={formMessage ? 'alert' : 'status'}
        >
          {payHelpMessage}
        </p>
      )}

      {!cardDisabled && (
        <button
          type="button"
          onClick={() => void startCardPayment()}
          aria-describedby={payHelpMessage ? 'airwallex-pay-help' : undefined}
          disabled={paymentLocked || !isCardElementInteractive(cardReady, cardComplete)}
          className="btn-primary mt-3 w-full rounded-lg px-6 py-3 text-base font-semibold disabled:opacity-60"
        >
          {phase === 'preparing' && 'Preparing secure payment…'}
          {phase === 'confirming' && 'Confirming with your bank…'}
          {phase === 'redirecting' && 'Checking payment status…'}
          {(phase === 'idle' || phase === 'failed' || phase === 'unverified') && 'Pay by Card'}
        </button>
      )}

      {phase === 'failed' && !cardDisabled && (
        <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-4" role="alert">
          <p className="font-semibold text-red-800">Payment didn&apos;t go through</p>
          <p className="mt-1 text-sm text-red-700">{errorMessage}</p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={() => void startCardPayment()}
              className="rounded-lg bg-red-700 px-4 py-2 text-sm font-semibold text-white"
            >
              Try again
            </button>
            <button
              type="button"
              onClick={props.onUsePayPal}
              className="rounded-lg border border-[#003087] px-4 py-2 text-sm font-semibold text-[#003087]"
            >
              Or pay with PayPal
            </button>
          </div>
        </div>
      )}

      {cardDisabled && (
        <div
          data-testid="card-session-fallback"
          className="mt-3 rounded-lg border border-red-200 bg-red-50 p-4"
          role="alert"
        >
          <p className="font-semibold text-red-800">Card payment is unavailable for this checkout session</p>
          <p className="mt-1 text-sm text-red-700">
            The same card had two explicit failures within 24 hours. Its lock remains in this tab until the original expiry; use another card or choose a wallet below.
          </p>
          <button
            type="button"
            data-testid="use-another-card"
            onClick={useAnotherCard}
            className="mt-3 rounded-lg bg-red-700 px-4 py-2 text-sm font-semibold text-white"
          >
            Use another card
          </button>
          <button
            type="button"
            onClick={props.onUsePayPal}
            className="mt-3 rounded-lg border border-[#003087] px-4 py-2 text-sm font-semibold text-[#003087]"
          >
            Pay with PayPal
          </button>
        </div>
      )}

      {phase === 'unverified' && pendingOrderNumber && (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-4" role="alert">
          <p className="font-semibold text-amber-900">Payment status needs checking</p>
          <p className="mt-1 text-sm text-amber-800">
            We could not confirm the bank result. Do not submit another payment while we check this attempt.
          </p>
          <Link
            href={sandbox
              ? buildCardFailurePreviewResultUrl(window.location.origin, pendingOrderNumber, 'unverified', intentRef.current?.intent_id)
              : buildAirwallexSuccessUrl(pendingOrderNumber, window.location.origin)}
            className="mt-3 inline-block rounded-lg bg-amber-700 px-4 py-2 text-sm font-semibold text-white"
          >
            Check payment status
          </Link>
        </div>
      )}

      <div className="mt-4 border-t pt-4">
        <button
          type="button"
          onClick={() => void startHostedPayment(true)}
          disabled={paymentLocked}
          className="w-full rounded-lg bg-black px-6 py-3 text-sm font-semibold text-white disabled:opacity-60"
        >
          Pay with Google Pay
        </button>
        <button
          type="button"
          onClick={() => void startHostedPayment(false)}
          disabled={paymentLocked}
          className="mt-2 w-full text-sm font-semibold text-primary underline disabled:opacity-60"
        >
          Use Airwallex secure checkout instead
        </button>
        <p className="mt-2 text-[11px] leading-4 text-gray-400">
          Card details are handled by Airwallex and never touch our servers. Google Pay opens in Airwallex&apos;s secure checkout.
        </p>
      </div>
    </div>
  );
}
