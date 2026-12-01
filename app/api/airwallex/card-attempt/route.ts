import { NextResponse } from 'next/server';
import { airwallexConfigured, getAirwallexToken } from '@/lib/airwallex';
import { cardKeyFromPaymentIntent } from '@/lib/airwallex-card-identity';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * Resolve only an opaque same-card retry key after the SDK returns a definitive
 * failure. The provider response stays server-side; no card fields are logged
 * or returned. This endpoint never creates, confirms or captures a payment.
 */
export async function POST(request: Request) {
  try {
    if (!airwallexConfigured()) return json({ error: 'card_payment_not_configured' }, 503);
    const body = await request.json().catch(() => ({}));
    const intentId = typeof body?.intent_id === 'string' ? body.intent_id.trim() : '';
    if (!/^[A-Za-z0-9_-]{4,160}$/.test(intentId)) {
      return json({ error: 'intent_id required' }, 400);
    }

    const token = await getAirwallexToken();
    const response = await fetch(
      `https://api.airwallex.com/api/v1/pa/payment_intents/${encodeURIComponent(intentId)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok) return json({ error: 'card_attempt_unavailable' }, 502);
    const payload = await response.json().catch(() => ({}));
    const cardKey = cardKeyFromPaymentIntent(payload);
    if (!cardKey) return json({ error: 'card_identity_unavailable' }, 422);
    return json({ cardKey });
  } catch {
    return json({ error: 'card_attempt_unavailable' }, 502);
  }
}
