import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import {
  AIRWALLEX_CARD_TEST_PAGE_PATH,
  CardTestModeConfigError,
  verifyCardSandboxRequest,
} from '@/lib/airwallex-card-test-mode';
import { createCardSandboxIntent, CardSandboxProviderError } from '@/lib/airwallex-card-sandbox';
import { resolveCardSandboxScenario } from '@/lib/airwallex-card-sandbox-shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const scenario = resolveCardSandboxScenario(body?.scenario);
    if (body?.scenario !== undefined && body.scenario !== scenario) {
      return json({ error: 'Unknown sandbox scenario.', code: 'invalid_scenario' }, 400);
    }
    const reference = `CARD3DS-${randomUUID()}`;
    const { origin, config } = verifyCardSandboxRequest({
      requestUrl: request.url,
      originHeader: request.headers.get('origin'),
    });
    const returnUrl = new URL(`${AIRWALLEX_CARD_TEST_PAGE_PATH}?sandbox_reference=${encodeURIComponent(reference)}`, origin).toString();
    const intent = await createCardSandboxIntent({ config, reference, scenario, returnUrl });
    return json({ ...intent, test_only: true });
  } catch (error) {
    if (error instanceof CardTestModeConfigError) {
      return json({ error: 'The isolated Preview sandbox is not ready.', code: 'sandbox_not_ready' }, 503);
    }
    if (error instanceof CardSandboxProviderError) {
      console.error(`[CARD3DS] intent provider error: ${error.providerCode || error.httpStatus}`);
      return json({ error: 'Airwallex sandbox rejected PaymentIntent setup.', code: error.providerCode || 'provider_error' }, 502);
    }
    console.error('[CARD3DS] unexpected intent error');
    return json({ error: 'Sandbox PaymentIntent setup failed.', code: 'intent_setup_failed' }, 500);
  }
}
