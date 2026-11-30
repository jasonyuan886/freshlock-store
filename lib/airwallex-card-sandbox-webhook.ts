import crypto from 'node:crypto';

function equalHex(a: string, b: string): boolean {
  if (!/^[a-f0-9]+$/i.test(a) || !/^[a-f0-9]+$/i.test(b) || a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

export function verifyCardSandboxWebhookSignature(args: {
  rawBody: string;
  timestamp: string;
  signature: string;
  secret: string;
  now?: number;
}): boolean {
  const timestampMs = Number(args.timestamp);
  if (!Number.isFinite(timestampMs) || Math.abs((args.now ?? Date.now()) - timestampMs) > 5 * 60 * 1000) return false;
  if (!args.secret || !args.signature) return false;
  for (const payload of [`${args.timestamp}.${args.rawBody}`, `${args.timestamp}${args.rawBody}`]) {
    const expected = crypto.createHmac('sha256', args.secret).update(payload, 'utf8').digest('hex');
    if (equalHex(expected, args.signature)) return true;
  }
  return false;
}
