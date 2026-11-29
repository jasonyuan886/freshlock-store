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

export function buildAirwallexSuccessUrl(orderNumber: string): string {
  return `https://www.freshlocksealer.com/checkout/success?payment_method=airwallex&order_number=${encodeURIComponent(orderNumber)}`;
}

export function buildHostedCheckoutOptions(args: {
  intentId: string;
  clientSecret: string;
  orderNumber: string;
  country: string;
  googlePayOnly?: boolean;
}): Payment.HostPaymentPage {
  return {
    env: 'prod',
    mode: 'payment',
    intent_id: args.intentId,
    client_secret: args.clientSecret,
    currency: 'USD',
    country_code: normalizeCountryCode(args.country),
    methods: args.googlePayOnly ? ['googlepay'] : ['card', 'googlepay'],
    requiredBillingContactFields: ['name', 'email', 'country_code', 'address', 'phone'],
    successUrl: buildAirwallexSuccessUrl(args.orderNumber),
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
  'authentication_rejected',
  '3ds_authentication_failed',
  'expired_card',
  'incorrect_cvc',
  'invalid_cvc',
  'invalid_card_number',
  'insufficient_funds',
  'cancelled',
  'canceled',
]);

export function isExplicitPaymentFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; type?: unknown; status?: unknown };
  return [candidate.code, candidate.type, candidate.status]
    .filter((value): value is string => typeof value === 'string')
    .some((value) => EXPLICIT_PAYMENT_FAILURE_CODES.has(value.toLowerCase()));
}
