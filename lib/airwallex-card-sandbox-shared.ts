export const CARD_SANDBOX_SCENARIOS = {
  three_ds: { amount: 1, currency: 'USD', label: '3DS success/failure matrix' },
  insufficient_funds: { amount: 80.51, currency: 'USD', label: 'Issuer decline: insufficient funds' },
  suspected_fraud: { amount: 80.59, currency: 'USD', label: 'Issuer decline: suspected fraud' },
} as const;

export type CardSandboxScenario = keyof typeof CARD_SANDBOX_SCENARIOS;

export function resolveCardSandboxScenario(value: unknown): CardSandboxScenario {
  return typeof value === 'string' && value in CARD_SANDBOX_SCENARIOS
    ? value as CardSandboxScenario
    : 'three_ds';
}
