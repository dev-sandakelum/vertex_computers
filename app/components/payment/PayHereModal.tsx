'use client';

/**
 * PayHereModal — the in-app payment popup, a 1:1 replica of the PayHere
 * checkout window (sandbox.payhere.lk/pay/…) as rendered by payhere.js.
 *
 * Replicated from the real widget:
 *   • full-screen rgba(0,0,0,.6) backdrop (payhere.js) with the
 *     pale-yellow "Sandbox Notice" strip pinned to the top of the viewport
 *     while the popup is open
 *   • 500px window, blue header (PayHere badge · merchant · items · amount),
 *     Lato typeface, grey footer line
 *   • "Pay with" → Bank Card brand tiles → card form → Pay
 *
 * Flow:
 *   1. method      → choose Bank Card
 *   2. card        → name / number / CVV / expiry → Pay
 *   3. processing  → spinner
 *   4. success     → order marked PAID via /api/payhere/complete, then onCompleted(orderId)
 *      declined    → "Payment Declined" with Try Again / Back to Site
 *
 * No card data leaves the browser except the cardholder name, the brand
 * and the last 4 digits (the same masked snapshot PayHere's IPN provides).
 */

import { useEffect, useMemo, useState } from 'react';

export interface PayHereOrder {
  orderId: string;
  merchantName: string;
  items: string;
  amount: string;   // "12.08"
  currency: string; // "USD"
  firstName?: string;
  lastName?: string;
}

interface Props {
  order: PayHereOrder;
  onCompleted: (orderId: string) => void;
  onDismissed: () => void;
  onError?: (message: string) => void;
}

type Step = 'method' | 'card' | 'processing' | 'success' | 'declined';
type Brand = 'VISA' | 'MASTER' | 'AMEX' | 'DISCOVER' | 'DINERS';

/* ── Card helpers ── */

function digitsOnly(s: string) { return s.replace(/\D/g, ''); }

function luhnValid(num: string): boolean {
  const d = digitsOnly(num);
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0, dbl = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = Number(d[i]);
    if (dbl) { n *= 2; if (n > 9) n -= 9; }
    sum += n; dbl = !dbl;
  }
  return sum % 10 === 0;
}

function detectBrand(num: string): Brand | null {
  const d = digitsOnly(num);
  if (/^4/.test(d)) return 'VISA';
  if (/^(5[1-5]|2[2-7])/.test(d)) return 'MASTER';
  if (/^3[47]/.test(d)) return 'AMEX';
  if (/^(6011|65|64[4-9])/.test(d)) return 'DISCOVER';
  if (/^3(0[0-5]|[68])/.test(d)) return 'DINERS';
  return null;
}

function formatCardNumber(v: string, brand: string | null): string {
  const d = digitsOnly(v).slice(0, brand === 'AMEX' ? 15 : 19);
  if (brand === 'AMEX') return d.replace(/^(\d{0,4})(\d{0,6})(\d{0,5}).*$/, (_, a, b, c) => [a, b, c].filter(Boolean).join(' '));
  return d.replace(/(\d{4})(?=\d)/g, '$1 ');
}

function formatExpiry(v: string): string {
  const d = digitsOnly(v).slice(0, 4);
  return d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d;
}

function expiryValid(v: string): boolean {
  const m = /^(\d{2})\/(\d{2})$/.exec(v);
  if (!m) return false;
  const month = Number(m[1]); const year = 2000 + Number(m[2]);
  if (month < 1 || month > 12) return false;
  const now = new Date();
  return year > now.getFullYear() || (year === now.getFullYear() && month >= now.getMonth() + 1);
}

/** Test numbers that simulate a decline (any other valid card succeeds). */
const DECLINE_CARDS: Record<string, string> = {
  '4000000000000002': 'Do not honor',
  '4000000000009995': 'Insufficient funds',
  '5105105105105100': 'Limit exceeded',
};

/* ── Design tokens (sampled from the real PayHere popup) ── */

const FONT   = 'Lato, Ubuntu, Helvetica, Arial, sans-serif';
const BLUE   = '#2b3ed6';   // header
const ORANGE = '#f5a623';   // "Here" in the wordmark
const INK    = '#1d1d1d';   // body text
const LABEL  = '#7f7f7f';   // "Bank Card" / "Other" labels
const FIELD  = '#f0f0f0';   // input background
const YELLOW = '#fdc65b';   // Pay button
const FOOT   = '#f0f1f3';   // footer strip

/*
 * All sizes are CSS px measured from the real popup. The reference
 * screenshots were taken on a 125% display, so the 500px-wide window seen
 * there is 400 CSS px — every value below is the screenshot value × 0.8.
 */
const S = {
  overlay: {
    position: 'fixed', inset: 0, zIndex: 1000000000, background: 'rgba(0,0,0,.6)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    padding: '44px 12px 16px', fontFamily: FONT, color: INK, WebkitFontSmoothing: 'antialiased',
  } as React.CSSProperties,

  sandbox: {
    position: 'fixed', top: 0, left: 0, right: 0, height: 16, background: '#ffffcc',
    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4,
    fontSize: 11, lineHeight: '16px', color: '#5a5a5a', fontFamily: FONT, zIndex: 1,
    whiteSpace: 'nowrap', overflow: 'hidden', padding: '0 12px',
  } as React.CSSProperties,

  window: {
    width: 400, maxWidth: '100%', height: 'min(654px, 100%)', background: '#fff', borderRadius: 12,
    overflow: 'hidden', display: 'flex', flexDirection: 'column', position: 'relative',
  } as React.CSSProperties,

  header: {
    background: BLUE, color: '#fff', height: 150, flexShrink: 0, position: 'relative',
    display: 'flex', alignItems: 'flex-start', padding: '30px 24px 0 40px', gap: 28,
  } as React.CSSProperties,

  badge: {
    width: 96, height: 96, borderRadius: '50%', background: '#fff', flexShrink: 0,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    fontWeight: 700, fontSize: 26, letterSpacing: '-.6px', lineHeight: 1, paddingBottom: 2,
  } as React.CSSProperties,

  body: {
    flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', background: '#fff',
  } as React.CSSProperties,

  h2: {
    fontSize: 24.5, fontWeight: 700, margin: 0, lineHeight: '30px', letterSpacing: '-.2px', color: INK,
  } as React.CSSProperties,

  label: { fontSize: 12, color: LABEL, lineHeight: '15px' } as React.CSSProperties,

  tile: {
    width: 60, height: 60, borderRadius: 6, background: '#fff', border: 0, padding: 0, cursor: 'pointer',
    boxShadow: '0 1px 3px rgba(0,0,0,.14), 0 0 0 1px rgba(0,0,0,.035)',
    display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
  } as React.CSSProperties,

  input: {
    width: '100%', boxSizing: 'border-box', height: 40, background: FIELD, border: 0, borderRadius: 5,
    padding: '0 14px', fontSize: 14, color: INK, outline: 'none', fontFamily: FONT, display: 'block',
  } as React.CSSProperties,

  pay: {
    width: '100%', height: 42, border: 0, borderRadius: 5, background: YELLOW, color: '#fff',
    fontSize: 16, fontWeight: 400, cursor: 'pointer', fontFamily: FONT, letterSpacing: '.2px',
  } as React.CSSProperties,

  footer: {
    height: 36, flexShrink: 0, background: FOOT, display: 'flex', alignItems: 'center', justifyContent: 'center',
    fontSize: 9.6, color: '#aeb2b9', letterSpacing: '.1px',
  } as React.CSSProperties,

  link: {
    background: 'none', border: 0, color: INK, textDecoration: 'underline', fontSize: 13,
    cursor: 'pointer', padding: '4px 8px', fontFamily: FONT,
  } as React.CSSProperties,
};

/* ── Brand marks (inline SVG — no external assets) ── */

function VisaMark() {
  return (
    <svg width="56" height="20" viewBox="0 0 56 20" aria-label="Visa">
      <text x="28" y="17" textAnchor="middle" fontFamily="Arial Black, Arial, Helvetica, sans-serif" fontWeight="900" fontStyle="italic" fontSize="21" fill="#1a1f71" letterSpacing="-.5">VISA</text>
    </svg>
  );
}

function MastercardMark() {
  return (
    <svg width="46" height="38" viewBox="0 0 46 38" aria-label="Mastercard">
      <circle cx="16" cy="14" r="13" fill="#eb001b" />
      <circle cx="30" cy="14" r="13" fill="#f79e1b" />
      <path d="M23 3.8a13 13 0 0 1 0 20.4 13 13 0 0 1 0-20.4z" fill="#ff5f00" />
      <text x="23" y="36" textAnchor="middle" fontFamily="Arial, Helvetica, sans-serif" fontSize="7.4" fill="#231f20" letterSpacing=".1">mastercard</text>
    </svg>
  );
}

function AmexMark() {
  return (
    <svg width="46" height="46" viewBox="0 0 46 46" aria-label="American Express">
      <rect width="46" height="46" rx="3" fill="#2e77bc" />
      <text x="23" y="21" textAnchor="middle" fontFamily="Arial Narrow, Arial, Helvetica, sans-serif" fontWeight="700" fontSize="7.6" fill="#fff" letterSpacing=".2">AMERICAN</text>
      <text x="23" y="30" textAnchor="middle" fontFamily="Arial Narrow, Arial, Helvetica, sans-serif" fontWeight="700" fontSize="7.6" fill="#fff" letterSpacing=".2">EXPRESS</text>
    </svg>
  );
}

function DiscoverMark() {
  return (
    <svg width="64" height="16" viewBox="0 0 64 16" aria-label="Discover">
      <text x="0" y="12.5" fontFamily="Arial, Helvetica, sans-serif" fontWeight="700" fontSize="11.5" fill="#231f20" letterSpacing="-.2">DISC</text>
      <circle cx="33.6" cy="8.6" r="4.6" fill="#f68121" />
      <text x="39" y="12.5" fontFamily="Arial, Helvetica, sans-serif" fontWeight="700" fontSize="11.5" fill="#231f20" letterSpacing="-.2">VER</text>
    </svg>
  );
}

function DinersMark() {
  return (
    <svg width="62" height="48" viewBox="0 0 62 48" aria-label="Diners Club International">
      <circle cx="31" cy="14" r="13" fill="#0079be" />
      <path d="M31 1a13 13 0 0 1 0 26z" fill="#004a97" />
      <circle cx="31" cy="14" r="9.6" fill="#fff" />
      <path d="M26.6 5.6a9 9 0 0 0 0 16.8z" fill="#0079be" />
      <path d="M35.4 5.6a9 9 0 0 1 0 16.8z" fill="#004a97" />
      <text x="31" y="38" textAnchor="middle" fontFamily="Georgia, 'Times New Roman', serif" fontWeight="700" fontSize="9.6" fill="#231f20" letterSpacing="-.1">Diners Club</text>
      <text x="31" y="46" textAnchor="middle" fontFamily="Arial, Helvetica, sans-serif" fontSize="4.6" fill="#231f20" letterSpacing=".5">INTERNATIONAL</text>
    </svg>
  );
}

const BRANDS: { key: Brand; label: string; Mark: () => React.JSX.Element }[] = [
  { key: 'VISA',     label: 'Visa',             Mark: VisaMark },
  { key: 'MASTER',   label: 'Mastercard',       Mark: MastercardMark },
  { key: 'AMEX',     label: 'American Express', Mark: AmexMark },
  { key: 'DISCOVER', label: 'Discover',         Mark: DiscoverMark },
  { key: 'DINERS',   label: 'Diners Club',      Mark: DinersMark },
];

/* ── Small pieces ── */

function Wordmark() {
  return (
    <span aria-label="PayHere">
      <span style={{ color: BLUE }}>Pay</span><span style={{ color: ORANGE }}>Here</span>
    </span>
  );
}

function BackChevron() {
  return (
    <svg width="10" height="16" viewBox="0 0 12 20" fill="none" stroke={INK} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 3 3 10l6 7" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <path d="M3 3l12 12M15 3 3 15" />
    </svg>
  );
}

function SandboxNotice() {
  return (
    <div style={S.sandbox} role="note">
      <svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true" style={{ flexShrink: 0 }}>
        <circle cx="12" cy="12" r="12" fill="#e53935" />
        <rect x="10.6" y="5.5" width="2.8" height="9" rx="1.2" fill="#fff" />
        <circle cx="12" cy="18" r="1.6" fill="#fff" />
      </svg>
      <span>
        <b style={{ color: '#e53935', fontWeight: 700 }}>Sandbox Notice:</b>{' '}
        Please note that this is a test environment. Payments are not actually processed in this environment, but simulated for testing purpose.
      </span>
    </div>
  );
}

function StepTitle({ children, onBack }: { children: React.ReactNode; onBack?: () => void }) {
  return (
    <button
      type="button"
      onClick={onBack}
      disabled={!onBack}
      style={{ ...S.h2, background: 'none', border: 0, padding: 0, display: 'flex', alignItems: 'center', gap: 9, cursor: onBack ? 'pointer' : 'default', fontFamily: FONT }}
      aria-label={onBack ? 'Back to payment methods' : undefined}
    >
      <BackChevron />
      <span>{children}</span>
    </button>
  );
}

/* ── Component ── */

export default function PayHereModal({ order, onCompleted, onDismissed, onError }: Props) {
  const [step, setStep]       = useState<Step>('method');
  const [name, setName]       = useState('');
  const [number, setNumber]   = useState('');
  const [cvv, setCvv]         = useState('');
  const [expiry, setExpiry]   = useState('');
  const [fieldErr, setFieldErr] = useState('');
  const [declineMsg, setDeclineMsg] = useState('');
  const [paymentId, setPaymentId]   = useState('');

  const brand = useMemo(() => detectBrand(number), [number]);
  const canClose = step !== 'processing' && step !== 'success';

  // Escape closes only while nothing is in flight; lock page scroll while open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && canClose) onDismissed(); };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [canClose, onDismissed]);

  async function pay() {
    setFieldErr('');
    const raw = digitsOnly(number);
    if (name.trim().length < 2)            return setFieldErr('Please enter the name on the card.');
    if (!luhnValid(raw) || !brand)         return setFieldErr('Please enter a valid card number.');
    if (!/^\d{3,4}$/.test(cvv))            return setFieldErr('Please enter a valid CVV.');
    if (!expiryValid(expiry))              return setFieldErr('Please enter a valid expiry date (MM/YY).');

    setStep('processing');
    const declined = DECLINE_CARDS[raw];
    // Simulate the bank round-trip so the experience matches a real gateway.
    await new Promise((r) => setTimeout(r, 1800));

    try {
      const res = await fetch('/api/payhere/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId:    order.orderId,
          outcome:    declined ? 'declined' : 'success',
          cardHolder: name.trim(),
          cardLast4:  raw.slice(-4),
          cardBrand:  brand,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onError?.(data.error ?? `Payment service error (${res.status}).`);
        setDeclineMsg(data.error ?? 'Payment service unavailable');
        setStep('declined');
        return;
      }
      if (declined || data.status !== 'PAID') {
        setDeclineMsg(declined ?? 'Unknown card');
        setStep('declined');
        return;
      }
      setPaymentId(String(data.paymentId ?? ''));
      setStep('success');
      // Give the shopper a moment to see the confirmation, then hand back.
      setTimeout(() => onCompleted(order.orderId), 1600);
    } catch {
      onError?.('Network error while contacting the payment service.');
      setDeclineMsg('Network error');
      setStep('declined');
    }
  }

  const BrandMark = brand ? BRANDS.find((b) => b.key === brand)!.Mark : null;

  return (
    <div
      style={S.overlay}
      role="dialog"
      aria-modal="true"
      aria-label="PayHere secure payment"
      onMouseDown={(e) => { if (e.target === e.currentTarget && canClose) onDismissed(); }}
    >
      <SandboxNotice />

      <div style={S.window} className="ph-window">
        {/* ── Header ── */}
        <div style={S.header}>
          {canClose && (
            <button
              type="button"
              onClick={onDismissed}
              aria-label="Close"
              style={{ position: 'absolute', top: 8, right: 18, width: 20, height: 20, background: 'none', border: 0, color: 'rgba(255,255,255,.75)', cursor: 'pointer', display: 'grid', placeItems: 'center', padding: 0 }}
            >
              <CloseIcon />
            </button>
          )}
          <div style={S.badge}><Wordmark /></div>
          <div style={{ minWidth: 0, flex: 1, paddingTop: 8 }}>
            <div style={{ fontWeight: 700, fontSize: 21, lineHeight: '24px', letterSpacing: '-.2px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{order.merchantName}</div>
            <div style={{ fontSize: 12, lineHeight: '15px', marginTop: 4, opacity: .96, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{order.items}</div>
            <div style={{ fontWeight: 700, fontSize: 24, lineHeight: '28px', marginTop: 8, letterSpacing: '-.2px' }}>{order.currency} {order.amount}</div>
          </div>
        </div>

        {/* ── Body ── */}
        <div style={S.body}>
          {step === 'method' && (
            <div style={{ padding: '24px 30px 0' }}>
              <h2 style={S.h2}>Pay with</h2>
              <div style={{ ...S.label, marginTop: 30 }}>Bank Card</div>
              <div style={{ display: 'flex', gap: 8, marginTop: 10, marginLeft: 3 }}>
                {BRANDS.map(({ key, label, Mark }) => (
                  <button key={key} type="button" onClick={() => setStep('card')} style={S.tile} aria-label={`Pay with ${label}`} title={label}>
                    <span style={{ display: 'flex', transform: 'scale(.8)' }}><Mark /></span>
                  </button>
                ))}
              </div>
              <div style={{ ...S.label, marginTop: 22 }}>Other</div>
            </div>
          )}

          {step === 'card' && (
            <div style={{ padding: '20px 40px 24px 24px' }}>
              <StepTitle onBack={() => setStep('method')}>Bank Card</StepTitle>
              <form
                onSubmit={(e) => { e.preventDefault(); pay(); }}
                style={{ marginTop: 42, marginLeft: 16, display: 'flex', flexDirection: 'column', gap: 16 }}
                noValidate
              >
                <input className="ph-input" style={S.input} placeholder="Name on Card" autoComplete="cc-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
                <div style={{ position: 'relative' }}>
                  <input className="ph-input" style={S.input} placeholder="Credit Card Number" inputMode="numeric" autoComplete="cc-number" value={number}
                    onChange={(e) => setNumber(formatCardNumber(e.target.value, detectBrand(e.target.value)))} />
                  {BrandMark && (
                    <span style={{ position: 'absolute', right: 8, top: 0, height: 40, display: 'flex', alignItems: 'center', transform: 'scale(.5)', transformOrigin: 'right center' }} aria-hidden="true">
                      <BrandMark />
                    </span>
                  )}
                </div>
                <div style={{ position: 'relative' }}>
                  <span
                    title="3 digits on the back of the card (4 on the front for AMEX)"
                    style={{ position: 'absolute', left: -19, top: 15, width: 10.5, height: 10.5, borderRadius: '50%', background: '#9e9e9e', color: '#fff', fontSize: 7.5, fontWeight: 700, display: 'grid', placeItems: 'center', lineHeight: 1, cursor: 'help' }}
                  >?</span>
                  <input className="ph-input" style={S.input} placeholder="CVV" inputMode="numeric" autoComplete="cc-csc" value={cvv} maxLength={4} onChange={(e) => setCvv(digitsOnly(e.target.value).slice(0, 4))} />
                </div>
                <input className="ph-input" style={S.input} placeholder="Expiry MM/YY" inputMode="numeric" autoComplete="cc-exp" value={expiry} onChange={(e) => setExpiry(formatExpiry(e.target.value))} />

                {fieldErr && <div role="alert" style={{ color: '#d9363e', fontSize: 11, marginTop: -4 }}>{fieldErr}</div>}

                <button type="submit" style={{ ...S.pay, marginTop: fieldErr ? 28 : 48 }}>Pay</button>
              </form>
            </div>
          )}

          {step === 'processing' && (
            <div style={{ padding: '20px 40px 24px 24px' }}>
              <StepTitle>Bank Card</StepTitle>
              <div style={{ textAlign: 'center', paddingTop: 96 }}>
                <div style={{ width: 40, height: 40, margin: '0 auto 20px', border: '3px solid #e6e8f0', borderTopColor: BLUE, borderRadius: '50%', animation: 'ph-spin .9s linear infinite' }} />
                <div style={{ fontSize: 13, color: '#555' }}>Processing your payment…</div>
                <div style={{ fontSize: 10.5, color: '#9a9a9a', marginTop: 6 }}>Please do not close this window.</div>
              </div>
            </div>
          )}

          {step === 'success' && (
            <div style={{ padding: '20px 40px 24px 24px' }}>
              <StepTitle>Bank Card</StepTitle>
              <div style={{ textAlign: 'center', paddingTop: 72 }}>
                <div style={{ width: 74, height: 74, margin: '0 auto 18px', borderRadius: '50%', background: '#2bb673', display: 'grid', placeItems: 'center' }}>
                  <svg width="37" height="37" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
                </div>
                <div style={{ fontSize: 17.5, fontWeight: 700, color: INK }}>Payment Successful</div>
                <div style={{ fontSize: 11, color: '#666', marginTop: 8 }}>{order.currency} {order.amount} paid to {order.merchantName}</div>
                {paymentId && <div style={{ fontSize: 10, color: '#9a9a9a', marginTop: 5 }}>Payment ID: {paymentId}</div>}
                <div style={{ fontSize: 10.5, color: '#9a9a9a', marginTop: 22 }}>Returning you to the store…</div>
              </div>
            </div>
          )}

          {step === 'declined' && (
            <div style={{ padding: '20px 40px 0 24px' }}>
              <StepTitle>Bank Card</StepTitle>
              <div style={{ textAlign: 'center', paddingTop: 56 }}>
                <svg width="104" height="77" viewBox="0 0 130 96" aria-hidden="true" style={{ display: 'block', margin: '0 auto 13px' }}>
                  <rect x="3" y="3" width="114" height="76" rx="10" fill="none" stroke="#c9cdd6" strokeWidth="6" />
                  <rect x="3" y="20" width="114" height="10" fill="#c9cdd6" />
                  <rect x="18" y="46" width="22" height="6" fill="#c9cdd6" />
                  <rect x="46" y="46" width="22" height="6" fill="#c9cdd6" />
                  <circle cx="106" cy="72" r="20" fill="#fff" />
                  <path d="M96 62l20 20M116 62 96 82" stroke="#ef4444" strokeWidth="7" strokeLinecap="round" />
                </svg>
                <div style={{ fontSize: 13.5, fontWeight: 700, color: '#6b7280' }}>Payment Declined</div>
              </div>
            </div>
          )}
        </div>

        {/* ── Decline footer ── */}
        {step === 'declined' && (
          <>
            <div style={{ background: '#eef0f5', padding: '14px 20px', textAlign: 'center', fontSize: 10.5, color: '#777', lineHeight: '15px' }}>
              <div style={{ marginBottom: 6 }}>Decline Message: {declineMsg}</div>
              <div>Your card issuer declined the payment with above message.<br />Please try again with a different payment method.</div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 11, padding: '13px 0' }}>
              <button type="button" style={S.link} onClick={() => { setStep('card'); setNumber(''); setCvv(''); }}>Try Again</button>
              <span style={{ color: INK }}>|</span>
              <button type="button" style={S.link} onClick={onDismissed}>Back to Site</button>
            </div>
          </>
        )}

        {/* ── Footer ── */}
        <div style={S.footer}>PayHere is a Central Bank approved Secure Payment Gateway Service</div>
      </div>

      <style>{`
        @keyframes ph-spin { to { transform: rotate(360deg); } }
        .ph-input::placeholder { color: #8c8c8c; opacity: 1; }
        @media (max-width: 440px) { .ph-window { border-radius: 8px; } }
      `}</style>
    </div>
  );
}
