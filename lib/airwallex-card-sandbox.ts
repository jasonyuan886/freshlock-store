import type { ReadyCardSandboxConfig } from '@/lib/airwallex-card-test-mode';
import { normalizeSandboxCode, type CardSandboxStatusResponse } from '@/lib/airwallex-card-sandbox-result';
import { CARD_SANDBOX_SCENARIOS, type CardSandboxScenario } from '@/lib/airwallex-card-sandbox-shared';

export class CardSandboxProviderError extends Error {
  readonly providerCode: string | null;
  readonly httpStatus: number;

  constructor(operation: string, httpStatus: number, providerCode?: string | null) {
    super(`${operation} failed${providerCode ? `: ${providerCode}` : ` with HTTP ${httpStatus}`}`);
    this.name = 'CardSandboxProviderError';
    this.httpStatus = httpStatus;
    this.providerCode = providerCode || null;
  }
}

function safeIdentifier(value: unknown, maxLength = 160): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

async function responseJson(response: Response): Promise<any> {
  return response.json().catch(() => ({}));
}

function providerCode(data: any): string | null {
  return normalizeSandboxCode(data?.code) || normalizeSandboxCode(data?.error?.code);
}

async function authenticate(config: ReadyCardSandboxConfig, fetchImpl: typeof fetch): Promise<string> {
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
  if (!response.ok) throw new CardSandboxProviderError('Airwallex sandbox authentication', response.status, providerCode(data));
  const token = safeIdentifier(data?.token, 4096);
  if (!token) throw new CardSandboxProviderError('Airwallex sandbox authentication', 502, 'missing_token');
  return token;
}

async function authorizedFetch(args: {
  config: ReadyCardSandboxConfig;
  path: string;
  init?: RequestInit;
  fetchImpl: typeof fetch;
  operation: string;
}): Promise<any> {
  const token = await authenticate(args.config, args.fetchImpl);
  const response = await args.fetchImpl(`${args.config.apiBase}${args.path}`, {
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
  if (!response.ok) throw new CardSandboxProviderError(args.operation, response.status, providerCode(data));
  return data;
}

export async function createCardSandboxIntent(args: {
  config: ReadyCardSandboxConfig;
  reference: string;
  scenario: CardSandboxScenario;
  returnUrl: string;
  fetchImpl?: typeof fetch;
}): Promise<{ intent_id: string; client_secret: string; reference: string; status: string; amount: number; currency: string }> {
  const scenario = CARD_SANDBOX_SCENARIOS[args.scenario];
  const data = await authorizedFetch({
    config: args.config,
    path: '/api/v1/pa/payment_intents/create',
    operation: 'Airwallex sandbox PaymentIntent creation',
    fetchImpl: args.fetchImpl || fetch,
    init: {
      method: 'POST',
      body: JSON.stringify({
        request_id: args.reference,
        amount: scenario.amount,
        currency: scenario.currency,
        merchant_order_id: args.reference,
        descriptor: 'FRESHLOCK CARD3DS TEST',
        return_url: args.returnUrl,
        customer: {
          email: 'sandbox.buyer@example.com',
          first_name: 'Sandbox',
          last_name: 'Buyer',
          phone_number: '+14155552671',
        },
        metadata: { freshlock_test: 'CARD3DS', scenario: args.scenario },
      }),
    },
  });
  const intentId = safeIdentifier(data?.id);
  const clientSecret = safeIdentifier(data?.client_secret, 4096);
  if (!intentId || !clientSecret) {
    throw new CardSandboxProviderError('Airwallex sandbox PaymentIntent creation', 502, 'missing_intent_fields');
  }
  return {
    intent_id: intentId,
    client_secret: clientSecret,
    reference: args.reference,
    status: safeIdentifier(data?.status, 80).toUpperCase(),
    amount: scenario.amount,
    currency: scenario.currency,
  };
}

export async function retrieveCardSandboxIntent(args: {
  config: ReadyCardSandboxConfig;
  intentId: string;
  fetchImpl?: typeof fetch;
}): Promise<CardSandboxStatusResponse> {
  const data = await authorizedFetch({
    config: args.config,
    path: `/api/v1/pa/payment_intents/${encodeURIComponent(args.intentId)}`,
    operation: 'Airwallex sandbox PaymentIntent retrieval',
    fetchImpl: args.fetchImpl || fetch,
    init: { method: 'GET' },
  });
  const attempt = data?.latest_payment_attempt || data?.latest_attempt || {};
  const failureCode = normalizeSandboxCode(attempt?.code)
    || normalizeSandboxCode(attempt?.error?.code)
    || normalizeSandboxCode(attempt?.failure_code)
    || normalizeSandboxCode(data?.last_payment_error?.code);
  return {
    intent_id: safeIdentifier(data?.id) || args.intentId,
    reference: safeIdentifier(data?.merchant_order_id),
    status: safeIdentifier(data?.status, 80).toUpperCase(),
    amount: typeof data?.amount === 'number' && Number.isFinite(data.amount) ? data.amount : null,
    currency: safeIdentifier(data?.currency, 3).toUpperCase() || 'USD',
    attempt_id: safeIdentifier(attempt?.id) || null,
    attempt_status: safeIdentifier(attempt?.status, 80).toUpperCase() || null,
    failure_code: failureCode,
  };
}
