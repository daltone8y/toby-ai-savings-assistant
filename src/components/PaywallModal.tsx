import { useEffect, useState } from 'react';
import { Sparkles, Check, KeyRound, LoaderCircle, AlertCircle, ExternalLink } from 'lucide-react';
import type { PaywallTrigger } from '@/types';
import { redeemLicenseKey } from '@/utils/unlock';
import { getSupabaseClient } from '@/utils/supabase';

interface PaywallModalProps {
  trigger: PaywallTrigger | null;
  onClose: () => void;
  onUnlocked: (trigger: PaywallTrigger) => void;
  onCheckoutStart: (trigger: PaywallTrigger, userId: string) => void;
  quota: { plan: 'free' | 'plus'; limit: number; used: number; remaining: number; periodType?: string } | null;
}

const TRIGGER_LABELS: Record<PaywallTrigger['type'], string> = {
  qr: 'Generate QR Code',
  promo: 'Reveal Full Promo Code',
  email: 'Email This Deal',
  search: 'Continue Searching',
  upgrade: 'Upgrade to Toby Plus',
};

export function PaywallModal({ trigger, onClose, onUnlocked, onCheckoutStart, quota }: PaywallModalProps) {
  const [licenseKey, setLicenseKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [legacyOpen, setLegacyOpen] = useState(false);
  const [billingInterval, setBillingInterval] = useState<'month' | 'year'>('month');

  useEffect(() => {
    if (!trigger) return;
    setError(null);
    setBusy(false);
    setLegacyOpen(false);
    setBillingInterval('month');
  }, [trigger]);

  if (!trigger) return null;

  const isTrial = quota?.plan === 'free' && quota?.periodType === 'trial';
  const isPlus = quota?.plan === 'plus';
  const priceLabel = billingInterval === 'year' ? '$59.99' : '$7.99';
  const intervalLabel = billingInterval === 'year' ? ' / year' : ' / month';

  const handleSubscribe = async () => {
    setBusy(true);
    setError(null);
    try {
      const client = getSupabaseClient();
      if (!client) throw new Error('Toby billing is not configured yet. Please try again later.');
      const { data: sessionData, error: sessionError } = await client.auth.getSession();
      if (sessionError || !sessionData.session) throw new Error('Please sign in again before subscribing.');
      const { data, error: checkoutError } = await client.functions.invoke('create-checkout-session', {
        body: { interval: billingInterval },
        headers: { Authorization: `Bearer ${sessionData.session.access_token}` },
      });
      if (checkoutError) throw checkoutError;
      const url = typeof data?.url === 'string' ? data.url : '';
      if (!url || !url.startsWith('https://checkout.stripe.com/')) {
        throw new Error('Stripe did not return a valid checkout page. Please try again later.');
      }
      onCheckoutStart(trigger, sessionData.session.user.id);
      window.location.assign(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Checkout could not be started.');
      setBusy(false);
    }
  };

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
        <div className="bg-gradient-to-br from-emerald-500/10 to-transparent p-6 text-center border-b border-slate-800">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 mb-3">
            <Sparkles className="w-7 h-7 text-emerald-400" />
          </div>
          <h2 className="text-2xl font-bold text-white mb-1">Toby Plus</h2>
          <p className="text-sm text-slate-400">{trigger.type === 'search' ? 'Your current search allowance is used up.' : trigger.type === 'upgrade' ? 'Choose Toby Plus whenever you are ready. Your free trial remains free until you subscribe.' : <>You're trying to <span className="text-emerald-400 font-medium">{TRIGGER_LABELS[trigger.type]}</span></>}</p>
        </div>
        <div className="p-6">
          <div className="text-center mb-5">
            <p className="text-slate-300 text-sm mb-3">
              {trigger.type === 'upgrade'
                ? isTrial
                  ? 'You can upgrade now without using all 10 trial searches. No card is required for the free trial, and no automatic trial charge will occur.'
                  : 'Choose Toby Plus to get 50 successful searches every month.'
                : trigger.type !== 'search'
                ? isPlus
                  ? 'Your Toby Plus plan is active. Refresh Toby and try this action again.'
                  : 'This action is included with Toby Plus. Your remaining search allowance is unchanged.'
                : isTrial
                  ? 'Your 7-day trial has ended or all 10 trial searches have been used. No charge has been made.'
                  : isPlus
                    ? "You've used all 50 Toby Plus searches for this month. Your allowance resets at the start of next month."
                    : quota?.plan === 'free'
                      ? "You've used all 5 free searches for this month. You can choose Toby Plus if you'd like to continue."
                      : 'Your current free search allowance is used up. You can choose Toby Plus if you would like to continue.'}
            </p>
            {!isPlus && (
              <div className="grid grid-cols-2 gap-2 mb-4" aria-label="Choose billing interval">
                <button type="button" disabled={busy} onClick={() => setBillingInterval('month')} aria-pressed={billingInterval === 'month'} className={`rounded-xl border px-3 py-2.5 text-sm font-semibold transition-colors ${billingInterval === 'month' ? 'border-emerald-400 bg-emerald-500/15 text-emerald-300' : 'border-slate-700 text-slate-300 hover:border-slate-500'}`}>
                  Monthly
                  <span className="block text-xs font-normal opacity-80">$7.99 / month</span>
                </button>
                <button type="button" disabled={busy} onClick={() => setBillingInterval('year')} aria-pressed={billingInterval === 'year'} className={`rounded-xl border px-3 py-2.5 text-sm font-semibold transition-colors ${billingInterval === 'year' ? 'border-emerald-400 bg-emerald-500/15 text-emerald-300' : 'border-slate-700 text-slate-300 hover:border-slate-500'}`}>
                  Annual
                  <span className="block text-xs font-normal opacity-80">$59.99 / year</span>
                </button>
              </div>
            )}
            {!isPlus && (
              <div className="flex items-baseline justify-center gap-1">
                <span className="text-5xl font-bold text-emerald-400">{priceLabel}</span>
                <span className="text-slate-500 text-sm">{intervalLabel}</span>
              </div>
            )}
            <p className="text-xs text-slate-400 mt-2">
              {isPlus
                ? 'Your Toby Plus search allowance resets at the start of each calendar month.'
                : billingInterval === 'year'
                  ? '50 successful searches every month for $59.99 per year. Save $35.89 compared with monthly billing. Your subscription starts only after you choose Subscribe and complete Stripe Checkout.'
                  : '50 successful searches every month for $7.99/month. Your subscription starts only after you choose Subscribe and complete Stripe Checkout; there is no automatic trial charge.'}
            </p>
          </div>
          <ul className="space-y-2.5 mb-6">
            {['50 successful searches per calendar month', 'Search coupons, local deals, rebates and savings strategies', 'Your monthly allowance is tracked on your Toby account'].map(feature => (
              <li key={feature} className="flex items-start gap-2.5 text-sm text-slate-300">
                <span className="flex-shrink-0 w-5 h-5 rounded-full bg-emerald-500/20 flex items-center justify-center mt-0.5"><Check className="w-3 h-3 text-emerald-400" /></span>
                {feature}
              </li>
            ))}
          </ul>
          {!isPlus && (
            <button onClick={() => void handleSubscribe()} disabled={busy} className="flex items-center justify-center gap-2 w-full bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-900 font-bold py-3.5 rounded-xl transition-all">
              {busy ? <LoaderCircle className="w-4 h-4 animate-spin" /> : <>Subscribe — {priceLabel}{billingInterval === 'year' ? '/year' : '/month'} <ExternalLink className="w-4 h-4" /></>}
            </button>
          )}

          <div className="mt-5 border-t border-slate-800 pt-4">
            <button type="button" onClick={() => setLegacyOpen(value => !value)} className="text-xs text-slate-400 hover:text-slate-200">
              Already have an older Toby lifetime license?
            </button>
            {legacyOpen && <div className="mt-3">
              <label htmlFor="license-key" className="flex items-center gap-1.5 text-xs font-medium text-slate-400 mb-2"><KeyRound className="w-3.5 h-3.5 text-emerald-400" />Enter your existing license key</label>
              <div className="flex gap-2">
                <input id="license-key" type="text" value={licenseKey} onChange={event => setLicenseKey(event.target.value)} placeholder="TOBY-XXXX-XXXX-XXXX" autoComplete="off" spellCheck={false} className="flex-1 min-w-0 bg-slate-950/70 border border-slate-700 rounded-xl px-3 py-2.5 text-sm text-white font-mono" />
                <button onClick={() => void handleRedeem()} disabled={busy || !licenseKey.trim()} className="bg-slate-800 hover:bg-slate-700 disabled:opacity-60 text-white text-sm font-medium px-4 rounded-xl">{busy ? 'Checking…' : 'Unlock'}</button>
              </div>
            </div>}
          </div>
          {error && <div role="alert" className="flex items-start gap-2 mt-3 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2"><AlertCircle className="w-4 h-4 text-red-400 flex-shrink-0 mt-0.5" /><p className="text-xs text-red-300 leading-relaxed">{error}</p></div>}
          <button onClick={onClose} className="w-full text-center text-sm text-slate-500 hover:text-slate-400 mt-4">Maybe later</button>
        </div>
      </div>
    </div>
  );
}
