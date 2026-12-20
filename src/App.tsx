import { useCallback, useEffect, useRef, useState } from 'react';
import { Settings as SettingsIcon, AlertCircle, RotateCcw, BadgeCheck } from 'lucide-react';
import { SearchBar } from '@/components/SearchBar';
import { ResultsDashboard } from '@/components/ResultsDashboard';
import { DealConversation } from '@/components/DealConversation';
import { SettingsPanel } from '@/components/SettingsPanel';
import { AccountMenu } from '@/components/AccountMenu';
import { MyDealsPanel } from '@/components/MyDealsPanel';
import { PaywallModal } from '@/components/PaywallModal';
import { TobyMascot } from '@/components/TobyMascot';
import { searchDealsLive, SearchLimitError } from '@/utils/search';
import { getSupabaseClient } from '@/utils/supabase';
import { loadSettings } from '@/utils/storage';
import { hasActivePass, claimLicenseForSession, redeemLicenseKey } from '@/utils/unlock';
import { clearPendingBillingAction, consumePendingBillingAction, getPendingBillingStorage, savePendingBillingAction } from '@/utils/pending-billing';
import type { SearchResult, PaywallTrigger, UserSettings } from '@/types';

export default function App() {
  const [settings, setSettings] = useState<UserSettings>(() => {
    const saved = loadSettings();
    const sharedZip = typeof window === 'undefined' ? '' : new URLSearchParams(window.location.search).get('zip')?.trim() ?? '';
    return sharedZip ? { ...saved, zipCode: sharedZip } : saved;
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSavedNotice, setSettingsSavedNotice] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [resultOwnerId, setResultOwnerId] = useState<string | null>(null);
  const [resultRestored, setResultRestored] = useState(false);
  const [paywallTrigger, setPaywallTrigger] = useState<PaywallTrigger | null>(null);
  const [pendingTrigger, setPendingTrigger] = useState<PaywallTrigger | null>(null);
  const [unlocked, setUnlocked] = useState(() => hasActivePass());
  const [error, setError] = useState<string | null>(null);
  const [quota, setQuota] = useState<{ plan: 'free' | 'plus'; limit: number; used: number; remaining: number; periodType?: string; unlimited?: boolean } | null>(null);
  const refreshQuota = useCallback(async () => {
    const client = getSupabaseClient();
    if (!client) { setQuota(null); return; }
    const { data: sessionData } = await client.auth.getSession();
    if (!sessionData.session) { setQuota(null); return; }
    const { data, error: quotaError } = await client.rpc('get_my_quota');
    if (!quotaError && data && typeof data.remaining === 'number') setQuota(data);
  }, []);
  useEffect(() => {
    const client = getSupabaseClient();
    if (!client) { setResultOwnerId(null); setResult(null); setResultRestored(true); return; }
    let alive = true;
    void client.auth.getSession().then(({ data }) => {
      if (alive) setResultOwnerId(data.session?.user.id ?? null);
    });
    const { data } = client.auth.onAuthStateChange((_event, session) => {
      if (!alive) return;
      const nextId = session?.user.id ?? null;
      setResultOwnerId(current => {
        if (current !== nextId) {
          setResult(null);
          setResultRestored(false);
        }
        return nextId;
      });
    });
    return () => { alive = false; data.subscription.unsubscribe(); };
  }, []);

  useEffect(() => {
    if (!resultOwnerId) { setResult(null); setResultRestored(true); return; }
    try {
      const raw = window.localStorage.getItem(`toby_last_search_result_v1:${resultOwnerId}`);
      if (raw) {
        const parsed = JSON.parse(raw) as SearchResult;
        setResult(parsed && typeof parsed.query === 'string' && Array.isArray(parsed.deals) ? parsed : null);
      } else {
        setResult(null);
      }
    } catch { setResult(null); }
    setResultRestored(true);
  }, [resultOwnerId]);

  useEffect(() => {
    if (!resultRestored || !resultOwnerId) return;
    try {
      const key = `toby_last_search_result_v1:${resultOwnerId}`;
      if (result) window.localStorage.setItem(key, JSON.stringify(result));
      else window.localStorage.removeItem(key);
    } catch {
      // Keep the current screen usable if browser storage is unavailable.
    }
  }, [result, resultOwnerId, resultRestored]);

  useEffect(() => {
    void refreshQuota();
    const client = getSupabaseClient();
    if (!client) return;
    const { data } = client.auth.onAuthStateChange(() => { void refreshQuota(); });
    return () => data.subscription.unsubscribe();
  }, [refreshQuota]);

  const triggerNonce = useRef(0);
  const sharedQueryRan = useRef(false);

  // A shared link carries ?q= (and ?zip=) so the recipient lands on the same report.
  const [sharedQuery] = useState(() => {
    if (typeof window === 'undefined') return '';
    return new URLSearchParams(window.location.search).get('q')?.trim() ?? '';
  });

  // A buyer returning from Stripe lands on ?session_id=cs_... . Swap that for
  // the key the webhook already issued, redeem it, and show it once so it can
  // be saved. Runs at most once per page load.
  const [claimNotice, setClaimNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const claimRan = useRef(false);

  // Restore paid status after sign-in and resume the action that led to checkout.
  useEffect(() => {
    let alive = true;
    const client = getSupabaseClient();
    if (!client) return;
    const params = new URLSearchParams(window.location.search);
    const billingStatus = params.get('billing');
    const billingSuccess = billingStatus === 'success';
    const cleanBillingParam = () => {
      const cleaned = new URL(window.location.href);
      cleaned.searchParams.delete('billing');
      window.history.replaceState({}, '', cleaned.toString());
    };

    if (billingStatus === 'cancelled') {
      clearPendingBillingAction(getPendingBillingStorage());
      cleanBillingParam();
    }

    void (async () => {
      const attempts = billingSuccess ? 8 : 1;
      for (let attempt = 0; attempt < attempts && alive; attempt += 1) {
        const { data: sessionData } = await client.auth.getSession();
        if (sessionData.session) {
          const { data: quota } = await client.rpc('get_my_quota');
          if (quota?.plan === 'plus') {
            if (alive) {
              setUnlocked(true);
              if (billingSuccess) {
                const pending = consumePendingBillingAction(
                  getPendingBillingStorage(),
                  sessionData.session.user.id,
                );
                if (pending) {
                  setResult(pending.result);
                  triggerNonce.current += 1;
                  setPendingTrigger({ ...pending.trigger, nonce: triggerNonce.current });
                }
                cleanBillingParam();
              }
            }
            return;
          }
        }
        if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, 1500));
      }

      // Keep ?billing=success and the pending action intact so a refresh can
      // retry if Stripe's webhook is still being processed.
      if (billingSuccess && alive) {
        setError('Your payment is still processing. Refresh Toby in a moment; your requested action will resume once access is confirmed.');
      }
    })();
    return () => { alive = false; };
  }, []);
  useEffect(() => {
    let alive = true;
    const client = getSupabaseClient();
    if (!client) return;
    const params = new URLSearchParams(window.location.search);
    const billingSuccess = params.get('billing') === 'success';
    if (params.has('billing')) {
      const cleaned = new URL(window.location.href);
      cleaned.searchParams.delete('billing');
      window.history.replaceState({}, '', cleaned.toString());
    }

    void (async () => {
      const attempts = billingSuccess ? 8 : 1;
      for (let attempt = 0; attempt < attempts && alive; attempt += 1) {
        const { data: sessionData } = await client.auth.getSession();
        if (sessionData.session) {
          const { data: quota } = await client.rpc('get_my_quota');
          if (quota?.plan === 'plus') {
            if (alive) setUnlocked(true);
            return;
          }
        }
        if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, 1500));
      }
    })();
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (claimRan.current || typeof window === 'undefined') return;

    const sessionId = new URLSearchParams(window.location.search).get('session_id')?.trim() ?? '';
    if (!sessionId) return;
    claimRan.current = true;

    // The session id is single-use; keep it out of the address bar and history.
    const cleaned = new URL(window.location.href);
    cleaned.searchParams.delete('session_id');
    window.history.replaceState({}, '', cleaned.toString());

    void (async () => {
      try {
        const licenseKey = await claimLicenseForSession(sessionId);
        await redeemLicenseKey(licenseKey);
        setUnlocked(true);
        setClaimNotice({
          tone: 'ok',
          text: `Payment received. Your license key is ${licenseKey} — save it somewhere safe so you can restore your Lifetime Pass on another device.`,
        });
      } catch (err) {
        setClaimNotice({
          tone: 'error',
          text:
            err instanceof Error
              ? err.message
              : 'We could not retrieve your license key yet. Please refresh in a moment.',
        });
      }
    })();
  }, []);

  const handleSearch = useCallback(
    async (query: string, speakReply = false) => {
      setIsLoading(true);
      setError(null);
      setSettingsSavedNotice(false);
      try {
        const data = await searchDealsLive(query, settings);
        setResult(data);
        if (speakReply && 'speechSynthesis' in window) {
          const topDeals = data.deals.slice(0, 2).map(deal =>
            `${deal.businessName}. ${deal.description}`
          ).join('. ');
          const spokenReply = data.conversational
            ? data.summary
            : data.deals.length
              ? `I found ${data.deals.length} deals for ${query}. ${data.summary} ${topDeals}`
              : `I searched for ${query}. ${data.summary}`;
          window.speechSynthesis.cancel();
          const utterance = new SpeechSynthesisUtterance(spokenReply.slice(0, 1200));
          utterance.rate = 0.96;
          utterance.pitch = 1;
          window.speechSynthesis.speak(utterance);
        }
        await refreshQuota();
      } catch (err) {
        if (err instanceof SearchLimitError) {
          setError(null);
          triggerNonce.current += 1;
          setPaywallTrigger({ type: 'search', dealId: '', nonce: triggerNonce.current });
        } else {
          setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
        }
      } finally {
        setIsLoading(false);
      }
    },
    [settings, refreshQuota],
  );

  useEffect(() => {
    if (sharedQueryRan.current || !sharedQuery || result) return;
    sharedQueryRan.current = true;
    void handleSearch(sharedQuery);
  }, [sharedQuery, handleSearch, result]);

  const handleNewSearch = () => {
    setSettingsSavedNotice(false);
    setResult(null);
    setError(null);
  };

  const handleSettingsSaved = (newSettings: UserSettings) => {
    setSettings(newSettings);
    setSettingsSavedNotice(true);
  };

  const requestPaywall = (trigger: PaywallTrigger) => {
    triggerNonce.current += 1;
    setPaywallTrigger({ ...trigger, nonce: triggerNonce.current });
  };

  const handleCheckoutStart = useCallback((trigger: PaywallTrigger, userId: string) => {
    savePendingBillingAction(getPendingBillingStorage(), userId, result, trigger);
  }, [result]);

  // The paywall only closes once a license key has been verified; the action the
  // visitor was attempting then runs automatically on the originating card.
  const handleUnlocked = (trigger: PaywallTrigger) => {
    setUnlocked(true);
    setPaywallTrigger(null);
    setPendingTrigger(trigger.type === 'search' ? null : trigger);
  };

  const showHero = !result && !isLoading && !error;

  return (
    <div className="min-h-screen bg-slate-950 bg-grid relative">
      {/* Header */}
      <header className="sticky top-0 z-40 glass border-b border-slate-800/50">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <TobyMascot size={36} className="flex-shrink-0" />
            <span className="text-lg font-bold text-white">Toby</span>
            <span className="hidden sm:inline text-xs text-slate-400 ml-1">Digs Deals for You</span>
            {unlocked && (
              <span className="hidden sm:inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 rounded-full px-2 py-0.5 ml-1">
                <BadgeCheck className="w-3 h-3" />
                Paid Access
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {quota && quota.plan === 'free' && !quota.unlimited && (
              <button
                type="button"
                onClick={() => requestPaywall({ type: 'upgrade', dealId: '' })}
                className="rounded-lg bg-emerald-500 px-3 py-2 text-sm font-bold text-slate-950 transition-colors hover:bg-emerald-400"
              >
                Upgrade
              </button>
            )}
            <AccountMenu onSearchSettings={() => setSettingsOpen(true)} />
          </div>
        </div>
      </header>

      {/* Main content */}
      <main className="max-w-5xl mx-auto px-4 sm:px-6 py-8">
        {/* Post-checkout result: the key the webhook issued for this session */}
        {claimNotice && (
          <div
            className={`mb-6 rounded-xl border p-4 text-sm leading-relaxed ${
              claimNotice.tone === 'ok'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
            }`}
          >
            <div className="flex items-start gap-3">
              <div className="flex-1 break-words">{claimNotice.text}</div>
              <button
                onClick={() => setClaimNotice(null)}
                className="text-xs opacity-70 hover:opacity-100 transition-opacity px-2 py-1"
                aria-label="Dismiss"
              >
                ✕
              </button>
            </div>
          </div>
        )}

        {settingsSavedNotice && (
          <div role="status" aria-live="polite" className="mx-auto mb-4 flex max-w-3xl items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
            <span>Your savings preferences have been saved.</span>
            <button type="button" aria-label="Dismiss save confirmation" onClick={() => setSettingsSavedNotice(false)} className="rounded px-2 py-1 text-emerald-200 hover:bg-emerald-500/20">Dismiss</button>
          </div>
        )}

        {/* Search bar — always visible */}
        <div className="mb-6">
          <div className="max-w-3xl mx-auto mb-3 flex items-center justify-between gap-3 rounded-xl border border-slate-700/70 bg-slate-900/70 px-4 py-2.5 text-sm" aria-live="polite">
            <span className="text-slate-300 font-medium">Searches remaining</span>
            {quota ? quota.unlimited ? <span className="font-semibold text-emerald-300">{quota.used} searches used · Unlimited access</span> : <span className={quota.remaining === 0 ? 'font-semibold text-amber-300' : 'font-semibold text-emerald-300'}>{quota.used} used · {quota.remaining} of {quota.limit} {quota.periodType === 'lifetime' ? 'free searches left' : 'searches remaining this month'}</span> : <span className="text-slate-500">Checking…</span>}
          </div>
          <SearchBar onSearch={handleSearch} isLoading={isLoading} initialValue={result?.query ?? sharedQuery} />
        </div>

        {/* Loading state */}
        {isLoading && (
          <div className="flex flex-col items-center justify-center py-16 animate-fade-in">
            <TobyMascot size={120} digging className="mb-6" />
            <h2 className="text-xl font-bold text-white mb-2">Toby is on the case...</h2>
            <p className="text-sm text-slate-400">Digging through coupons, local deals, rebates, and savings strategies</p>
            <div className="flex gap-2 mt-6">
              {['Coupons', 'Local Deals', 'Rebates', 'Strategies'].map((label, i) => (
                <div
                  key={label}
                  className="text-xs bg-slate-800/60 border border-slate-700 rounded-full px-3 py-1.5 text-slate-400"
                  style={{
                    animation: `toby-float-in 0.4s ease-out ${i * 0.15}s both`,
                  }}
                >
                  {label}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Error state */}
        {error && !isLoading && (
          <div className="w-full max-w-3xl mx-auto mt-8 animate-slide-up">
            <div className="bg-slate-900/80 border border-red-500/30 rounded-2xl p-6 text-center">
              <div className="flex justify-center mb-4">
                <div className="w-14 h-14 rounded-2xl bg-red-500/10 border border-red-500/30 flex items-center justify-center">
                  <AlertCircle className="w-7 h-7 text-red-400" />
                </div>
              </div>
              <h2 className="text-lg font-bold text-white mb-2">Search Hit a Snag</h2>
              <p className="text-sm text-slate-400 leading-relaxed max-w-md mx-auto mb-6">
                {error}
              </p>
              <button
                onClick={handleNewSearch}
                className="inline-flex items-center gap-2 bg-emerald-500 hover:bg-emerald-400 text-slate-900 font-semibold text-sm px-5 py-2.5 rounded-xl transition-all active:scale-95"
              >
                <RotateCcw className="w-4 h-4" />
                Try Again
              </button>
            </div>
          </div>
        )}

        {/* Results */}
        {result && !isLoading && !error && (
          result.conversational ? (
            <div className="mx-auto mt-8 flex max-w-2xl items-center gap-4 rounded-2xl border border-emerald-500/20 bg-slate-900/80 p-6" role="status" aria-live="polite">
              <TobyMascot size={76} className="flex-shrink-0" />
              <p className="text-base leading-relaxed text-slate-100">{result.summary}</p>
            </div>
          ) : (
            <>
              <ResultsDashboard result={result} zipCode={settings.zipCode} onPaywall={requestPaywall} unlocked={unlocked} pendingTrigger={pendingTrigger} onActionComplete={() => setPendingTrigger(null)} onNewSearch={handleNewSearch} />
            </>
          )
        )}

        {/* Hero / welcome screen */}
        {showHero && (
          <>
          <MyDealsPanel onSearch={handleSearch} />
          <div className="flex flex-col items-center text-center pt-8 sm:pt-12 animate-fade-in">
            <TobyMascot size={180} className="mb-6" />
            <h1 className="text-3xl sm:text-4xl font-bold text-white mb-3 max-w-2xl">
              Stop overpaying. Let Toby dig up deals on anything.
            </h1>
            <p className="text-slate-400 text-base sm:text-lg max-w-xl mb-8 leading-relaxed">
              Tell Toby what you're shopping for. He digs through coupons, local deals, rebates,
              and savings strategies to help you find a better price.
            </p>

            {/* Pillar cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 w-full max-w-4xl mt-4">
              {[
                { icon: '🏷️', title: 'Coupons & Cash-Back', desc: 'Active promo codes and cash-back offers' },
                { icon: '📍', title: 'Local Deals', desc: 'In-store specials near your ZIP code' },
                { icon: '📈', title: 'Rebates & Rewards', desc: 'Manufacturer rebates and loyalty bonuses' },
                { icon: '💡', title: 'Savings Strategies', desc: 'Price matching, negotiation, and timing tips' },
              ].map((pillar, i) => (
                <div
                  key={pillar.title}
                  className="bg-slate-900/60 border border-slate-800 rounded-xl p-4 text-left hover:border-emerald-500/30 transition-colors"
                  style={{
                    animation: `toby-float-in 0.4s ease-out ${i * 0.1}s both`,
                  }}
                >
                  <div className="text-2xl mb-2">{pillar.icon}</div>
                  <h3 className="text-white font-semibold text-sm mb-1">{pillar.title}</h3>
                  <p className="text-xs text-slate-400 leading-relaxed">{pillar.desc}</p>
                </div>
              ))}
            </div>

            {/* Settings hint */}
            {!settings.zipCode && (
              <button
                onClick={() => setSettingsOpen(true)}
                className="mt-8 flex items-center gap-2 text-sm text-slate-400 hover:text-emerald-400 transition-colors"
              >
                <SettingsIcon className="w-4 h-4" />
                Set your ZIP code and favorite stores for better local deals
              </button>
            )}
          </div>
          </>
        )}

        {!isLoading && !error && (
          <DealConversation result={result ?? undefined} enabled={import.meta.env.VITE_TOBY_CHAT_ENABLED === 'true'} onSearchResult={nextResult => { setResult(nextResult); void refreshQuota(); }} />
        )}
      </main>

      {/* Footer */}
      <footer className="max-w-5xl mx-auto px-4 sm:px-6 py-8 border-t border-slate-800/50 mt-8">
        <p className="text-xs text-slate-600 text-center leading-relaxed">
          Toby searches the web in real time and cannot guarantee that deals are still active or that savings amounts are accurate.
          Always verify offers directly with the merchant before purchasing.
        </p>
        <div className="mt-3 flex justify-center gap-4 text-xs text-slate-500">
          <a href="/privacy" className="hover:text-emerald-400">Privacy Policy</a>
          <a href="/terms" className="hover:text-emerald-400">Terms of Service</a>
          <a href="mailto:tobydigsdeals@gmail.com" className="hover:text-emerald-400">Contact</a>
        </div>
      </footer>

      {/* Modals */}
      <SettingsPanel
        open={settingsOpen}
        settings={settings}
        onClose={() => setSettingsOpen(false)}
        onSaved={handleSettingsSaved}
      />
      <PaywallModal
        trigger={paywallTrigger}
        quota={quota}
        onClose={() => setPaywallTrigger(null)}
        onUnlocked={handleUnlocked}
        onCheckoutStart={handleCheckoutStart}
      />
      
    </div>
  );
}
