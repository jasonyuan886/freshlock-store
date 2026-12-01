import { NextResponse } from 'next/server';
import {
  PreviewConfigError,
  validPreviewIntentId,
  validPreviewReference,
  verifyCardFailurePreviewRequest,
} from '@/lib/airwallex-preview-mode';
import {
  assertMatchingPreviewIntent,
  PreviewProviderError,
  retrieveCardFailurePreviewIntent,
  safePreviewStatus,
} from '@/lib/airwallex-preview-provider';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const intentId = body?.intent_id;
    const reference = body?.reference;
    if (!validPreviewIntentId(intentId) || !validPreviewReference(reference)) {
      return json({ error: 'Invalid Preview status query.', code: 'invalid_status_query' }, 400);
    }
    const config = verifyCardFailurePreviewRequest({
      requestUrl: request.url,
      originHeader: request.headers.get('origin'),
    });
    const intent = await retrieveCardFailurePreviewIntent({ config, intentId });
    assertMatchingPreviewIntent(intent, intentId, reference);
    return json(safePreviewStatus(intent));
  } catch (error) {
    if (error instanceof PreviewConfigError) return json({ error: 'Preview Sandbox is not ready.', code: 'sandbox_not_ready' }, 503);
    if (error instanceof PreviewProviderError) {
      console.error(`[CARD-FAILURE-PREVIEW] status provider error: ${error.providerCode || error.httpStatus}`);
      return json({ error: 'Sandbox status is unavailable.', code: error.providerCode || 'status_unavailable' }, error.httpStatus === 409 ? 409 : 502);
    }
    console.error('[CARD-FAILURE-PREVIEW] unexpected status error');
    return json({ error: 'Sandbox status is unavailable.', code: 'status_unavailable' }, 500);
  }
}
