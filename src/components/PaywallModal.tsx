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
}

const TRIGGER_LABELS: Record<PaywallTrigger['type'], string> = {
  qr: 'Generate QR Code',
  promo: 'Reveal Full Promo Code',
  email: 'Email This Deal',
  search: 'Continue Searching',
};

export function PaywallModal({ trigger, onClose, onUnlocked, onCheckoutStart }: PaywallModalProps) {
  const [licenseKey, setLicenseKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [legacyOpen, setLegacyOpen] = useState(false);
  const [billingInterval, setBillingInterval] = useState<'month' | 'year'>('year');

  useEffect(() => {
    if (!trigger) return;
    setError(null);
    setBusy(false);
    setLegacyOpen(false);
  }, [trigger]);

  if (!trigger) return null;

  const handleSubscribe = async (interval: 'month' | 'year') => {
    setBusy(true);
    setError(null);
    try {
      const client = getSupabaseClient();
      if (!client) throw new Error('Toby billing is not configured yet. Please try again later.');
      const { data: sessionData, error: sessionError } = await client.auth.getSession();
      if (sessionError || !sessionData.session) throw new Error('Please sign in again before subscribing.');
      const { data, error: checkoutError } = await client.functions.invoke('create-checkout-session', {
        body: { interval },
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
          <p className="text-sm text-slate-400">{trigger.type === 'search' ? 'Your current search allowance is used up.' : <>You're trying to <span className="text-emerald-400 font-medium">{TRIGGER_LABELS[trigger.type]}</span></>}</p>
        </div>
        <div className="p-6">
          <div className="text-center mb-5">
            <p className="text-slate-300 text-sm mb-3">Choose the Toby Plus plan that works for you.</p>
            <div className="grid grid-cols-2 gap-2 mb-4">
              <button type="button" onClick={() => setBillingInterval('month')} className={`rounded-xl border p-3 text-left ${billingInterval === 'month' ? 'border-emerald-400 bg-emerald-500/10' : 'border-slate-700 bg-slate-900'}`}>
                <span className="block text-xs text-slate-400">Monthly</span>
                <span className="block text-2xl font-bold text-white">$7.99</span>
                <span className="block text-xs text-slate-400">50 searches/month</span>
              </button>
              <button type="button" onClick={() => setBillingInterval('year')} className={`rounded-xl border p-3 text-left ${billingInterval === 'year' ? 'border-emerald-400 bg-emerald-500/10' : 'border-slate-700 bg-slate-900'}`}>
                <span className="block text-xs text-emerald-300">Limited-time offer</span>
                <span className="block text-2xl font-bold text-white">$59.99</span>
                <span className="block text-xs text-slate-400">60 searches/month</span>
              </button>
            </div>
            {billingInterval === 'year' ? (
              <p className="text-xs text-emerald-300 mt-2">12 months of 60 successful searches — 10 bonus searches each month (120 extra per year). Renews annually at $59.99; the bonus allowance is for the first 12 months only.</p>
            ) : (
              <p className="text-xs text-slate-400 mt-2">50 successful searches each calendar month. Billed monthly; cancel anytime.</p>
            )}
            <p className="text-xs text-slate-500 mt-2">Toby Free includes 5 successful searches each calendar month.</p>
          </div>
          <ul className="space-y-2.5 mb-6">
            {['50 successful searches per calendar month', 'Search coupons, local deals, rebates and savings strategies', 'Your monthly allowance is tracked on your Toby account'].map(feature => (
              <li key={feature} className="flex items-start gap-2.5 text-sm text-slate-300">
                <span className="flex-shrink-0 w-5 h-5 rounded-full bg-emerald-500/20 flex items-center justify-center mt-0.5"><Check className="w-3 h-3 text-emerald-400" /></span>
                {feature}
              </li>
            ))}
          </ul>
          <button onClick={() => void handleSubscribe(billingInterval)} disabled={busy} className="flex items-center justify-center gap-2 w-full bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-900 font-bold py-3.5 rounded-xl transition-all">
            {busy ? <LoaderCircle className="w-4 h-4 animate-spin" /> : <>{billingInterval === 'year' ? 'Get 60 searches — $59.99/year' : 'Subscribe — $7.99/month'} <ExternalLink className="w-4 h-4" /></>}
          </button>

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
