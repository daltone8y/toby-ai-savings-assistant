import { useCallback, useEffect, useRef, useState } from 'react';
import {
  QrCode,
  Mail,
  Lock,
  MapPin,
  DollarSign,
  TrendingUp,
  Tag,
  Zap,
  Lightbulb,
  ExternalLink,
  ShieldCheck,
  ShieldAlert,
  ShieldQuestion,
  Store,
  Calendar,
  LoaderCircle,
  AlertCircle,
  Users,
} from 'lucide-react';
import QRCode from 'qrcode';
import type { Deal, PaywallTrigger, Confidence, LocationLabel, VerificationLabel } from '@/types';
import { fetchPromoCode } from '@/utils/unlock';
import { isTobyPlusRequiredError } from '@/utils/unlock-errors';
import { getSupabaseClient } from '@/utils/supabase';

const PILLAR_ICONS: Record<string, typeof Tag> = {
  A: Tag,
  B: MapPin,
  C: TrendingUp,
  D: Lightbulb,
};

const PILLAR_COLORS: Record<string, string> = {
  A: 'from-blue-500/20 to-blue-600/5 border-blue-500/30',
  B: 'from-emerald-500/20 to-emerald-600/5 border-emerald-500/30',
  C: 'from-amber-500/20 to-amber-600/5 border-amber-500/30',
  D: 'from-slate-500/20 to-slate-600/5 border-slate-500/30',
};

const CONFIDENCE_STYLES: Record<Confidence, { label: string; icon: typeof ShieldCheck; className: string }> = {
  high: { label: 'Specific savings found', icon: ShieldCheck, className: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30' },
  medium: { label: 'Offer found — savings vary', icon: ShieldAlert, className: 'text-amber-400 bg-amber-500/10 border-amber-500/30' },
  low: { label: 'Savings not confirmed', icon: ShieldQuestion, className: 'text-orange-400 bg-orange-500/10 border-orange-500/30' },
};

const LOCATION_STYLES: Record<LocationLabel, { label: string; icon: typeof MapPin; className: string }> = {
  local: { label: 'Local', icon: MapPin, className: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30' },
  national: { label: 'National', icon: Tag, className: 'text-blue-400 bg-blue-500/10 border-blue-500/30' },
  'store-specific': { label: 'Store-Specific', icon: Store, className: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30' },
  unverified: { label: 'Location Not Verified', icon: ShieldQuestion, className: 'text-slate-400 bg-slate-500/10 border-slate-500/30' },
  'outside-area': { label: 'Outside Your Area', icon: MapPin, className: 'text-orange-400 bg-orange-500/10 border-orange-500/30' },
};

const VERIFICATION_STYLES: Record<VerificationLabel, { label: string; icon: typeof ShieldCheck; className: string }> = {
  verified: { label: 'Verified by source', icon: ShieldCheck, className: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30' },
  'partially-verified': { label: 'Partially verified', icon: ShieldAlert, className: 'text-amber-400 bg-amber-500/10 border-amber-500/30' },
  unverified: { label: 'Not fully verified', icon: ShieldQuestion, className: 'text-orange-400 bg-orange-500/10 border-orange-500/30' },
};

interface DealCardProps {
  deal: Deal;
  /** True for the single highest-savings deal across the whole result set. */
  isTopDeal: boolean;
  /** True once the visitor holds an active lifetime pass. */
  unlocked: boolean;
  /** Trigger that was just unlocked, so its action can run automatically. */
  pendingTrigger: PaywallTrigger | null;
  onPaywall: (trigger: PaywallTrigger) => void;
  /** Clears the pending trigger once the unlocked action has run. */
  onActionComplete: () => void;
}

function buildEmailHref(deal: Deal, promoCode: string | null): string {
  const body = [
    `${deal.businessName} (${deal.pillarLabel})`,
    '',
    deal.description,
    deal.estimatedSavings != null
      ? `Estimated savings: $${deal.estimatedSavings.toFixed(2)} (verify with the merchant)`
      : '',
    promoCode ? `Promo code: ${promoCode}` : '',
    deal.expirationDate ? `Expiration: ${deal.expirationDate}` : '',
    '',
    'How to redeem:',
    ...deal.steps.map((step, index) => `${index + 1}. ${step}`),
    '',
    `Deal link: ${deal.destinationUrl}`,
    '',
    'Found with Toby. Always verify the offer is still active before purchasing.',
  ]
    .filter((line) => line !== '')
    .join('\n');

  return `mailto:?subject=${encodeURIComponent(`Toby found: ${deal.businessName}`)}&body=${encodeURIComponent(body)}`;
}

export function DealCard({
  deal,
  isTopDeal,
  unlocked,
  pendingTrigger,
  onPaywall,
  onActionComplete,
}: DealCardProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [showQR, setShowQR] = useState(false);
  const [showSteps, setShowSteps] = useState(false);
  const [promoCode, setPromoCode] = useState<string | null>(null);
  const [promoBusy, setPromoBusy] = useState(false);
  const [emailSent, setEmailSent] = useState(false);
  const [generatingQR, setGeneratingQR] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareFriends, setShareFriends] = useState<Array<{ member_id: string; username: string; display_name: string }>>([]);
  const [shareRecipient, setShareRecipient] = useState('');
  const [shareBusy, setShareBusy] = useState(false);
  const [shareMessage, setShareMessage] = useState<string | null>(null);
  const handledTrigger = useRef<string | null>(null);

  const PillarIcon = PILLAR_ICONS[deal.pillar] ?? Zap;
  const hasSavingsAmount = deal.estimatedSavings != null && deal.estimatedSavings > 0;
  const conf = CONFIDENCE_STYLES[deal.savingsConfidence];
  const ConfIcon = conf.icon;
  const loc = LOCATION_STYLES[deal.locationLabel];
  const LocIcon = loc.icon;
  const verif = VERIFICATION_STYLES[deal.verificationLabel];
  const VerifIcon = verif.icon;
  const isExpired = deal.expirationDate?.includes('may be expired');

  const fulfillAction = useCallback(
    async (type: PaywallTrigger['type']) => {
      setActionError(null);

      if (type === 'qr') {
        if (qrDataUrl) {
          setShowQR(true);
          return;
        }
        setGeneratingQR(true);
        try {
          const dataUrl = await QRCode.toDataURL(deal.destinationUrl, {
            width: 256,
            margin: 2,
            color: { dark: '#0f172a', light: '#ffffff' },
          });
          setQrDataUrl(dataUrl);
          setShowQR(true);
        } catch {
          setActionError('Could not generate the QR code. Please try again.');
        } finally {
          setGeneratingQR(false);
        }
        return;
      }

      if (type === 'promo') {
        if (promoCode) return;
        if (!deal.promoRef) {
          setActionError('No promo code was found for this deal — use the deal link instead.');
          return;
        }
        setPromoBusy(true);
        try {
          setPromoCode(await fetchPromoCode(deal.promoRef));
        } catch (err) {
          if (isTobyPlusRequiredError(err)) {
            onPaywall({ type: 'promo', dealId: deal.id });
            return;
          }
          setActionError(err instanceof Error ? err.message : 'Could not reveal the promo code.');
        } finally {
          setPromoBusy(false);
        }
        return;
      }

      window.location.href = buildEmailHref(deal, promoCode);
      setEmailSent(true);
    },
    [deal, qrDataUrl, promoCode, onPaywall],
  );

  // Run the action the visitor was attempting as soon as unlocking succeeds.
  useEffect(() => {
    if (!unlocked || !pendingTrigger || pendingTrigger.dealId !== deal.id) return;
    const key = `${pendingTrigger.type}:${pendingTrigger.dealId}:${pendingTrigger.nonce ?? 0}`;
    if (handledTrigger.current === key) return;
    handledTrigger.current = key;
    void fulfillAction(pendingTrigger.type).finally(onActionComplete);
  }, [unlocked, pendingTrigger, deal.id, fulfillAction, onActionComplete]);

  const requestOrRun = (type: PaywallTrigger['type']) => {
    // Free search credits include revealing promo codes from those searches.
    // The edge function validates the signed-in user's monthly quota.
    if (type === 'promo') {
      void fulfillAction(type);
      return;
    }
    if (!unlocked) {
      onPaywall({ type, dealId: deal.id });
      return;
    }
    void fulfillAction(type);
  };

  const handleGenerateQR = () => {
    if (qrDataUrl) {
      setShowQR((value) => !value);
      return;
    }
    requestOrRun('qr');
  };

  const handleRevealPromo = () => {
    if (promoCode) return;
    requestOrRun('promo');
  };

  const openShare = async () => {
    const client = getSupabaseClient();
    if (!client) { setActionError('Account services are unavailable.'); return; }
    setShareOpen(true); setShareMessage(null); setActionError(null); setShareBusy(true);
    const { data, error } = await client.rpc('list_toby_connections');
    if (error) setActionError(error.message);
    else setShareFriends((data ?? []).filter((item: { status: string }) => item.status === 'accepted'));
    setShareBusy(false);
  };

  const shareWithFriend = async () => {
    const client = getSupabaseClient();
    if (!client || !shareRecipient) return;
    setShareBusy(true); setShareMessage(null); setActionError(null);
    try {
      const { data: auth } = await client.auth.getUser();
      if (!auth.user) throw new Error('Please sign in to share a deal.');
      const safeSnapshot = {
        businessName: deal.businessName, merchant: deal.merchant ?? null,
        description: deal.description, estimatedSavings: deal.estimatedSavings ?? null,
        destinationUrl: deal.destinationUrl, sourceUrl: deal.sourceUrl,
        sourceName: deal.sourceName, expirationDate: deal.expirationDate ?? null,
        offerType: deal.offerType ?? null, locationNote: deal.locationNote,
        sharedAt: new Date().toISOString(),
      };
      const { error } = await client.from('toby_deal_shares').insert({
        sender_id: auth.user.id, recipient_id: shareRecipient, deal_snapshot: safeSnapshot,
      });
      if (error) throw error;
      setShareMessage('Deal shared with your Toby friend.');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not share this deal.');
    } finally { setShareBusy(false); }
  };

  const handleEmailDeal = () => {
    if (emailSent) {
      setEmailSent(false);
      return;
    }
    requestOrRun('email');
  };

  return (
    <div
      className={`relative rounded-2xl border bg-gradient-to-br ${PILLAR_COLORS[deal.pillar]} bg-slate-900/80 overflow-hidden transition-all duration-300 hover:scale-[1.01] ${isTopDeal ? 'ring-2 ring-emerald-500/50' : ''}`}
    >
      {isTopDeal && (
        <div className="absolute top-0 right-0 bg-emerald-500 text-slate-900 text-xs font-bold px-3 py-1 rounded-bl-lg">
          TOP SAVINGS
        </div>
      )}

      <div className="p-5">
        {/* Header */}
        <div className="flex items-start gap-3 mb-3">
          <div className="flex-shrink-0 w-10 h-10 rounded-xl bg-slate-800/80 flex items-center justify-center">
            <PillarIcon className="w-5 h-5 text-emerald-400" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 text-xs text-slate-400 mb-1">
              <span className="font-medium text-emerald-400">{deal.pillarLabel}</span>
              {deal.offerType && (
                <span className="flex items-center gap-1">
                  <span className="text-slate-600">•</span>
                  <span>{deal.offerType}</span>
                </span>
              )}
            </div>
            <h3 className="text-white font-semibold text-base sm:text-lg leading-tight">
              {deal.businessName}
            </h3>
            {/* Source link */}
            <a
              href={deal.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-emerald-400 transition-colors mt-1"
            >
              <ExternalLink className="w-3 h-3" />
              {deal.sourceName}
            </a>
          </div>
        </div>

        {/* Merchant badge */}
        {deal.merchant && (
          <div className="inline-flex items-center gap-1.5 text-xs text-slate-400 bg-slate-800/60 border border-slate-700 rounded-full px-2.5 py-1 mb-3">
            <Store className="w-3.5 h-3.5" />
            {deal.merchant}
          </div>
        )}

        {/* Savings amount — only show when we have a real number */}
        {hasSavingsAmount && (
          <div className="flex items-baseline gap-2 mb-3">
            <span className="text-xs text-slate-400 uppercase tracking-wider">Estimated savings</span>
            <span className="text-2xl sm:text-3xl font-bold text-emerald-400">
              ${deal.estimatedSavings!.toFixed(2)}
            </span>
          </div>
        )}

        {/* Location and verification badges — side by side on desktop */}
        <div className="flex flex-wrap gap-2 mb-3">
          {/* Location badge */}
          <div className={`inline-flex items-center gap-1.5 text-xs font-medium border rounded-full px-2.5 py-1 ${loc.className}`}>
            <LocIcon className="w-3.5 h-3.5" />
            {loc.label}
          </div>
          {/* Verification badge */}
          <div className={`inline-flex items-center gap-1.5 text-xs font-medium border rounded-full px-2.5 py-1 ${verif.className}`}>
            <VerifIcon className="w-3.5 h-3.5" />
            {verif.label}
          </div>
          {/* Confidence badge */}
          <div className={`inline-flex items-center gap-1.5 text-xs font-medium border rounded-full px-2.5 py-1 ${conf.className}`}>
            <ConfIcon className="w-3.5 h-3.5" />
            {conf.label}
          </div>
          {/* Expiration date */}
          {deal.expirationDate && (
            <div className={`inline-flex items-center gap-1.5 text-xs font-medium border rounded-full px-2.5 py-1 ${
              isExpired
                ? 'text-red-400 bg-red-500/10 border-red-500/30'
                : 'text-slate-400 bg-slate-500/10 border-slate-500/30'
            }`}>
              <Calendar className="w-3.5 h-3.5" />
              {isExpired ? 'Expired' : `Expires ${deal.expirationDate}`}
            </div>
          )}
        </div>

        {(deal.mapsUrl || deal.websiteUrl || deal.menuUrl || deal.reservationUrl) && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 mb-3">
            {deal.mapsUrl && (
              <a href={deal.mapsUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400 hover:text-emerald-300">
                <MapPin className="w-3.5 h-3.5" />
                Get Directions{deal.distance ? ` · ${deal.distance}` : ''}
              </a>
            )}
            {deal.websiteUrl && (
              <a href={deal.websiteUrl} target="_blank" rel="noopener noreferrer" className="text-xs font-medium text-emerald-400 hover:text-emerald-300">Website</a>
            )}
            {deal.menuUrl && (
              <a href={deal.menuUrl} target="_blank" rel="noopener noreferrer" className="text-xs font-medium text-emerald-400 hover:text-emerald-300">Menu</a>
            )}
            {deal.reservationUrl && (
              <a href={deal.reservationUrl} target="_blank" rel="noopener noreferrer" className="text-xs font-medium text-emerald-400 hover:text-emerald-300">Reserve</a>
            )}
          </div>
        )}

        {/* Location note */}
        <p className="text-xs text-slate-400 italic mb-2 leading-relaxed">
          {deal.locationNote}
        </p>

        {/* Verification note */}
        <p className="text-xs text-slate-400 italic mb-3 leading-relaxed">
          {deal.verificationNote}
        </p>

        {/* Savings note */}
        {deal.savingsNote && (
          <p className="text-xs text-slate-500 italic mb-3 leading-relaxed">
            {deal.savingsNote}
          </p>
        )}

        {/* Description */}
        <p className="text-sm text-slate-300 leading-relaxed mb-4">{deal.description}</p>

        {/* Conditions Toby extracted from the offer page */}
        {deal.offerDetails && deal.offerDetails.length > 0 && (
          <div className="mb-4 rounded-lg border border-slate-700 bg-slate-950/40 p-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-emerald-400 mb-2">Offer details Toby found</p>
            <ul className="space-y-1.5">
              {deal.offerDetails.map((detail, index) => (
                <li key={`${index}-${detail}`} className="text-xs text-slate-300 leading-relaxed">• {detail}</li>
              ))}
            </ul>
          </div>
        )}

        {/* Promo code — the real code never reaches the browser until unlocked */}
        {(deal.hasPromo || promoCode) && (
          <div className="mb-4">
            <div className="flex items-center gap-2 bg-slate-950/60 border border-dashed border-slate-700 rounded-lg p-3">
              <span className="text-xs text-slate-500 font-medium">CODE:</span>
              {promoCode ? (
                <span className="font-mono text-base font-bold text-emerald-400 tracking-wider">
                  {promoCode}
                </span>
              ) : (
                <>
                  <span
                    aria-hidden="true"
                    className="font-mono text-base font-bold text-slate-600 tracking-wider select-none"
                  >
                    ••••••
                  </span>
                  <button
                    onClick={handleRevealPromo}
                    disabled={promoBusy}
                    className="ml-auto flex items-center gap-1.5 text-xs font-medium text-emerald-400 hover:text-emerald-300 disabled:opacity-60 transition-colors"
                  >
                    {promoBusy ? (
                      <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Lock className="w-3.5 h-3.5" />
                    )}
                    {promoBusy ? 'Revealing…' : 'Reveal Code'}
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        {actionError && (
          <div className="flex items-start gap-2 mb-3 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">
            <AlertCircle className="w-4 h-4 text-red-400 flex-shrink-0 mt-0.5" />
            <p className="text-xs text-red-300 leading-relaxed">{actionError}</p>
          </div>
        )}

        {/* Steps toggle */}
        <button
          onClick={() => setShowSteps(!showSteps)}
          className="text-sm text-slate-400 hover:text-emerald-400 transition-colors mb-3 flex items-center gap-1.5"
        >
          <DollarSign className="w-4 h-4" />
          {showSteps ? 'Hide' : 'Show'} step-by-step instructions
        </button>

        {showSteps && (
          <ol className="space-y-2 mb-4 animate-slide-up">
            {deal.steps.map((step, i) => (
              <li key={i} className="flex gap-3 text-sm text-slate-300">
                <span className="flex-shrink-0 w-5 h-5 rounded-full bg-emerald-500/20 text-emerald-400 text-xs font-bold flex items-center justify-center">
                  {i + 1}
                </span>
                <span className="leading-relaxed">{step}</span>
              </li>
            ))}
            <li className="flex gap-3 text-sm text-slate-400 italic">
              <span className="flex-shrink-0 w-5 h-5 rounded-full bg-orange-500/20 text-orange-400 text-xs font-bold flex items-center justify-center">
                !
              </span>
              <span className="leading-relaxed">
                Always verify the offer is still active and check the final price before purchasing.
              </span>
            </li>
          </ol>
        )}

        {/* QR Code display */}
        {showQR && qrDataUrl && (
          <div className="mb-4 p-4 bg-white rounded-xl flex flex-col items-center gap-2 animate-scale-in">
            <img src={qrDataUrl} alt="QR code for deal link" className="w-48 h-48" />
            <p className="text-xs text-slate-600 text-center">Scan to open this offer. Any promo code or eligibility steps may still apply.</p>
            <p className="text-xs text-slate-600 text-center">
              Scan this at the register with your phone camera
            </p>
          </div>
        )}

        {generatingQR && (
          <div className="mb-4 p-4 bg-slate-800 rounded-xl flex items-center justify-center gap-2 text-sm text-slate-400">
            <div className="w-4 h-4 border-2 border-emerald-500/30 border-t-emerald-400 rounded-full animate-spin" />
            Generating QR code...
          </div>
        )}

        <div className="mb-3">
          <button type="button" onClick={()=>void openShare()} className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:border-emerald-500/50"><Users className="h-4 w-4 text-emerald-400"/>Share with Toby friend</button>
          {shareOpen && <div className="mt-3 space-y-2 rounded-xl border border-slate-700 bg-slate-950/70 p-3">
            <div className="flex items-center justify-between"><p className="text-sm font-semibold text-white">Send this deal</p><button type="button" onClick={()=>setShareOpen(false)} className="text-xs text-slate-400 hover:text-white">Close</button></div>
            {shareBusy && <p className="text-xs text-slate-400">Loading friends…</p>}
            {!shareBusy && shareFriends.length===0 && <p className="text-xs text-slate-400">Add a Toby friend first, then you can share deals here.</p>}
            {shareFriends.length>0 && <div className="flex gap-2"><select value={shareRecipient} onChange={e=>setShareRecipient(e.target.value)} className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-800 p-2 text-sm text-white"><option value="">Choose a friend</option>{shareFriends.map(friend=><option key={friend.member_id} value={friend.member_id}>{friend.display_name} (@{friend.username})</option>)}</select><button type="button" disabled={!shareRecipient||shareBusy} onClick={()=>void shareWithFriend()} className="rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 disabled:opacity-50">Send</button></div>}
            {shareMessage && <p role="status" className="text-xs text-emerald-300">{shareMessage}</p>}
            {actionError && <p role="alert" className="text-xs text-red-300">{actionError}</p>}
            <p className="text-[11px] text-slate-500">Shared deal details include the original source link. Hidden promo codes and private account details are never included.</p>
          </div>}
        </div>
        {/* Action buttons */}
        <div className="flex flex-col sm:flex-row gap-2">
          <button
            onClick={handleGenerateQR}
            className="flex-1 flex items-center justify-center gap-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white text-sm font-medium py-2.5 rounded-lg transition-colors"
          >
            <QrCode className="w-4 h-4 text-emerald-400" />
            {showQR ? 'Hide QR Code' : 'Generate QR Code'}
          </button>
          <button
            onClick={handleEmailDeal}
            className="flex-1 flex items-center justify-center gap-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white text-sm font-medium py-2.5 rounded-lg transition-colors"
          >
            <Mail className="w-4 h-4 text-emerald-400" />
            {emailSent ? 'Email Draft Opened' : 'Open Email Draft'}
          </button>
        </div>
      </div>
    </div>
  );
}
