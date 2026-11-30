import { NextResponse } from 'next/server';
import { CardTestModeConfigError, verifyCardSandboxServerRequest } from '@/lib/airwallex-card-test-mode';
import { verifyCardSandboxWebhookSignature } from '@/lib/airwallex-card-sandbox-webhook';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
  try {
    const { config } = verifyCardSandboxServerRequest({ requestUrl: request.url });
    const rawBody = await request.text();
    const timestamp = request.headers.get('x-timestamp') || '';
    const signature = request.headers.get('x-signature') || '';
    if (!verifyCardSandboxWebhookSignature({ rawBody, timestamp, signature, secret: config.webhookSecret })) {
      return json({ error: 'Invalid sandbox webhook signature.', code: 'invalid_signature' }, 400);
    }
    const event = JSON.parse(rawBody);
    const eventName = typeof event?.name === 'string' ? event.name.slice(0, 100) : 'unknown';
    const intentId = typeof event?.data?.object?.id === 'string' ? event.data.object.id.slice(0, 160) : 'unknown';
    const status = typeof event?.data?.object?.status === 'string' ? event.data.object.status.slice(0, 80) : 'unknown';
    // This route has no production side effects. Replayed deliveries are
    // harmless because it only acknowledges a signed sandbox event; the status
    // API remains the payment verification path.
    console.log(`[CARD3DS] webhook name=${eventName} intent=${intentId} status=${status}`);
    return json({ received: true, test_only: true });
  } catch (error) {
    if (error instanceof SyntaxError) return json({ error: 'Invalid JSON.', code: 'invalid_json' }, 400);
    if (error instanceof CardTestModeConfigError) {
      return json({ error: 'The isolated Preview sandbox is not ready.', code: 'sandbox_not_ready' }, 503);
    }
    console.error('[CARD3DS] unexpected webhook error');
    return json({ error: 'Sandbox webhook could not be processed.', code: 'webhook_error' }, 500);
  }
}
