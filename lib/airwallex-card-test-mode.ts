import type { Env as AirwallexSdkEnv } from '@airwallex/components-sdk';

export const AIRWALLEX_PRODUCTION_API_BASE = 'https://api.airwallex.com';
export const AIRWALLEX_SANDBOX_API_BASE = 'https://api.sandbox.airwallex.com';
export const AIRWALLEX_CARD_TEST_SDK_ENV = 'demo' as const satisfies AirwallexSdkEnv;
export const AIRWALLEX_CARD_CURRENCY = 'USD';
export const AIRWALLEX_PRODUCTION_RETURN_ORIGIN = 'https://www.freshlocksealer.com';
export const AIRWALLEX_CARD_TEST_PAGE_PATH = '/card-3ds-sandbox';

export const CARD_TEST_SERVER_FLAG = 'AIRWALLEX_CARD_TEST_MODE';
export const CARD_TEST_BROWSER_FLAG = 'NEXT_PUBLIC_AIRWALLEX_CARD_TEST_MODE';
export const CARD_TEST_CREDENTIAL_KEYS = [
  'AIRWALLEX_SANDBOX_CLIENT_ID',
  'AIRWALLEX_SANDBOX_API_KEY',
  'AIRWALLEX_SANDBOX_WEBHOOK_SECRET',
] as const;

type Environment = Record<string, string | undefined>;

export class CardTestModeConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CardTestModeConfigError';
  }
}

export type CardSandboxConfig =
  | { requested: false }
  | { requested: true; ready: false; issues: string[] }
  | {
      requested: true;
      ready: true;
      apiBase: typeof AIRWALLEX_SANDBOX_API_BASE;
      sdkEnv: typeof AIRWALLEX_CARD_TEST_SDK_ENV;
      currency: typeof AIRWALLEX_CARD_CURRENCY;
      clientId: string;
      apiKey: string;
      webhookSecret: string;
    };

export type ReadyCardSandboxConfig = Extract<CardSandboxConfig, { ready: true }>;

/** Dedicated isolated Card test configuration; no production fallback. */
export function resolveCardSandboxConfig(env: Environment): CardSandboxConfig {
  const serverRequested = env[CARD_TEST_SERVER_FLAG] === 'true';
  const browserRequested = env[CARD_TEST_BROWSER_FLAG] === 'true';
  if (!serverRequested && !browserRequested) return { requested: false };

  const issues: string[] = [];
  if (!serverRequested || !browserRequested) {
    issues.push(`${CARD_TEST_SERVER_FLAG} and ${CARD_TEST_BROWSER_FLAG} must both be "true"`);
  }
  for (const key of CARD_TEST_CREDENTIAL_KEYS) {
    if (!env[key]?.trim()) issues.push(`Missing ${key}`);
  }
  if (issues.length > 0) return { requested: true, ready: false, issues };

  return {
    requested: true,
    ready: true,
    apiBase: AIRWALLEX_SANDBOX_API_BASE,
    sdkEnv: AIRWALLEX_CARD_TEST_SDK_ENV,
    currency: AIRWALLEX_CARD_CURRENCY,
    clientId: env.AIRWALLEX_SANDBOX_CLIENT_ID!.trim(),
    apiKey: env.AIRWALLEX_SANDBOX_API_KEY!.trim(),
    webhookSecret: env.AIRWALLEX_SANDBOX_WEBHOOK_SECRET!.trim(),
  };
}

/** Selects the standalone Pages Router test page; no production layout is changed. */
export function isExplicitCardSandboxPreview(env: Environment): boolean {
  return env.VERCEL_ENV === 'preview' &&
    env[CARD_TEST_SERVER_FLAG] === 'true' &&
    env[CARD_TEST_BROWSER_FLAG] === 'true';
}

function verifiedPreviewOrigin(env: Environment): string {
  if (env.VERCEL_ENV !== 'preview') {
    throw new CardTestModeConfigError('Card sandbox is restricted to an explicit Vercel preview');
  }
  const deploymentHost = env.VERCEL_URL?.trim().toLowerCase() || '';
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/.test(deploymentHost)) {
    throw new CardTestModeConfigError('VERCEL_URL is not a verified Vercel preview origin');
  }
  return `https://${deploymentHost}`;
}

function requestOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new CardTestModeConfigError('Card sandbox requests must use HTTPS without URL credentials');
  }
  return url.origin;
}

function originHeader(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new CardTestModeConfigError('Invalid request Origin header');
  }
  return url.origin;
}

/** Server-to-server sandbox requests have no browser Origin header. */
export function verifyCardSandboxServerRequest(args: {
  env?: Environment;
  requestUrl: string;
}): { config: ReadyCardSandboxConfig; origin: string } {
  try {
    const env = args.env || process.env;
    const config = resolveCardSandboxConfig(env);
    if (!config.requested) throw new CardTestModeConfigError('Card sandbox is not enabled');
    if (!config.ready) throw new CardTestModeConfigError(`Card sandbox is not ready: ${config.issues.join('; ')}`);
    const expectedOrigin = verifiedPreviewOrigin(env);
    if (requestOrigin(args.requestUrl) !== expectedOrigin) {
      throw new CardTestModeConfigError('Request URL does not match the verified Vercel preview');
    }
    return { config, origin: expectedOrigin };
  } catch (error) {
    if (error instanceof CardTestModeConfigError) throw error;
    throw new CardTestModeConfigError('Invalid isolated Card sandbox request');
  }
}

/** Browser API requests require config, URL, Origin and VERCEL_URL to agree. */
export function verifyCardSandboxRequest(args: {
  env?: Environment;
  requestUrl: string;
  originHeader: string | null;
}): { config: ReadyCardSandboxConfig; origin: string } {
  const request = verifyCardSandboxServerRequest(args);
  try {
    if (!args.originHeader) throw new CardTestModeConfigError('Card sandbox requires a request Origin header');
    if (originHeader(args.originHeader) !== request.origin) {
      throw new CardTestModeConfigError('Origin does not match the verified Vercel preview');
    }
    return request;
  } catch (error) {
    if (error instanceof CardTestModeConfigError) throw error;
    throw new CardTestModeConfigError('Invalid isolated Card sandbox Origin');
  }
}

/** Production behavior remains fixed; test mode returns only to the isolated page. */
export function buildCardSandboxReturnUrl(args: {
  env: Environment;
  orderNumber: string;
  requestUrl: string;
  originHeader: string | null;
}): string {
  const config = resolveCardSandboxConfig(args.env);
  if (!config.requested) {
    return `${AIRWALLEX_PRODUCTION_RETURN_ORIGIN}/checkout/success?payment_method=airwallex&order_number=${encodeURIComponent(args.orderNumber)}`;
  }
  const { origin } = verifyCardSandboxRequest(args);
  return `${origin}${AIRWALLEX_CARD_TEST_PAGE_PATH}?sandbox_reference=${encodeURIComponent(args.orderNumber)}`;
}
