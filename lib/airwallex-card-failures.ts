export const CARD_FAILURE_SESSION_KEY = 'freshlock.card.failures.v2';
export const CARD_EXPLICIT_FAILURE_LIMIT = 2;
export const CARD_FAILURE_LIMIT = CARD_EXPLICIT_FAILURE_LIMIT;
export const CARD_FAILURE_WINDOW_MS = 24 * 60 * 60 * 1000;
export const CARD_FAILURE_MAX_AGE_MS = CARD_FAILURE_WINDOW_MS;
const CARD_FAILURE_STATE_VERSION = 3;
const CARD_KEY_PATTERN = /^[a-f0-9]{64}$/;

export type CardFailureRecord = {
  key: string;
  at: number;
  cardKey: string;
};

export type CardLockRecord = {
  cardKey: string;
  lockedUntil: number;
};

export type CardFailureState = {
  version: typeof CARD_FAILURE_STATE_VERSION;
  failures: CardFailureRecord[];
  locks: CardLockRecord[];
};

export type CardAttemptOutcome = 'explicit_failure' | 'succeeded' | 'cancelled' | 'unknown' | 'pre_confirmation_failure';

export type CardFailureInput = {
  outcome: CardAttemptOutcome;
  cardKey?: string | null;
};

export type IdentifiedCardFailure = {
  state: CardFailureState;
  cardKey: string | null;
  identified: boolean;
  alreadyLocked: boolean;
};

export function emptyCardFailureState(): CardFailureState {
  return { version: CARD_FAILURE_STATE_VERSION, failures: [], locks: [] };
}

function normalizeTime(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
}

function normalizeCardKey(value: unknown): string | null {
  return typeof value === 'string' && CARD_KEY_PATTERN.test(value) ? value : null;
}

function activeLocks(value: unknown, now: number): CardLockRecord[] {
  const candidates: unknown[] = Array.isArray(value)
    ? value
    : [];
  const byCard = new Map<string, number>();
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    const record = candidate as { cardKey?: unknown; lockedUntil?: unknown };
    const cardKey = normalizeCardKey(record.cardKey);
    const lockedUntil = normalizeTime(record.lockedUntil);
    if (!cardKey || !lockedUntil || lockedUntil <= now) continue;
    byCard.set(cardKey, Math.max(byCard.get(cardKey) || 0, lockedUntil));
  }
  return [...byCard.entries()].map(([cardKey, lockedUntil]) => ({ cardKey, lockedUntil }));
}

export function sanitizeCardFailureState(value: unknown, now = Date.now()): CardFailureState {
  if (!value || typeof value !== 'object') return emptyCardFailureState();
  const candidate = value as {
    version?: unknown;
    failures?: unknown;
    locks?: unknown;
    lockedUntil?: unknown;
    lockedCardKey?: unknown;
  };
  if (candidate.version !== 2 && candidate.version !== CARD_FAILURE_STATE_VERSION) return emptyCardFailureState();

  // Version 2 stored one lock. Migrate that lock without extending its expiry.
  const legacyKey = normalizeCardKey(candidate.lockedCardKey);
  const legacyUntil = normalizeTime(candidate.lockedUntil);
  const lockCandidates = Array.isArray(candidate.locks) ? [...candidate.locks] : [];
  if (legacyKey && legacyUntil) lockCandidates.push({ cardKey: legacyKey, lockedUntil: legacyUntil });
  const locks = activeLocks(lockCandidates, now);
  const lockedKeys = new Set(locks.map((lock) => lock.cardKey));

  if (locks.length > 0 && candidate.version === 2) {
    return { version: CARD_FAILURE_STATE_VERSION, failures: [], locks };
  }

  const rawFailures = Array.isArray(candidate.failures) ? candidate.failures.slice(-40) : [];
  const failures: CardFailureRecord[] = [];
  const seen = new Set<string>();
  const legacy = candidate.version === 2;
  for (const [index, item] of rawFailures.entries()) {
    if (!item || typeof item !== 'object') continue;
    const record = item as { key?: unknown; at?: unknown; failedAt?: unknown; cardKey?: unknown };
    const at = normalizeTime(legacy ? record.failedAt : record.at);
    const cardKey = normalizeCardKey(record.cardKey);
    if (!at || !cardKey) continue;
    // v2 used {cardKey, failedAt}; derive a bounded opaque record ID without
    // changing the card hash or timestamp during the one-time migration.
    const key = legacy
      ? `legacy${index.toString(36)}_${cardKey.slice(0, 16)}${at.toString(36)}`
      : record.key;
    if (
      lockedKeys.has(cardKey) ||
      at > now ||
      now - at >= CARD_FAILURE_MAX_AGE_MS ||
      typeof key !== 'string' ||
      !/^[a-zA-Z0-9_-]{8,100}$/.test(key) ||
      seen.has(key)
    ) continue;
    seen.add(key);
    failures.push({ key, at, cardKey });
  }
  return { version: CARD_FAILURE_STATE_VERSION, failures, locks };
}

export function isCardLockedForSession(state: CardFailureState, cardKey: string, now = Date.now()): boolean {
  const normalizedKey = normalizeCardKey(cardKey);
  if (!normalizedKey) return false;
  return sanitizeCardFailureState(state, now).locks.some((lock) => lock.cardKey === normalizedKey);
}

export function nextCardLockExpiry(state: CardFailureState, now = Date.now()): number {
  const locks = sanitizeCardFailureState(state, now).locks;
  return locks.length > 0 ? Math.min(...locks.map((lock) => lock.lockedUntil)) : 0;
}

export function nextCardFailureState(
  state: CardFailureState,
  input: CardFailureInput,
  now = Date.now(),
): CardFailureState {
  const current = sanitizeCardFailureState(state, now);
  const cardKey = normalizeCardKey(input.cardKey);

  // A success without an issuer/provider identity cannot safely clear any
  // card's records. Even with an identity it clears only that card's strikes;
  // an existing lock always remains until its original expiry.
  if (input.outcome === 'succeeded' || input.outcome === 'cancelled') {
    if (!cardKey) return current;
    return {
      ...current,
      failures: current.failures.filter((failure) => failure.cardKey !== cardKey),
    };
  }
  if (input.outcome !== 'explicit_failure' || !cardKey) return current;
  if (isCardLockedForSession(current, cardKey, now)) return current;

  const failure: CardFailureRecord = { key: createFailureKey(), at: now, cardKey };
  const failures = [...current.failures, failure];
  const count = failures.filter((item) => item.cardKey === cardKey).length;
  if (count >= CARD_FAILURE_LIMIT) {
    return {
      version: CARD_FAILURE_STATE_VERSION,
      failures: failures.filter((item) => item.cardKey !== cardKey),
      locks: [
        ...current.locks.filter((lock) => lock.cardKey !== cardKey),
        { cardKey, lockedUntil: now + CARD_FAILURE_WINDOW_MS },
      ],
    };
  }
  return { ...current, failures };
}

/**
 * Performs the bounded identity lookup before recording an explicit failure.
 * Network failure, malformed identity and missing identity are all no-strike
 * outcomes; no browser-side identity is invented to unlock or clear a card.
 */
export async function recordExplicitCardFailureWithIdentity(args: {
  state: CardFailureState;
  lookupCardKey: () => Promise<unknown>;
  now?: number;
}): Promise<IdentifiedCardFailure> {
  const now = args.now ?? Date.now();
  const state = sanitizeCardFailureState(args.state, now);
  let rawCardKey: unknown;
  try {
    rawCardKey = await args.lookupCardKey();
  } catch {
    return { state, cardKey: null, identified: false, alreadyLocked: false };
  }
  const cardKey = normalizeCardKey(rawCardKey);
  if (!cardKey) return { state, cardKey: null, identified: false, alreadyLocked: false };
  const alreadyLocked = isCardLockedForSession(state, cardKey, now);
  return {
    state: nextCardFailureState(state, { outcome: 'explicit_failure', cardKey }, now),
    cardKey,
    identified: true,
    alreadyLocked,
  };
}

export function isCardDisabledForSession(state: CardFailureState, now = Date.now()): boolean {
  return sanitizeCardFailureState(state, now).locks.length > 0;
}

function createFailureKey(): string {
  const cryptoObject = globalThis.crypto;
  if (cryptoObject?.randomUUID) return cryptoObject.randomUUID().replace(/-/g, '');
  return `card_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

export type CardFailureSessionStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function readCardFailureState(store: CardFailureSessionStore | null | undefined, now = Date.now()): CardFailureState {
  if (!store) return emptyCardFailureState();
  try {
    const raw = store.getItem(CARD_FAILURE_SESSION_KEY);
    return raw ? sanitizeCardFailureState(JSON.parse(raw), now) : emptyCardFailureState();
  } catch {
    return emptyCardFailureState();
  }
}

export function writeCardFailureState(store: CardFailureSessionStore | null | undefined, state: CardFailureState, now = Date.now()): void {
  if (!store) return;
  const sanitized = sanitizeCardFailureState(state, now);
  try {
    if (sanitized.failures.length === 0 && sanitized.locks.length === 0) {
      store.removeItem(CARD_FAILURE_SESSION_KEY);
    } else {
      store.setItem(CARD_FAILURE_SESSION_KEY, JSON.stringify(sanitized));
    }
  } catch {
    // Storage denial/private mode never blocks the hosted Card Element.
  }
}
