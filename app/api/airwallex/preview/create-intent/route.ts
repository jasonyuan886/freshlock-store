import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import {
  CARD_FAILURE_PREVIEW_REFERENCE_PREFIX,
  PreviewConfigError,
  resolveCardFailurePreviewScenario,
  verifyCardFailurePreviewRequest,
} from '@/lib/airwallex-preview-mode';
import { createCardFailurePreviewIntent, PreviewProviderError } from '@/lib/airwallex-preview-provider';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const scenario = resolveCardFailurePreviewScenario(body?.scenario);
    if (body?.scenario !== undefined && body.scenario !== scenario) {
      return json({ error: 'Unknown Preview scenario.', code: 'invalid_scenario' }, 400);
    }
    const config = verifyCardFailurePreviewRequest({
      requestUrl: request.url,
      originHeader: request.headers.get('origin'),
    });
    const reference = `${CARD_FAILURE_PREVIEW_REFERENCE_PREFIX}${randomUUID()}`;
    const intent = await createCardFailurePreviewIntent({ config, reference, scenario });
    return json({ ...intent, test_only: true });
  } catch (error) {
    if (error instanceof PreviewConfigError) return json({ error: 'Preview Sandbox is not ready.', code: 'sandbox_not_ready' }, 503);
    if (error instanceof PreviewProviderError) {
      console.error(`[CARD-FAILURE-PREVIEW] create provider error: ${error.providerCode || error.httpStatus}`);
      return json({ error: 'Sandbox provider rejected setup.', code: error.providerCode || 'provider_error' }, error.httpStatus === 409 ? 409 : 502);
    }
    console.error('[CARD-FAILURE-PREVIEW] unexpected create error');
    return json({ error: 'Sandbox setup failed.', code: 'intent_setup_failed' }, 500);
  }
}
