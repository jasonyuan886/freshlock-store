export const AIRWALLEX_PRODUCTION_API_BASE = 'https://api.airwallex.com';
export const AIRWALLEX_SANDBOX_API_BASE = 'https://api.sandbox.airwallex.com';
export const AIRWALLEX_SANDBOX_SDK_ENV = 'demo' as const;
export const AIRWALLEX_SANDBOX_IFRAME_ORIGIN = 'https://checkout-demo.airwallex.com';
export const CARD_FAILURE_PREVIEW_PATH = '/card-failure-sandbox';
export const CARD_FAILURE_PREVIEW_REFERENCE_PREFIX = 'CARDFAIL-';
export const CARD_FAILURE_PREVIEW_SESSION_KEY = 'freshlock.card.sandbox.latest.v1';

export const CARD_FAILURE_PREVIEW_SCENARIOS = {
  three_ds: { amount: 1, currency: 'USD', label: '3DS / authentication outcome' },
  insufficient_funds: { amount: 80.51, currency: 'USD', label: 'Issuer decline: insufficient funds' },
  suspected_fraud: { amount: 80.59, currency: 'USD', label: 'Issuer decline: suspected fraud' },
} as const;

export type CardFailurePreviewScenario = keyof typeof CARD_FAILURE_PREVIEW_SCENARIOS;

/** Result/cancel navigation stays on the verified Vercel Preview test page. */
export function buildCardFailurePreviewResultUrl(
  origin: string,
  reference: string,
  outcome: 'success' | 'cancelled' | 'returned' | 'unverified',
  intentId?: string,
): string {
  const url = new URL(CARD_FAILURE_PREVIEW_PATH, origin);
  if (url.protocol !== 'https:' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/.test(url.hostname)) {
    throw new Error('Sandbox results may return only to an HTTPS Vercel Preview');
  }
  url.searchParams.set('sandbox_reference', reference);
  url.searchParams.set('sandbox_outcome', outcome);
  if (intentId) url.searchParams.set('intent_id', intentId);
  return url.toString();
}

export function rememberCardFailurePreviewIntent(intentId: string, reference: string): void {
  try {
    window.sessionStorage.setItem(CARD_FAILURE_PREVIEW_SESSION_KEY, JSON.stringify({ intent_id: intentId, reference }));
  } catch {
    // The provider return URL still contains its non-sensitive test reference.
  }
}
