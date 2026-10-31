import { Sparkles, Check } from 'lucide-react';
import type { PaywallTrigger } from '@/types';

interface PaywallModalProps {
  trigger: PaywallTrigger | null;
  onClose: () => void;
}

const STRIPE_PAYMENT_LINK = 'https://buy.stripe.com/your-payment-link-here';

const TRIGGER_LABELS: Record<PaywallTrigger['type'], string> = {
  qr: 'Generate QR Code',
  promo: 'Reveal Full Promo Code',
  email: 'Email This Deal',
};

export function PaywallModal({ trigger, onClose }: PaywallModalProps) {
  if (!trigger) return null;

  const features = [
    'Unlimited QR codes for every deal, forever',
    'Reveal every promo code — no limits',
    'Email unlimited deals to yourself or friends',
    'Full step-by-step redemption instructions',
    'Priority AI search across all 4 savings pillars',
    'One-time payment — never pay again',
  ];

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 animate-fade-in">
      <div className="absolute inset-0 bg-slate-950/85 backdrop-blur-sm" onClick={onClose} />

      <div className="relative w-full max-w-md bg-gradient-to-br from-slate-900 to-slate-950 border border-emerald-500/30 rounded-2xl shadow-2xl overflow-hidden animate-scale-in">
        {/* Glow header */}
        <div className="relative bg-gradient-to-br from-emerald-500/10 to-transparent p-6 text-center border-b border-slate-800">
          <div className="absolute -top-px left-1/2 -translate-x-1/2 w-32 h-px bg-gradient-to-r from-transparent via-emerald-400 to-transparent" />
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 mb-3">
            <Sparkles className="w-7 h-7 text-emerald-400" />
          </div>
          <h2 className="text-2xl font-bold text-white mb-1">Unlock Lifetime Savings</h2>
          <p className="text-sm text-slate-400">
            You're trying to <span className="text-emerald-400 font-medium">{TRIGGER_LABELS[trigger.type]}</span>
          </p>
        </div>

        <div className="p-6">
          <div className="text-center mb-5">
            <p className="text-slate-300 text-sm mb-2">Unlock unlimited lifetime savings on absolutely everything for a one-time fee of</p>
            <div className="flex items-baseline justify-center gap-1">
              <span className="text-5xl font-bold text-emerald-400">$9</span>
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

          <a
            href={STRIPE_PAYMENT_LINK}
            target="_blank"
            rel="noopener noreferrer"
            className="block w-full text-center bg-emerald-500 hover:bg-emerald-400 text-slate-900 font-bold py-3.5 rounded-xl transition-all active:scale-95 animate-glow-pulse"
          >
            Unlock Lifetime Pass — $9
          </a>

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
