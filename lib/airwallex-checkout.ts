import type { Payment } from '@airwallex/components-sdk';

export type AirwallexCustomer = {
  email: string;
  firstName: string;
  lastName: string;
  phone?: string;
  address: string;
  city: string;
  state: string;
  postcode: string;
  country: string;
};

export type CheckoutField = keyof AirwallexCustomer;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PRODUCTION_CHECKOUT_ORIGIN = 'https://www.freshlocksealer.com';

function checkoutOrigin(origin?: string): string {
  return origin?.trim().replace(/\/+$/, '') || PRODUCTION_CHECKOUT_ORIGIN;
}

export function normalizeCountryCode(country: string): string {
  return country.trim().toUpperCase();
}

export function buildCardPaymentMethod(customer: AirwallexCustomer): Payment.PaymentMethodObjType {
  const firstName = customer.firstName.trim();
  const lastName = customer.lastName.trim();
  return {
    card: {
      name: `${firstName} ${lastName}`.trim(),
    },
    billing: {
      email: customer.email.trim(),
      phone_number: customer.phone?.trim() || undefined,
      first_name: firstName,
      last_name: lastName,
      address: {
        country_code: normalizeCountryCode(customer.country),
        city: customer.city.trim(),
        state: customer.state.trim(),
        street: customer.address.trim(),
        postcode: customer.postcode.trim(),
      },
    },
  };
}

export function buildAirwallexSuccessUrl(orderNumber: string, origin?: string): string {
  return `${checkoutOrigin(origin)}/checkout/success?payment_method=airwallex&order_number=${encodeURIComponent(orderNumber)}`;
}

export function buildAirwallexCancelUrl(orderNumber: string, origin?: string): string {
  return `${checkoutOrigin(origin)}/checkout?payment_method=airwallex&payment_status=cancelled&order_number=${encodeURIComponent(orderNumber)}`;
}

// The current HPP API supports cancelUrl, but the installed 1.37.1 typings do
// not declare it yet. Extend the local type explicitly rather than upgrading
// dependencies or using the deprecated failUrl for a buyer cancellation.
export type AirwallexHostedCheckoutOptions = Payment.HostPaymentPage & {
  cancelUrl?: string;
};

export function buildHostedCheckoutOptions(args: {
  intentId: string;
  clientSecret: string;
  orderNumber: string;
  country: string;
  googlePayOnly?: boolean;
  origin?: string;
}): AirwallexHostedCheckoutOptions {
  return {
    env: 'prod',
    mode: 'payment',
    intent_id: args.intentId,
    client_secret: args.clientSecret,
    currency: 'USD',
    country_code: normalizeCountryCode(args.country),
    methods: args.googlePayOnly ? ['googlepay'] : ['card', 'googlepay'],
    // `address` already includes country_code. The SDK requires either the
    // complete address or the standalone country_code field, never both.
    requiredBillingContactFields: ['name', 'email', 'address', 'phone'],
    successUrl: buildAirwallexSuccessUrl(args.orderNumber, args.origin),
    cancelUrl: buildAirwallexCancelUrl(args.orderNumber, args.origin),
  };
}

export function validateAirwallexCustomer(
  customer: AirwallexCustomer,
): { field: CheckoutField; message: string } | null {
  if (!EMAIL_RE.test(customer.email.trim())) {
    return { field: 'email', message: 'Please enter a valid email address in Contact information.' };
  }
  const required: Array<{ field: CheckoutField; label: string }> = [
    { field: 'firstName', label: 'first name' },
    { field: 'lastName', label: 'last name' },
    { field: 'phone', label: 'phone number' },
    { field: 'address', label: 'street address' },
    { field: 'city', label: 'city' },
    { field: 'state', label: 'state or province' },
    { field: 'postcode', label: 'ZIP or postal code' },
    { field: 'country', label: 'country' },
  ];
  const missing = required.find(({ field }) => !customer[field]?.trim());
  return missing
    ? { field: missing.field, message: `Please complete your ${missing.label} before paying.` }
    : null;
}

const EXPLICIT_PAYMENT_FAILURE_CODES = new Set([
  'payment_method_declined',
  'card_declined',
  'processor_declined',
  'authentication_failed',
  'authentication_declined',
  'authentication_rejected',
  'authorization_failed',
  '3ds_authentication_failed',
  '3ds_not_supported',
  'no_3ds_liability_shift',
  'issuer_declined',
  'risk_declined',
  'payment_failed',
  'expired_card',
  'incorrect_cvc',
  'invalid_cvc',
  'invalid_card_number',
  'insufficient_funds',
  'cancelled',
  'canceled',
]);

export function isPaymentCancellation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; type?: unknown; status?: unknown };
  return [candidate.code, candidate.type, candidate.status]
    .filter((value): value is string => typeof value === 'string')
    .some((value) => ['cancelled', 'canceled'].includes(value.toLowerCase()));
}

export function isExplicitPaymentFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; type?: unknown; status?: unknown };
  return [candidate.code, candidate.type, candidate.status]
    .filter((value): value is string => typeof value === 'string')
    .some((value) => EXPLICIT_PAYMENT_FAILURE_CODES.has(value.toLowerCase()));
}

export function paymentTimeoutError(label: string, timeoutMs: number): Error {
  const error = new Error(`${label} timed out after ${Math.max(0, timeoutMs)}ms`);
  error.name = 'TimeoutError';
  return error;
}

// A finite deadline for non-fetch SDK Promises. The caller remains responsible
// for checking mounted/attempt state after the await; a late SDK resolution
// must never confirm, redirect, or update an unmounted checkout.
export async function withPaymentDeadline<T>(
  operation: PromiseLike<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(paymentTimeoutError(label, timeoutMs)), Math.max(0, timeoutMs));
  });
  try {
    return await Promise.race([Promise.resolve(operation), timeoutPromise]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

// One abortable deadline covers both response headers and the JSON body. The
// timeout rejects before aborting so an abort-aware mock cannot reclassify it.
export async function fetchAirwallexJsonWithTimeout(
  input: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ response: Response; data: any }> {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      reject(paymentTimeoutError('Airwallex payment request', timeoutMs));
      controller.abort();
    }, Math.max(0, timeoutMs));
  });

  try {
    const response = await Promise.race([
      fetch(input, { ...init, signal: controller.signal }),
      timeoutPromise,
    ]);
    const data = await Promise.race([response.json(), timeoutPromise]).catch((error) => {
      if (error?.name === 'TimeoutError') throw error;
      return null;
    });
    return { response, data };
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
