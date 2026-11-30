import { NextResponse } from 'next/server';
import { CardTestModeConfigError, verifyCardSandboxRequest } from '@/lib/airwallex-card-test-mode';
import { CardSandboxProviderError, retrieveCardSandboxIntent } from '@/lib/airwallex-card-sandbox';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const intentId = typeof body?.intent_id === 'string' ? body.intent_id.trim() : '';
    const reference = typeof body?.reference === 'string' ? body.reference.trim() : '';
    if (!/^[A-Za-z0-9_-]{4,160}$/.test(intentId) || !/^CARD3DS-[A-Za-z0-9-]{10,100}$/.test(reference)) {
      return json({ error: 'Invalid sandbox intent or reference.', code: 'invalid_status_query' }, 400);
    }
    const { config } = verifyCardSandboxRequest({
      requestUrl: request.url,
      originHeader: request.headers.get('origin'),
    });
    const intent = await retrieveCardSandboxIntent({ config, intentId });
    if (intent.intent_id !== intentId || intent.reference !== reference || !intent.reference.startsWith('CARD3DS-') || intent.currency !== 'USD') {
      return json({ error: 'The retrieved intent does not match this isolated test.', code: 'intent_reference_mismatch' }, 409);
    }
    return json({ ...intent, test_only: true });
  } catch (error) {
    if (error instanceof CardTestModeConfigError) {
      return json({ error: 'The isolated Preview sandbox is not ready.', code: 'sandbox_not_ready' }, 503);
    }
    if (error instanceof CardSandboxProviderError) {
      console.error(`[CARD3DS] status provider error: ${error.providerCode || error.httpStatus}`);
      return json({ error: 'Airwallex sandbox status is temporarily unavailable.', code: error.providerCode || 'status_unavailable' }, 502);
    }
    console.error('[CARD3DS] unexpected status error');
    return json({ error: 'Sandbox status is temporarily unavailable.', code: 'status_unavailable' }, 500);
  }
}
