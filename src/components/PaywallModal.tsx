import { useEffect, useState } from 'react';
import { Sparkles, Check, KeyRound, LoaderCircle, AlertCircle, ExternalLink } from 'lucide-react';
import type { PaywallTrigger } from '@/types';
import { redeemLicenseKey } from '@/utils/unlock';
import { getStripePaymentLink } from '@/utils/config';

interface PaywallModalProps {
  trigger: PaywallTrigger | null;
  onClose: () => void;
  /** Called after a license key is verified so the pending action can run. */
  onUnlocked: (trigger: PaywallTrigger) => void;
}

/**
 * Configure with a real Stripe payment link (or any checkout URL):
 *   STRIPE_PAYMENT_LINK=https://buy.stripe.com/...   (runtime, preferred)
 *   VITE_STRIPE_PAYMENT_LINK=...                     (build-time fallback)
 * When unset, the modal skips the buy button instead of linking to a dead URL.
 */
const PAYMENT_LINK = getStripePaymentLink();

const TRIGGER_LABELS: Record<PaywallTrigger['type'], string> = {
  qr: 'Generate QR Code',
  promo: 'Reveal Full Promo Code',
  email: 'Email This Deal',
};

export function PaywallModal({ trigger, onClose, onUnlocked }: PaywallModalProps) {
  const [licenseKey, setLicenseKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset the form whenever a new paywall trigger opens.
  useEffect(() => {
    if (!trigger) return;
    setError(null);
    setBusy(false);
  }, [trigger]);

  if (!trigger) return null;

  const features = [
    'Unlimited QR codes for every deal, forever',
    'Reveal every promo code — no limits',
    'Email unlimited deals to yourself or friends',
    'Full step-by-step redemption instructions',
    'Priority AI search across all 4 savings pillars',
    'One-time payment — never pay again',
  ];

  const handleRedeem = async () => {
    setBusy(true);
    setError(null);
    try {
      await redeemLicenseKey(licenseKey);
      setLicenseKey('');
      onUnlocked(trigger);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That license key could not be verified.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 animate-fade-in">
      <div className="absolute inset-0 bg-slate-950/85 backdrop-blur-sm" onClick={onClose} />

      <div className="relative w-full max-w-md max-h-[90vh] overflow-y-auto bg-gradient-to-br from-slate-900 to-slate-950 border border-emerald-500/30 rounded-2xl shadow-2xl animate-scale-in">
        {/* Glow header */}
        <div className="relative bg-gradient-to-br from-emerald-500/10 to-transparent p-6 text-center border-b border-slate-800">
          <div className="absolute -top-px left-1/2 -translate-x-1/2 w-32 h-px bg-gradient-to-r from-transparent via-emerald-400 to-transparent" />
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 mb-3">
            <Sparkles className="w-7 h-7 text-emerald-400" />
          </div>
          <h2 className="text-2xl font-bold text-white mb-1">Unlock Lifetime Savings</h2>
          <p className="text-sm text-slate-400">
            You're trying to{' '}
            <span className="text-emerald-400 font-medium">{TRIGGER_LABELS[trigger.type]}</span>
          </p>
        </div>

        <div className="p-6">
          <div className="text-center mb-5">
            <p className="text-slate-300 text-sm mb-2">
              Unlock unlimited lifetime savings on absolutely everything for a one-time fee of
            </p>
            <div className="flex items-baseline justify-center gap-1">
              <span className="text-5xl font-bold text-emerald-400">$4.99</span>
              <span className="text-slate-500 text-sm">one-time</span>
            </div>
          </div>

          <ul className="space-y-2.5 mb-6">
            {features.map((feature) => (
              <li key={feature} className="flex items-start gap-2.5 text-sm text-slate-300">
                <span className="flex-shrink-0 w-5 h-5 rounded-full bg-emerald-500/20 flex items-center justify-center mt-0.5">
                  <Check className="w-3 h-3 text-emerald-400" />
                </span>
                {feature}
              </li>
            ))}
          </ul>

          {PAYMENT_LINK && (
            <a
              href={PAYMENT_LINK}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-center gap-2 w-full text-center bg-emerald-500 hover:bg-emerald-400 text-slate-900 font-bold py-3.5 rounded-xl transition-all active:scale-95 animate-glow-pulse"
            >
              Unlock Lifetime Pass — $4.99
              <ExternalLink className="w-4 h-4" />
            </a>
          )}

          <div className={PAYMENT_LINK ? 'mt-5' : ''}>
            <label
              htmlFor="license-key"
              className="flex items-center gap-1.5 text-xs font-medium text-slate-400 mb-2"
            >
              <KeyRound className="w-3.5 h-3.5 text-emerald-400" />
              Already have a license key?
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                id="license-key"
                type="text"
                value={licenseKey}
                onChange={(event) => setLicenseKey(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !busy) void handleRedeem();
                }}
                placeholder="TOBY-XXXX-XXXX-XXXX"
                autoComplete="off"
                spellCheck={false}
                className="flex-1 min-w-0 bg-slate-950/70 border border-slate-700 focus:border-emerald-500/60 outline-none rounded-xl px-3 py-2.5 text-sm text-white font-mono placeholder:text-slate-600 transition-colors"
              />
              <button
                onClick={handleRedeem}
                disabled={busy}
                className="flex items-center justify-center gap-2 bg-slate-800 hover:bg-slate-700 disabled:opacity-60 disabled:cursor-not-allowed border border-slate-700 text-white text-sm font-medium px-4 py-2.5 rounded-xl transition-colors"
              >
                {busy ? (
                  <LoaderCircle className="w-4 h-4 animate-spin text-emerald-400" />
                ) : (
                  <KeyRound className="w-4 h-4 text-emerald-400" />
                )}
                {busy ? 'Checking…' : 'Unlock'}
              </button>
            </div>

            {error && (
              <div className="flex items-start gap-2 mt-3 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">
                <AlertCircle className="w-4 h-4 text-red-400 flex-shrink-0 mt-0.5" />
                <p className="text-xs text-red-300 leading-relaxed">{error}</p>
              </div>
            )}

            {!PAYMENT_LINK && (
              <p className="text-[11px] text-slate-500 leading-relaxed mt-3">
                Checkout is not configured on this deployment yet. Set{' '}
                <code className="text-slate-400">VITE_STRIPE_PAYMENT_LINK</code> to sell passes, or
                enter a license key issued to you.
              </p>
            )}
          </div>

          <button
            onClick={onClose}
            className="w-full text-center text-sm text-slate-500 hover:text-slate-400 mt-3 transition-colors"
          >
            Maybe later
          </button>
        </div>
      </div>
    </div>
  );
}
