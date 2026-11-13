/**
 * Plan catalogue — the single source of truth for Toby's search allowances.
 *
 * Kept free of Deno/Node APIs so the same numbers are used by the edge
 * functions and by the local check scripts. Prices live in Stripe; these
 * constants only mirror the marketing copy and the allowance.
 */

export type PlanId = "free" | "plus";

export interface PlanDefinition {
  id: PlanId;
  label: string;
  /** Successful searches included (free is lifetime; Plus is monthly). */
  monthlySearches: number;
  /** Price in US cents per month (null for the free plan). */
  monthlyPriceCents: number | null;
  /** Price in US cents per year (null when the plan has no annual option). */
  annualPriceCents: number | null;
}

export const FREE_PLAN: PlanDefinition = {
  id: "free",
  label: "Toby Free",
  monthlySearches: 5,
  monthlyPriceCents: null,
  annualPriceCents: null,
};

export const PLUS_PLAN: PlanDefinition = {
  id: "plus",
  label: "Toby Plus",
  monthlySearches: 50,
  monthlyPriceCents: 499,
  annualPriceCents: 3999,
};

export const PLANS: Record<PlanId, PlanDefinition> = {
  free: FREE_PLAN,
  plus: PLUS_PLAN,
};

export function isPlanId(value: unknown): value is PlanId {
  return value === "free" || value === "plus";
}

/** Monthly allowance for a plan id; unknown values fall back to Free. */
export function planSearchLimit(plan: unknown): number {
  return isPlanId(plan) ? PLANS[plan].monthlySearches : FREE_PLAN.monthlySearches;
}

/**
 * Warn the user while they still have room to act. Free users are warned on
 * their last two searches, Plus users once they have five left.
 */
export function isApproachingLimit(plan: PlanId, remaining: number): boolean {
  if (remaining <= 0) return false;
  return plan === "plus" ? remaining <= 5 : remaining <= 2;
}

/** Cancelled subscriptions keep access until the paid period actually ends. */
export function hasPaidAccess(
  plan: PlanId,
  status: string | null | undefined,
  currentPeriodEnd: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (plan !== "plus") return false;
  const normalized = (status ?? "").toLowerCase();
  if (normalized === "active" || normalized === "trialing") {
    if (!currentPeriodEnd) return false;
    const end = Date.parse(currentPeriodEnd);
    return Number.isFinite(end) ? end > now.getTime() : false;
  }
  if (normalized === "canceled" || normalized === "cancelled") {
    if (!currentPeriodEnd) return false;
    const end = Date.parse(currentPeriodEnd);
    return Number.isFinite(end) ? end > now.getTime() : false;
  }
  return false;
}
