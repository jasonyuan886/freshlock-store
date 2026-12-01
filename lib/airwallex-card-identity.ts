import { createHash } from 'node:crypto';

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/**
 * Airwallex owns card collection and returns a provider fingerprint on the
 * latest PaymentAttempt. Return only a domain-separated SHA-256 key; never use
 * PAN, BIN + last4, expiry, CVC or billing fields as a browser retry identity.
 */
export function cardKeyFromPaymentIntent(payload: unknown): string | null {
  const intent = record(payload);
  if (intent?.status !== 'REQUIRES_PAYMENT_METHOD') return null;
  const attempt = record(intent?.latest_payment_attempt) || record(intent?.latest_attempt);
  if (attempt?.status !== 'FAILED') return null;
  const paymentMethod = record(attempt?.payment_method);
  if (paymentMethod?.type && paymentMethod.type !== 'card') return null;
  const card = record(paymentMethod?.card);
  const fingerprint = card?.fingerprint;
  if (typeof fingerprint !== 'string') return null;
  const normalized = fingerprint.trim();
  if (!normalized || normalized.length > 512) return null;
  return createHash('sha256')
    .update(`freshlock-card-retry-v1:${normalized}`, 'utf8')
    .digest('hex');
}
