import {
  CARD_FAILURE_PREVIEW_SCENARIOS,
  type CardFailurePreviewScenario,
  type PreviewConfig,
} from '@/lib/airwallex-preview-mode';

export class PreviewProviderError extends Error {
  readonly httpStatus: number;
  readonly providerCode: string | null;

  constructor(operation: string, httpStatus: number, providerCode?: string | null) {
    super(`${operation} failed${providerCode ? `: ${providerCode}` : ` with HTTP ${httpStatus}`}`);
    this.name = 'PreviewProviderError';
    this.httpStatus = httpStatus;
    this.providerCode = providerCode || null;
  }
}

function safeText(value: unknown, maxLength = 160): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function providerCode(data: any): string | null {
  return safeText(data?.code || data?.error?.code, 100) || null;
}

async function responseJson(response: Response): Promise<any> {
  return response.json().catch(() => ({}));
}

async function authenticate(config: PreviewConfig, fetchImpl: typeof fetch): Promise<string> {
  const response = await fetchImpl(`${config.apiBase}/api/v1/authentication/login`, {
    method: 'POST',
    headers: {
      'x-client-id': config.clientId,
      'x-api-key': config.apiKey,
      'Content-Type': 'application/json',
    },
    body: '{}',
    cache: 'no-store',
    signal: AbortSignal.timeout(20_000),
  });
  const data = await responseJson(response);
  if (!response.ok) throw new PreviewProviderError('Sandbox authentication', response.status, providerCode(data));
  const token = safeText(data?.token, 4096);
  if (!token) throw new PreviewProviderError('Sandbox authentication', 502, 'missing_token');
  return token;
}

async function authorizedFetch(args: {
  config: PreviewConfig;
  path: string;
  operation: string;
  init?: RequestInit;
  fetchImpl?: typeof fetch;
}): Promise<any> {
  const fetchImpl = args.fetchImpl || fetch;
  const token = await authenticate(args.config, fetchImpl);
  const response = await fetchImpl(`${args.config.apiBase}${args.path}`, {
    ...args.init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(args.init?.headers || {}),
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(20_000),
  });
  const data = await responseJson(response);
  if (!response.ok) throw new PreviewProviderError(args.operation, response.status, providerCode(data));
  return data;
}

/** Creates only an isolated provider intent: no order store, email, GA4 or webhook. */
export async function createCardFailurePreviewIntent(args: {
  config: PreviewConfig;
  reference: string;
  scenario: CardFailurePreviewScenario;
  fetchImpl?: typeof fetch;
}): Promise<{ intent_id: string; client_secret: string; order_number: string; amount: number; currency: string; status: string }> {
  const scenario = CARD_FAILURE_PREVIEW_SCENARIOS[args.scenario];
  const returnUrl = `${args.config.origin}/card-failure-sandbox?sandbox_reference=${encodeURIComponent(args.reference)}&sandbox_outcome=returned`;
  const data = await authorizedFetch({
    config: args.config,
    path: '/api/v1/pa/payment_intents/create',
    operation: 'Sandbox PaymentIntent creation',
    fetchImpl: args.fetchImpl,
    init: {
      method: 'POST',
      body: JSON.stringify({
        request_id: args.reference,
        amount: scenario.amount,
        currency: scenario.currency,
        merchant_order_id: args.reference,
        descriptor: 'FRESHLOCK CARD FAILURE TEST',
        return_url: returnUrl,
        customer: {
          email: 'sandbox.buyer@example.com',
          first_name: 'Sandbox',
          last_name: 'Buyer',
          phone_number: '+14155552671',
        },
        metadata: { freshlock_test: 'CARD_FAILURE_SWITCH', scenario: args.scenario },
      }),
    },
  });
  const intentId = safeText(data?.id);
  const clientSecret = safeText(data?.client_secret, 4096);
  if (!intentId || !clientSecret) throw new PreviewProviderError('Sandbox PaymentIntent creation', 502, 'missing_intent_fields');
  return {
    intent_id: intentId,
    client_secret: clientSecret,
    order_number: args.reference,
    amount: scenario.amount,
    currency: scenario.currency,
    status: safeText(data?.status, 80).toUpperCase(),
  };
}

/** Raw provider data stays server-side; routes project only safe response fields. */
export async function retrieveCardFailurePreviewIntent(args: {
  config: PreviewConfig;
  intentId: string;
  fetchImpl?: typeof fetch;
}): Promise<any> {
  return authorizedFetch({
    config: args.config,
    path: `/api/v1/pa/payment_intents/${encodeURIComponent(args.intentId)}`,
    operation: 'Sandbox PaymentIntent retrieval',
    fetchImpl: args.fetchImpl,
    init: { method: 'GET' },
  });
}

export function assertMatchingPreviewIntent(data: any, intentId: string, reference: string): void {
  if (safeText(data?.id) !== intentId || safeText(data?.merchant_order_id) !== reference || safeText(data?.currency, 3).toUpperCase() !== 'USD') {
    throw new PreviewProviderError('Sandbox PaymentIntent validation', 409, 'intent_reference_mismatch');
  }
}

export function safePreviewStatus(data: any) {
  const attempt = data?.latest_payment_attempt || data?.latest_attempt || {};
  return {
    intent_id: safeText(data?.id),
    reference: safeText(data?.merchant_order_id),
    status: safeText(data?.status, 80).toUpperCase(),
    amount: typeof data?.amount === 'number' && Number.isFinite(data.amount) ? data.amount : null,
    currency: safeText(data?.currency, 3).toUpperCase(),
    attempt_id: safeText(attempt?.id) || null,
    attempt_status: safeText(attempt?.status, 80).toUpperCase() || null,
    failure_code: safeText(attempt?.code || attempt?.error?.code || attempt?.failure_code || data?.last_payment_error?.code, 100) || null,
    test_only: true,
  };
}
