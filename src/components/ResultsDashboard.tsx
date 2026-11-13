import { DealCard } from './DealCard';
import { TobyTipJar } from './TobyTipJar';
import { ShareBar } from './ShareBar';
import { CheckCircle2, ArrowDown, SearchX, RotateCcw, FolderSearch } from 'lucide-react';
import type { SearchResult, PaywallTrigger, Pillar } from '@/types';
import { PILLAR_LABELS } from '@/utils/search';

interface ResultsDashboardProps {
  result: SearchResult;
  zipCode: string;
  onPaywall: (trigger: PaywallTrigger) => void;
  unlocked: boolean;
  pendingTrigger: PaywallTrigger | null;
  onActionComplete: () => void;
  onNewSearch: () => void;
}

export function ResultsDashboard({
  result,
  zipCode,
  onPaywall,
  unlocked,
  pendingTrigger,
  onActionComplete,
  onNewSearch,
}: ResultsDashboardProps) {
  const hasResults = result.deals.length > 0;

  // No results state
  if (!hasResults) {
    return (
      <div className="w-full max-w-3xl mx-auto mt-8 sm:mt-12 animate-slide-up">
        <div className="bg-slate-900/80 border border-slate-700 rounded-2xl p-8 text-center">
          <div className="flex justify-center mb-4">
            <div className="w-16 h-16 rounded-2xl bg-slate-800 flex items-center justify-center">
              <SearchX className="w-8 h-8 text-slate-400" />
            </div>
          </div>
          <h2 className="text-xl font-bold text-white mb-2">No Deals Found Right Now</h2>
          <p className="text-sm text-slate-400 leading-relaxed max-w-md mx-auto mb-6">
            {result.summary}
          </p>
          <button
            onClick={onNewSearch}
            className="inline-flex items-center gap-2 bg-emerald-500 hover:bg-emerald-400 text-slate-900 font-semibold text-sm px-5 py-2.5 rounded-xl transition-all active:scale-95"
          >
            <RotateCcw className="w-4 h-4" />
            Try a New Search
          </button>
        </div>
      </div>
    );
  }

  // Group deals by pillar
  const pillars: Pillar[] = ['A', 'B', 'C', 'D'];
  const dealsByPillar = pillars.map((p) => ({
    pillar: p,
    label: PILLAR_LABELS[p],
    deals: result.deals.filter((d) => d.pillar === p),
  })).filter((g) => g.deals.length > 0);

  const dealsWithSavings = result.deals.filter((d) => d.estimatedSavings != null);
  const totalSavings = dealsWithSavings.reduce((sum, d) => sum + (d.estimatedSavings || 0), 0);

  // Exactly one deal across the whole report earns the TOP SAVINGS badge, and it
  // only appears when a real dollar amount backs the claim.
  const rankedBySavings = result.deals
    .filter((d) => (d.estimatedSavings ?? 0) > 0)
    .sort((a, b) => (b.estimatedSavings ?? 0) - (a.estimatedSavings ?? 0));
  const topDealId = rankedBySavings.length > 0 ? rankedBySavings[0].id : null;

  return (
    <div className="w-full max-w-5xl mx-auto mt-8 sm:mt-12 animate-slide-up">
      {/* Summary banner */}
      <div className="bg-slate-900/80 border border-emerald-500/20 rounded-2xl p-5 mb-6">
        <div className="flex items-start gap-3">
          <CheckCircle2 className="w-6 h-6 text-emerald-400 flex-shrink-0 mt-0.5" />
          <div className="flex-1">
            <h2 className="text-white font-semibold text-lg mb-1">
              AI Savings Report: "{result.query}"
            </h2>
            <p className="text-sm text-slate-300 leading-relaxed">{result.summary}</p>
            <div className="flex items-center gap-1.5 mt-3 text-emerald-400 text-sm font-medium">
              <ArrowDown className="w-4 h-4" />
              {result.deals.length} {result.deals.length === 1 ? 'result' : 'results'} found
              {dealsWithSavings.length > 0 && ` — ${dealsWithSavings.length} with specific savings amounts`}
            </div>
          </div>
          <button
            onClick={onNewSearch}
            className="flex-shrink-0 flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-emerald-400 transition-colors bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg px-3 py-2"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">New Search</span>
          </button>
        </div>
      </div>

      {/* Deals grouped by pillar */}
      {dealsByPillar.map((group) => (
        <div key={group.pillar} className="mb-8">
          <div className="flex items-center gap-2 mb-4">
            <FolderSearch className="w-4 h-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-slate-300 uppercase tracking-wider">
              {group.label}
            </h3>
            <span className="text-xs text-slate-500 bg-slate-800/60 border border-slate-700 rounded-full px-2 py-0.5">
              {group.deals.length}
            </span>
            <div className="flex-1 h-px bg-slate-800" />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-5">
            {group.deals.map((deal) => (
              <DealCard
                key={deal.id}
                deal={deal}
                isTopDeal={deal.id === topDealId}
                unlocked={unlocked}
                pendingTrigger={pendingTrigger}
                onPaywall={onPaywall}
                onActionComplete={onActionComplete}
              />
            ))}
          </div>
        </div>
      ))}

      {/* Disclaimer */}
      <div className="bg-slate-900/40 border border-slate-800 rounded-xl p-4 mt-6 mb-2">
        <p className="text-xs text-slate-500 leading-relaxed">
          Toby searches the web in real time and cannot guarantee that deals are still active or that savings amounts are accurate.
          Always verify offers directly with the merchant before making a purchase. Prices and promotions change frequently.
        </p>
      </div>

      {/* Social share bar */}
      <ShareBar
        query={result.query}
        zipCode={zipCode}
        totalSavings={totalSavings}
      />

      {/* Toby tip jar */}
      <TobyTipJar totalSavings={totalSavings} />
    </div>
  );
}
