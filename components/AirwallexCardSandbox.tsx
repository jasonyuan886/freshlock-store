'use client';

import { useEffect, useRef, useState } from 'react';
import type { Payment } from '@airwallex/components-sdk';
import {
  buildCardPaymentMethod,
  fetchAirwallexJsonWithTimeout,
  withPaymentDeadline,
  type AirwallexCustomer,
} from '@/lib/airwallex-checkout';
import {
  classifySandboxBrowserFailure,
  classifySandboxIntent,
  sandboxErrorCode,
  type CardSandboxPhase,
  type CardSandboxStatusResponse,
} from '@/lib/airwallex-card-sandbox-result';
import { CARD_SANDBOX_SCENARIOS, type CardSandboxScenario } from '@/lib/airwallex-card-sandbox-shared';
import { CARD_SANDBOX_TEST_CARDS } from '@/lib/airwallex-card-sandbox-matrix';

const CARD_CONTAINER_ID = 'airwallex-card-sandbox-element';
const AUTH_FORM_CONTAINER_ID = 'three-ds-auth-container';
const SDK_TIMEOUT_MS = 20_000;
const REQUEST_TIMEOUT_MS = 30_000;
const CONFIRM_TIMEOUT_MS = 300_000;

type Phase = 'idle' | 'preparing' | 'confirming' | 'checking' | CardSandboxPhase;

type CreatedIntent = {
  intent_id: string;
  client_secret: string;
  reference: string;
};

const TEST_CUSTOMER: AirwallexCustomer = {
  email: 'sandbox.buyer@example.com',
  firstName: 'Sandbox',
  lastName: 'Buyer',
  phone: '+14155552671',
  address: '1 Market Street',
  city: 'San Francisco',
  state: 'CA',
  postcode: '94105',
  country: 'US',
};

const buttonStyle = {
  border: 0,
  borderRadius: 8,
  padding: '12px 18px',
  fontWeight: 700,
  cursor: 'pointer',
} as const;

export default function AirwallexCardSandbox({ ready }: { ready: boolean }) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [message, setMessage] = useState('');
  const [scenario, setScenario] = useState<CardSandboxScenario>('three_ds');
  const [cardReady, setCardReady] = useState(false);
  const [cardComplete, setCardComplete] = useState(false);
  const [setupAttempt, setSetupAttempt] = useState(0);
  const [evidence, setEvidence] = useState<CardSandboxStatusResponse | null>(null);
  const cardRef = useRef<Payment.CardElementType | null>(null);
  const intentRef = useRef<CreatedIntent | null>(null);
  const mountedRef = useRef(false);
  const busyRef = useRef(false);
  const attemptRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      attemptRef.current += 1;
      busyRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    setCardReady(false);
    setCardComplete(false);

    async function setup() {
      try {
        const sdk = await withPaymentDeadline(import('@airwallex/components-sdk'), SDK_TIMEOUT_MS, 'Airwallex sandbox SDK import');
        if (cancelled) return;
        const { payments } = await withPaymentDeadline(
          sdk.init({ env: 'demo', enabledElements: ['payments'] }),
          SDK_TIMEOUT_MS,
          'Airwallex sandbox SDK initialization',
        );
        if (cancelled) return;
        if (!payments) throw new Error('Airwallex Payments unavailable');
        const card = payments.createElement('card', {
          autoCapture: true,
          authFormContainer: AUTH_FORM_CONTAINER_ID,
        });
        if (!card) throw new Error('Airwallex Card Element unavailable');
        cardRef.current = card;
        card.mount(CARD_CONTAINER_ID);
        card.on('ready', () => {
          if (!cancelled) setCardReady(true);
        });
        card.on('change', (event) => {
          if (cancelled) return;
          const detail = event.detail as unknown as { complete?: boolean; completed?: boolean };
          setCardComplete(detail.complete === true || detail.completed === true);
        });
      } catch {
        if (!cancelled) setMessage('The sandbox Card Element could not be loaded. Check Preview configuration and reload the test form.');
      }
    }

    void setup();
    return () => {
      cancelled = true;
      const card = cardRef.current;
      cardRef.current = null;
      if (card) {
        try { card.destroy(); } catch {}
      }
    };
  }, [ready, setupAttempt]);

  function isActive(attempt: number): boolean {
    return mountedRef.current && attemptRef.current === attempt;
  }

  function applyServerStatus(status: CardSandboxStatusResponse, attempt: number): CardSandboxPhase {
    if (!isActive(attempt)) return 'unverified';
    setEvidence(status);
    const classification = classifySandboxIntent(status);
    setPhase(classification.phase);
    setMessage(classification.message);
    return classification.phase;
  }

  async function querySameIntent(attempt: number): Promise<CardSandboxStatusResponse> {
    const intent = intentRef.current;
    if (!intent) throw new Error('No sandbox PaymentIntent exists for this attempt.');
    const { response, data } = await fetchAirwallexJsonWithTimeout('/api/airwallex/card-sandbox/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ intent_id: intent.intent_id, reference: intent.reference }),
    }, REQUEST_TIMEOUT_MS);
    if (!response.ok || !data?.intent_id || !data?.status) {
      const error = new Error('The server could not retrieve the sandbox PaymentIntent.');
      Object.assign(error, { code: data?.code || 'status_unavailable' });
      throw error;
    }
    return data as CardSandboxStatusResponse;
  }

  async function checkStatus() {
    if (busyRef.current || !intentRef.current) return;
    busyRef.current = true;
    const attempt = attemptRef.current;
    setPhase('checking');
    setMessage('Checking the same PaymentIntent on the server; no new payment is being created.');
    try {
      const status = await querySameIntent(attempt);
      applyServerStatus(status, attempt);
    } catch {
      if (isActive(attempt)) {
        setPhase('unverified');
        setMessage('Server verification is unavailable. Do not start another payment; retry only the status check for this same intent.');
      }
    } finally {
      if (isActive(attempt)) busyRef.current = false;
    }
  }

  async function startPayment() {
    if (!ready || busyRef.current || phase !== 'idle' || !cardRef.current) return;
    if (!cardReady && !cardComplete) {
      setMessage('Wait for the Card Element to finish loading.');
      return;
    }
    if (!cardComplete) {
      setMessage('Complete the hosted card fields before starting the sandbox payment.');
      return;
    }
    busyRef.current = true;
    const attempt = ++attemptRef.current;
    setPhase('preparing');
    setMessage('Creating one isolated sandbox PaymentIntent. The server fixes the amount and currency.');
    let browserFailure: unknown = null;
    try {
      const { response, data } = await fetchAirwallexJsonWithTimeout('/api/airwallex/card-sandbox/intent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scenario }),
      }, REQUEST_TIMEOUT_MS);
      if (!response.ok || !data?.intent_id || !data?.client_secret || !data?.reference) {
        const error = new Error('Sandbox PaymentIntent setup failed. No browser confirmation was submitted.');
        Object.assign(error, { code: data?.code || 'intent_setup_failed' });
        throw error;
      }
      const created: CreatedIntent = {
        intent_id: data.intent_id,
        client_secret: data.client_secret,
        reference: data.reference,
      };
      intentRef.current = created;
      setEvidence({
        intent_id: created.intent_id,
        reference: created.reference,
        status: String(data.status || 'CREATED'),
        amount: typeof data.amount === 'number' ? data.amount : null,
        currency: String(data.currency || 'USD'),
        attempt_id: null,
        attempt_status: null,
        failure_code: null,
      });
      if (!isActive(attempt)) return;
      setPhase('confirming');
      setMessage('Confirming once through Card Element. Complete any bank challenge in the embedded 3DS container.');

      const result = await withPaymentDeadline(
        cardRef.current.confirm({
          intent_id: created.intent_id,
          client_secret: created.client_secret,
          payment_method: buildCardPaymentMethod(TEST_CUSTOMER),
        }),
        CONFIRM_TIMEOUT_MS,
        'Airwallex sandbox card confirmation',
      );
      if (!isActive(attempt)) return;
      setPhase('checking');
      setMessage('The browser confirmation returned. Only the server PaymentIntent result can establish success.');
      try {
        const status = await querySameIntent(attempt);
        applyServerStatus(status, attempt);
      } catch {
        if (!isActive(attempt)) return;
        const resultCode = sandboxErrorCode(result);
        const classification = classifySandboxBrowserFailure(
          resultCode ? { code: resultCode } : { code: 'status_unavailable' },
        );
        setPhase('unverified');
        setMessage(`The browser returned ${String((result as any)?.status || 'an outcome')}, but server verification failed. Do not retry; check the same intent again. ${classification.code || ''}`);
      }
    } catch (error) {
      browserFailure = error;
      if (!isActive(attempt)) return;
      if (!intentRef.current) {
        setPhase('failed');
        setMessage('Setup failed before card confirmation. No payment was submitted; an explicit new attempt is safe.');
        return;
      }
      setPhase('checking');
      setMessage('The browser confirmation threw or timed out. Checking the same PaymentIntent before allowing any new attempt.');
      try {
        const status = await querySameIntent(attempt);
        applyServerStatus(status, attempt);
      } catch {
        if (!isActive(attempt)) return;
        const classification = classifySandboxBrowserFailure(browserFailure);
        setPhase(classification.phase);
        setMessage(classification.message);
      }
    } finally {
      if (isActive(attempt)) busyRef.current = false;
    }
  }

  function resetTest() {
    if (busyRef.current || !['failed', 'succeeded'].includes(phase)) return;
    attemptRef.current += 1;
    intentRef.current = null;
    setEvidence(null);
    setMessage('A fresh test was explicitly requested. No payment was created automatically.');
    setPhase('idle');
    setSetupAttempt((value) => value + 1);
  }

  const locked = ['preparing', 'confirming', 'checking', 'pending', 'unverified'].includes(phase);
  const scenarioAmount = CARD_SANDBOX_SCENARIOS[scenario].amount.toFixed(2);

  return (
    <section style={{ maxWidth: 880, margin: '0 auto', fontFamily: 'Arial, sans-serif', color: '#17221c' }}>
      <h1 style={{ fontSize: 30, marginBottom: 8 }}>Airwallex Card 3DS — isolated sandbox</h1>
      <p style={{ padding: 12, background: '#fff4d6', border: '1px solid #e6c86b', borderRadius: 8 }}>
        Internal test only. Server API: <strong>api.sandbox.airwallex.com</strong>; browser SDK: <strong>demo</strong>.
        No production order, SMTP, GA4, Google Pay, PayPal, or production webhook code is connected.
      </p>
      {!ready ? (
        <p role="alert" style={{ color: '#9b241c' }}>Sandbox configuration is incomplete. Set both Preview flags and all three dedicated sandbox credentials; production credentials are never used as fallback.</p>
      ) : (
        <>
          <label htmlFor="sandbox-scenario" style={{ display: 'block', fontWeight: 700, marginTop: 18 }}>Server-fixed test amount</label>
          <select id="sandbox-scenario" value={scenario} disabled={phase !== 'idle'} onChange={(event) => setScenario(event.target.value as CardSandboxScenario)} style={{ width: '100%', padding: 12, marginTop: 6 }}>
            {Object.entries(CARD_SANDBOX_SCENARIOS).map(([key, value]) => (
              <option key={key} value={key}>{value.label} — USD {value.amount.toFixed(2)}</option>
            ))}
          </select>
          <p>Current scenario: <strong>USD {scenarioAmount}</strong>. The browser cannot submit an arbitrary amount or currency.</p>

          <div id={CARD_CONTAINER_ID} style={{ minHeight: 54, border: '1px solid #a9b4ad', borderRadius: 8, padding: 14, marginTop: 16, background: 'white' }} />
          <div id={AUTH_FORM_CONTAINER_ID} aria-live="polite" style={{ width: '100%', minHeight: phase === 'pending' ? 120 : 0, overflow: 'auto', marginTop: 12 }} />

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 16 }}>
            <button type="button" onClick={() => void startPayment()} disabled={!cardComplete || locked || phase !== 'idle'} style={{ ...buttonStyle, color: 'white', background: '#176b45', opacity: locked || !cardComplete ? 0.55 : 1 }}>
              {phase === 'preparing' ? 'Creating intent…' : phase === 'confirming' ? 'Confirming with bank…' : 'Start sandbox payment'}
            </button>
            {intentRef.current && ['pending', 'unverified'].includes(phase) && (
              <button type="button" onClick={() => void checkStatus()} style={{ ...buttonStyle, color: 'white', background: '#8a5a00' }}>Check same PaymentIntent</button>
            )}
            {['failed', 'succeeded'].includes(phase) && (
              <button type="button" onClick={resetTest} style={{ ...buttonStyle, color: 'white', background: '#555' }}>Explicitly start a new test</button>
            )}
          </div>

          {message && <p role={phase === 'failed' || phase === 'unverified' ? 'alert' : 'status'} style={{ marginTop: 16, padding: 12, borderRadius: 8, background: phase === 'succeeded' ? '#dff5e8' : phase === 'failed' ? '#fde5e2' : '#fff4d6' }}>{message}</p>}
          {evidence && (
            <dl data-testid="sandbox-evidence" style={{ marginTop: 18, padding: 16, background: '#f2f5f3', borderRadius: 8, fontFamily: 'monospace', wordBreak: 'break-all' }}>
              <dt>PaymentIntent</dt><dd>{evidence.intent_id}</dd>
              <dt>Reference</dt><dd>{evidence.reference}</dd>
              <dt>Server status</dt><dd>{evidence.status}</dd>
              <dt>Attempt</dt><dd>{evidence.attempt_id || 'Not supplied'}</dd>
              <dt>Attempt status</dt><dd>{evidence.attempt_status || 'Not supplied'}</dd>
              <dt>Failure code</dt><dd>{evidence.failure_code || 'None'}</dd>
              <dt>Amount</dt><dd>{evidence.amount === null ? 'Unknown' : `${evidence.currency} ${evidence.amount.toFixed(2)}`}</dd>
            </dl>
          )}

          <h2 style={{ marginTop: 28, fontSize: 20 }}>Official Airwallex 3DS test matrix</h2>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
              <thead><tr><th align="left">Scenario</th><th align="left">Card</th><th align="left">OTP</th></tr></thead>
              <tbody>{CARD_SANDBOX_TEST_CARDS.map((card) => <tr key={card.pan}><td style={{ padding: 8, borderTop: '1px solid #ddd' }}>{card.scenario}</td><td style={{ padding: 8, borderTop: '1px solid #ddd', fontFamily: 'monospace' }}>{card.pan}</td><td style={{ padding: 8, borderTop: '1px solid #ddd' }}>{card.otp}</td></tr>)}</tbody>
            </table>
          </div>
          <p style={{ fontSize: 13, color: '#526058' }}>Use any valid future expiry and any CVC. For insufficient funds use Mastercard 5307837360544518 with USD 80.51. For suspected fraud use Visa 4012000300001003 with USD 80.59. These are Airwallex sandbox-only test cards.</p>
        </>
      )}
    </section>
  );
}
