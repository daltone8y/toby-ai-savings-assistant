import { useState } from 'react';
import { Heart, Check, ExternalLink } from 'lucide-react';
import { TobyMascot } from './TobyMascot';

interface TobyTipJarProps {
  totalSavings: number;
}

const BMC_URL = 'https://www.buymeacoffee.com/letsbuildsomethinghere';

const TREAT_AMOUNTS = [1, 3, 5, 10] as const;

const TREAT_LABELS: Record<number, string> = {
  1: 'Biscuit',
  3: 'Chew Toy',
  5: 'Premium Treat',
  10: 'Treat Box',
};

const TREAT_MESSAGES: Record<number, string> = {
  1: 'A biscuit for Toby! Every treat helps.',
  3: 'A chew toy! Toby is thrilled.',
  5: 'A premium treat! Toby is doing zoomies.',
  10: 'A whole treat box! Toby loves you forever.',
};

export function TobyTipJar({ totalSavings }: TobyTipJarProps) {
  const [selectedAmount, setSelectedAmount] = useState<number | null>(null);
  const [tipped, setTipped] = useState(false);

  const handleTip = (amount: number) => {
    setSelectedAmount(amount);
    window.open(`${BMC_URL}`, '_blank', 'noopener,noreferrer');
    setTipped(true);
  };

  if (tipped && selectedAmount) {
    return (
      <div className="bg-slate-900/80 border border-emerald-500/20 rounded-2xl p-6 mt-8 text-center animate-scale-in">
        <div className="flex justify-center mb-4">
          <TobyMascot size={100} />
        </div>
        <div className="inline-flex items-center gap-2 bg-emerald-500/10 border border-emerald-500/30 rounded-full px-4 py-1.5 mb-3">
          <Check className="w-4 h-4 text-emerald-400" />
          <span className="text-sm text-emerald-400 font-medium">
            You chose to give Toby ${selectedAmount}!
          </span>
        </div>
        <p className="text-slate-300 text-sm leading-relaxed max-w-md mx-auto">
          {TREAT_MESSAGES[selectedAmount]}
        </p>
        <p className="text-slate-500 text-xs mt-3">
          Complete your treat on the Buy Me a Coffee page that just opened. Toby says thank you!
        </p>
        <div className="flex flex-col items-center gap-3 mt-5">
          <a
            href={BMC_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 bg-emerald-500 hover:bg-emerald-400 text-slate-900 font-bold text-sm px-5 py-2.5 rounded-xl transition-all active:scale-95"
          >
            Open Buy Me a Coffee
            <ExternalLink className="w-4 h-4" />
          </a>
          <button
            onClick={() => {
              setTipped(false);
              setSelectedAmount(null);
            }}
            className="text-xs text-slate-500 hover:text-slate-400 transition-colors"
          >
            Give another treat
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-gradient-to-br from-slate-900 to-slate-900/60 border border-emerald-500/20 rounded-2xl p-6 mt-8 animate-slide-up">
      <div className="flex flex-col sm:flex-row items-center gap-6">
        {/* Toby mascot */}
        <div className="flex-shrink-0">
          <TobyMascot size={110} />
        </div>

        {/* Content */}
        <div className="flex-1 text-center sm:text-left">
          <div className="flex items-center justify-center sm:justify-start gap-2 mb-2">
            <Heart className="w-4 h-4 text-emerald-400" />
            <h3 className="text-white font-semibold text-lg">Give Toby a Treat</h3>
          </div>
          <p className="text-sm text-slate-400 leading-relaxed mb-4">
            Toby surfaced an estimated <span className="text-emerald-400 font-medium">
              ${totalSavings.toFixed(2)}
            </span>{' '}
            in potential savings — an estimate, not money already saved.
            Toby works for treats, not kibble. If he dug up something good, toss him a treat — totally optional.
          </p>

          {/* Treat amount buttons */}
          <div className="flex flex-wrap justify-center sm:justify-start gap-2">
            {TREAT_AMOUNTS.map((amount) => (
              <button
                key={amount}
                onClick={() => handleTip(amount)}
                className="group flex flex-col items-center bg-slate-800/80 hover:bg-emerald-500/10 border border-slate-700 hover:border-emerald-500/40 rounded-xl px-4 py-2.5 transition-all duration-200 active:scale-95"
              >
                <span className="text-lg font-bold text-white group-hover:text-emerald-400 transition-colors">
                  ${amount}
                </span>
                <span className="text-[10px] text-slate-500 group-hover:text-emerald-400/70 transition-colors">
                  {TREAT_LABELS[amount]}
                </span>
              </button>
            ))}
          </div>

          <p className="text-xs text-slate-600 mt-3">
            No pressure — Toby digs either way. Powered by Buy Me a Coffee.
          </p>
        </div>
      </div>
    </div>
  );
}
