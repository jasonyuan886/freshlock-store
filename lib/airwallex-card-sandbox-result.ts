export type CardSandboxPhase = 'pending' | 'succeeded' | 'failed' | 'unverified';

export type CardSandboxClassification = {
  phase: CardSandboxPhase;
  code: string | null;
  message: string;
};

export type CardSandboxStatusResponse = {
  intent_id: string;
  reference: string;
  status: string;
  amount: number | null;
  currency: string;
  attempt_id: string | null;
  attempt_status: string | null;
  failure_code: string | null;
};

export const CARD_SANDBOX_EXPLICIT_FAILURE_CODES = new Set([
  'authentication_declined',
  'authentication_failed',
  'authentication_rejected',
  '3ds_authentication_failed',
  'no_3ds_liability_shift',
  '3ds_not_supported',
  'payment_method_declined',
  'card_declined',
  'processor_declined',
  'issuer_declined',
  'insufficient_funds',
  'risk_declined',
  'expired_card',
  'incorrect_cvc',
  'invalid_cvc',
  'invalid_card_number',
  'validation_error',
  'cancelled',
  'canceled',
]);

const FAILURE_MESSAGES: Record<string, string> = {
  authentication_declined: 'The bank did not approve 3D Secure authentication. Try another card or payment method.',
  authentication_failed: '3D Secure authentication failed. Try another card or payment method.',
  authentication_rejected: 'The bank rejected 3D Secure authentication. Try another card or payment method.',
  '3ds_authentication_failed': '3D Secure authentication failed. Try another card or payment method.',
  no_3ds_liability_shift: 'The payment was declined because 3D Secure liability shift was not available.',
  '3ds_not_supported': 'This card cannot complete the required 3D Secure authentication.',
  issuer_declined: 'The card issuer declined the payment. Try another card or payment method.',
  insufficient_funds: 'The card has insufficient funds or credit. Try another card or payment method.',
  risk_declined: 'The payment was declined by fraud-risk controls. Try another card or payment method.',
  payment_method_declined: 'The payment method was declined. Try another card or payment method.',
  card_declined: 'The card was declined. Try another card or payment method.',
  processor_declined: 'The payment processor declined the payment. Try another card or payment method.',
  cancelled: 'Bank verification was cancelled. No successful payment was verified.',
  canceled: 'Bank verification was cancelled. No successful payment was verified.',
};

export function normalizeSandboxCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim().toLowerCase();
  return /^[a-z0-9_:-]{1,100}$/.test(code) ? code : null;
}

export function sandboxErrorCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  const candidate = error as {
    code?: unknown;
    type?: unknown;
    error?: { code?: unknown; type?: unknown };
  };
  for (const value of [candidate.code, candidate.type, candidate.error?.code, candidate.error?.type]) {
    const code = normalizeSandboxCode(value);
    if (code) return code;
  }
  return null;
}

export function isExplicitSandboxFailure(error: unknown): boolean {
  const code = sandboxErrorCode(error);
  return Boolean(code && CARD_SANDBOX_EXPLICIT_FAILURE_CODES.has(code));
}

export function classifySandboxBrowserFailure(error: unknown): CardSandboxClassification {
  const code = sandboxErrorCode(error);
  if (code && CARD_SANDBOX_EXPLICIT_FAILURE_CODES.has(code)) {
    return {
      phase: 'failed',
      code,
      message: FAILURE_MESSAGES[code] || 'The payment failed before a successful result was verified. No automatic retry was made.',
    };
  }
  return {
    phase: 'unverified',
    code,
    message: 'The browser result is inconclusive. Check the server PaymentIntent before starting another test; no automatic retry was made.',
  };
}

export function classifySandboxIntent(intent: Pick<CardSandboxStatusResponse, 'status' | 'attempt_status' | 'failure_code'>): CardSandboxClassification {
  const status = String(intent.status || '').toUpperCase();
  const code = normalizeSandboxCode(intent.failure_code);
  if (status === 'SUCCEEDED') {
    return {
      phase: 'succeeded',
      code: null,
      message: 'Server verified PaymentIntent SUCCEEDED. No production order, email, GA4 purchase, or production webhook action was triggered.',
    };
  }
  if (['REQUIRES_CUSTOMER_ACTION', 'PROCESSING', 'PENDING', 'REQUIRES_CAPTURE'].includes(status)) {
    return {
      phase: 'pending',
      code,
      message: status === 'REQUIRES_CUSTOMER_ACTION'
        ? 'Customer action is still required. Keep the 3D Secure container visible and complete the bank challenge.'
        : 'The server has not reached a terminal result. Check the same PaymentIntent again; do not create another payment.',
    };
  }
  if (status === 'CANCELLED') {
    return { phase: 'failed', code: code || 'cancelled', message: FAILURE_MESSAGES.cancelled };
  }
  if (status === 'REQUIRES_PAYMENT_METHOD') {
    if (String(intent.attempt_status || '').toUpperCase() === 'FAILED' || code) {
      return {
        phase: 'failed',
        code,
        message: (code && FAILURE_MESSAGES[code]) || 'The latest payment attempt failed. A new test requires an explicit user action; none was started automatically.',
      };
    }
    return {
      phase: 'pending',
      code: null,
      message: 'The PaymentIntent is waiting for a payment method. No successful payment has been verified.',
    };
  }
  return {
    phase: 'unverified',
    code,
    message: `Unrecognised server PaymentIntent status "${status || 'MISSING'}". Do not retry automatically; check the same intent again.`,
  };
}
