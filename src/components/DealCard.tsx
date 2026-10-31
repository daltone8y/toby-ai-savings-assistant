import { useState } from 'react';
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
  Clock,
  Store,
  Calendar,
} from 'lucide-react';
import QRCode from 'qrcode';
import type { Deal, PaywallTrigger, Confidence, LocationLabel, VerificationLabel } from '@/types';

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
};

const VERIFICATION_STYLES: Record<VerificationLabel, { label: string; icon: typeof ShieldCheck; className: string }> = {
  verified: { label: 'Verified by source', icon: ShieldCheck, className: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30' },
  'partially-verified': { label: 'Partially verified', icon: ShieldAlert, className: 'text-amber-400 bg-amber-500/10 border-amber-500/30' },
  unverified: { label: 'Not fully verified', icon: ShieldQuestion, className: 'text-orange-400 bg-orange-500/10 border-orange-500/30' },
};

interface DealCardProps {
  deal: Deal;
  rank: number;
  onPaywall: (trigger: PaywallTrigger) => void;
}

export function DealCard({ deal, rank, onPaywall }: DealCardProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [showQR, setShowQR] = useState(false);
  const [showSteps, setShowSteps] = useState(false);
  const [promoRevealed, setPromoRevealed] = useState(false);
  const [emailSent, setEmailSent] = useState(false);
  const [generatingQR, setGeneratingQR] = useState(false);

  const PillarIcon = PILLAR_ICONS[deal.pillar] ?? Zap;
  const isTopDeal = rank === 0;
  const hasSavingsAmount = deal.estimatedSavings != null && deal.estimatedSavings > 0;
  const conf = CONFIDENCE_STYLES[deal.savingsConfidence];
  const ConfIcon = conf.icon;
  const loc = LOCATION_STYLES[deal.locationLabel];
  const LocIcon = loc.icon;
  const verif = VERIFICATION_STYLES[deal.verificationLabel];
  const VerifIcon = verif.icon;
  const isExpired = deal.expirationDate?.includes('may be expired');

  const handleGenerateQR = async () => {
    if (qrDataUrl) {
      setShowQR(!showQR);
      return;
    }
    onPaywall({ type: 'qr', dealId: deal.id });
  };

  const handleRevealPromo = () => {
    if (promoRevealed) return;
    onPaywall({ type: 'promo', dealId: deal.id });
  };

  const handleEmailDeal = () => {
    if (emailSent) return;
    onPaywall({ type: 'email', dealId: deal.id });
  };

  const fulfillAction = (type: PaywallTrigger['type']) => {
    if (type === 'qr') {
      setGeneratingQR(true);
      QRCode.toDataURL(deal.destinationUrl, {
        width: 256,
        margin: 2,
        color: { dark: '#0f172a', light: '#ffffff' },
      })
        .then((url) => {
          setQrDataUrl(url);
          setShowQR(true);
          setGeneratingQR(false);
        })
        .catch(() => setGeneratingQR(false));
    } else if (type === 'promo') {
      setPromoRevealed(true);
    } else if (type === 'email') {
      setEmailSent(true);
    }
  };

  return (
    <div
      className={`relative rounded-2xl border bg-gradient-to-br ${PILLAR_COLORS[deal.pillar]} bg-slate-900/80 overflow-hidden transition-all duration-300 hover:scale-[1.01] ${isTopDeal && hasSavingsAmount ? 'ring-2 ring-emerald-500/50' : ''}`}
    >
      {isTopDeal && hasSavingsAmount && (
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
            <span className="text-xs text-slate-400 uppercase tracking-wider">Potential savings</span>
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

        {/* Promo code */}
        {deal.promoCode && (
          <div className="mb-4">
            <div className="flex items-center gap-2 bg-slate-950/60 border border-dashed border-slate-700 rounded-lg p-3">
              <span className="text-xs text-slate-500 font-medium">CODE:</span>
              {promoRevealed ? (
                <span className="font-mono text-base font-bold text-emerald-400 tracking-wider">
                  {deal.promoCode}
                </span>
              ) : (
                <>
                  <span className="font-mono text-base font-bold text-slate-600 tracking-wider blur-sm select-none">
                    {deal.promoCode}
                  </span>
                  <button
                    onClick={handleRevealPromo}
                    className="ml-auto flex items-center gap-1.5 text-xs font-medium text-emerald-400 hover:text-emerald-300 transition-colors"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    Reveal Code
                  </button>
                </>
              )}
            </div>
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
            {emailSent ? 'Deal Sent!' : 'Email This Deal'}
          </button>
        </div>
      </div>
    </div>
  );
}
