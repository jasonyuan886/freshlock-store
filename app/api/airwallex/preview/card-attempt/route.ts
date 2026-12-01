import { NextResponse } from 'next/server';
import { cardKeyFromPaymentIntent } from '@/lib/airwallex-card-identity';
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
      return json({ error: 'Invalid Preview identity query.', code: 'invalid_card_attempt_query' }, 400);
    }
    const config = verifyCardFailurePreviewRequest({
      requestUrl: request.url,
      originHeader: request.headers.get('origin'),
    });
    const intent = await retrieveCardFailurePreviewIntent({ config, intentId });
    assertMatchingPreviewIntent(intent, intentId, reference);
    const cardKey = cardKeyFromPaymentIntent(intent);
    if (!cardKey) return json({ error: 'No verified failed Card Attempt identity.', code: 'card_identity_unavailable' }, 422);
    return json({ cardKey });
  } catch (error) {
    if (error instanceof PreviewConfigError) return json({ error: 'Preview Sandbox is not ready.', code: 'sandbox_not_ready' }, 503);
    if (error instanceof PreviewProviderError) {
      console.error(`[CARD-FAILURE-PREVIEW] identity provider error: ${error.providerCode || error.httpStatus}`);
      return json({ error: 'Card identity is temporarily unavailable.', code: error.providerCode || 'identity_unavailable' }, error.httpStatus === 409 ? 409 : 502);
    }
    console.error('[CARD-FAILURE-PREVIEW] unexpected identity error');
    return json({ error: 'Card identity is temporarily unavailable.', code: 'identity_unavailable' }, 500);
  }
}
