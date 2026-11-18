/**
 * Toby plan catalogue. The database enforces allowances; Stripe owns billing.
 */
export type PlanId = "free" | "plus";
export interface PlanDefinition {
  id: PlanId;
  label: string;
  monthlySearches: number;
  monthlyPriceCents: number | null;
  annualPriceCents: number | null;
}
export const FREE_PLAN: PlanDefinition = {
  id: "free", label: "Toby Free", monthlySearches: 5,
  monthlyPriceCents: null, annualPriceCents: null,
};
export const PLUS_PLAN: PlanDefinition = {
  id: "plus", label: "Toby Plus", monthlySearches: 50,
  monthlyPriceCents: 799, annualPriceCents: 5999,
};
export const ANNUAL_PROMO_SEARCHES = 60;
export const ANNUAL_PROMO_BONUS_SEARCHES = 10;
export const ANNUAL_PROMO_MONTHS = 12;
export const PLANS: Record<PlanId, PlanDefinition> = { free: FREE_PLAN, plus: PLUS_PLAN };
export function isPlanId(value: unknown): value is PlanId {
  return value === "free" || value === "plus";
}
export function planSearchLimit(plan: unknown): number {
  return isPlanId(plan) ? PLANS[plan].monthlySearches : FREE_PLAN.monthlySearches;
}
export function isApproachingLimit(plan: PlanId, remaining: number): boolean {
  if (remaining <= 0) return false;
  return plan === "plus" ? remaining <= 5 : remaining <= 2;
}
export function hasPaidAccess(plan: PlanId, status: string | null | undefined, currentPeriodEnd: string | null | undefined, now: Date = new Date()): boolean {
  if (plan !== "plus") return false;
  const normalized = (status ?? "").toLowerCase();
  if (!["active", "trialing", "canceled", "cancelled"].includes(normalized) || !currentPeriodEnd) return false;
  const end = Date.parse(currentPeriodEnd);
  return Number.isFinite(end) ? end > now.getTime() : false;
}
