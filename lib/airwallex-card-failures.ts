export const CARD_EXPLICIT_FAILURE_LIMIT = 2;
export const CARD_FAILURE_SESSION_KEY = 'freshlock.card.explicit_failures';

export type CardAttemptOutcome =
  | 'succeeded'
  | 'explicit_failure'
  | 'pre_confirmation_failure'
  | 'unknown';

export type CardFailureSessionStore = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

function normalizeCardFailureCount(value: unknown): number {
  const count = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(count) && count > 0
    ? Math.min(count, CARD_EXPLICIT_FAILURE_LIMIT)
    : 0;
}

/**
 * Counts only explicit Card confirmation failures. A successful payment starts
 * a new checkout cycle; pre-confirm and unknown outcomes never add a strike.
 */
export function nextCardFailureCount(currentCount: number, outcome: CardAttemptOutcome): number {
  if (outcome === 'succeeded') return 0;
  const normalizedCount = normalizeCardFailureCount(currentCount);
  if (outcome !== 'explicit_failure') return normalizedCount;
  return Math.min(CARD_EXPLICIT_FAILURE_LIMIT, normalizedCount + 1);
}

/** Read only the bounded numeric strike count; storage denial is non-fatal. */
export function readCardFailureCount(store: CardFailureSessionStore | null): number {
  if (!store) return 0;
  try {
    return normalizeCardFailureCount(store.getItem(CARD_FAILURE_SESSION_KEY));
  } catch {
    return 0;
  }
}

/** Persist only 0–2 in tab-scoped session storage; zero removes the key. */
export function writeCardFailureCount(
  store: CardFailureSessionStore | null,
  count: number,
): number {
  const normalized = normalizeCardFailureCount(count);
  if (!store) return normalized;
  try {
    if (normalized === 0) store.removeItem(CARD_FAILURE_SESSION_KEY);
    else store.setItem(CARD_FAILURE_SESSION_KEY, String(normalized));
  } catch {
    // Privacy mode or denied storage must not block the existing payment UI.
  }
  return normalized;
}

export function isCardDisabledForSession(failureCount: number): boolean {
  return failureCount >= CARD_EXPLICIT_FAILURE_LIMIT;
}
