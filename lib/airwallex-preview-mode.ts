import {
  AIRWALLEX_SANDBOX_API_BASE,
  CARD_FAILURE_PREVIEW_SCENARIOS,
  type CardFailurePreviewScenario,
} from '@/lib/airwallex-preview-shared';

export {
  AIRWALLEX_PRODUCTION_API_BASE,
  AIRWALLEX_SANDBOX_API_BASE,
  AIRWALLEX_SANDBOX_SDK_ENV,
  AIRWALLEX_SANDBOX_IFRAME_ORIGIN,
  CARD_FAILURE_PREVIEW_PATH,
  CARD_FAILURE_PREVIEW_REFERENCE_PREFIX,
  CARD_FAILURE_PREVIEW_SESSION_KEY,
  CARD_FAILURE_PREVIEW_SCENARIOS,
} from '@/lib/airwallex-preview-shared';
export type { CardFailurePreviewScenario } from '@/lib/airwallex-preview-shared';

type Environment = Record<string, string | undefined>;

export class PreviewConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PreviewConfigError';
  }
}

export type PreviewConfig = {
  apiBase: typeof AIRWALLEX_SANDBOX_API_BASE;
  clientId: string;
  apiKey: string;
  origin: string;
};

export function resolveCardFailurePreviewConfig(env: Environment = process.env): { ready: true; config: PreviewConfig } | { ready: false; issues: string[] } {
  const issues: string[] = [];
  if (env.VERCEL_ENV !== 'preview') issues.push('VERCEL_ENV must be preview');
  if (env.AIRWALLEX_CARD_TEST_MODE !== 'true' || env.NEXT_PUBLIC_AIRWALLEX_CARD_TEST_MODE !== 'true') {
    issues.push('Both explicit AIRWALLEX_CARD_TEST_MODE flags must be true');
  }
  if (!env.AIRWALLEX_SANDBOX_CLIENT_ID?.trim()) issues.push('Missing AIRWALLEX_SANDBOX_CLIENT_ID');
  if (!env.AIRWALLEX_SANDBOX_API_KEY?.trim()) issues.push('Missing AIRWALLEX_SANDBOX_API_KEY');
  const deploymentHost = env.VERCEL_URL?.trim().toLowerCase() || '';
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/.test(deploymentHost)) {
    issues.push('VERCEL_URL must be the platform-provided HTTPS *.vercel.app deployment host');
  }
  if (issues.length > 0) return { ready: false, issues };
  return {
    ready: true,
    config: {
      apiBase: AIRWALLEX_SANDBOX_API_BASE,
      clientId: env.AIRWALLEX_SANDBOX_CLIENT_ID!.trim(),
      apiKey: env.AIRWALLEX_SANDBOX_API_KEY!.trim(),
      origin: `https://${deploymentHost}`,
    },
  };
}

function httpsOrigin(value: string, originHeader = false): string {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new PreviewConfigError('Preview requests require HTTPS without URL credentials');
  }
  if (originHeader && (url.pathname !== '/' || url.search || url.hash)) {
    throw new PreviewConfigError('Invalid Origin header');
  }
  return url.origin;
}

/** Browser API calls must match Vercel's deployment URL and their Origin header. */
export function verifyCardFailurePreviewRequest(args: {
  requestUrl: string;
  originHeader: string | null;
  env?: Environment;
}): PreviewConfig {
  try {
    const resolved = resolveCardFailurePreviewConfig(args.env);
    if (!resolved.ready) throw new PreviewConfigError(resolved.issues.join('; '));
    const { config } = resolved;
    if (httpsOrigin(args.requestUrl) !== config.origin) throw new PreviewConfigError('Request URL is not this Vercel Preview');
    if (!args.originHeader || httpsOrigin(args.originHeader, true) !== config.origin) {
      throw new PreviewConfigError('Origin does not match this Vercel Preview');
    }
    return config;
  } catch (error) {
    if (error instanceof PreviewConfigError) throw error;
    throw new PreviewConfigError('Invalid isolated Preview request');
  }
}

export function resolveCardFailurePreviewScenario(value: unknown): CardFailurePreviewScenario {
  return typeof value === 'string' && value in CARD_FAILURE_PREVIEW_SCENARIOS
    ? value as CardFailurePreviewScenario
    : 'three_ds';
}

export function validPreviewReference(value: unknown): value is string {
  return typeof value === 'string' && /^CARDFAIL-[A-Za-z0-9-]{10,100}$/.test(value);
}

export function validPreviewIntentId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{4,160}$/.test(value);
}
