/**
 * Toby Plus billing rules shared by checkout, the Stripe webhook and the
 * customer portal. Pure and dependency-free so local check scripts exercise
 * the exact code the edge functions run.
 *
 * Approved offer (do not change without Eddie's say-so):
 *   Free: 10 searches. Plus: $7.99/month or $59.99/year, 50 searches/month.
 */

export type BillingInterval = "month" | "year";

export const APPROVED_PLUS_AMOUNT_CENTS: Record<BillingInterval, number> = {
  month: 799,
  year: 5999,
};

export const APPROVED_PLUS_LOOKUP_KEYS: Record<BillingInterval, string> = {
  month: "toby_plus_monthly",
  year: "toby_plus_annual",
};

/**
 * Statuses that mean a subscription already exists for this customer, so a
 * second checkout must be refused server-side. `incomplete`/`unpaid`/`paused`
 * were previously allowed through, which is how duplicate subscriptions were
 * possible. The customer should fix payment in the portal instead.
 */
export const BLOCKING_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set([
  "active",
  "trialing",
  "past_due",
  "incomplete",
  "unpaid",
  "paused",
]);

function norm(status: unknown): string {
  return typeof status === "string" ? status.toLowerCase() : "";
}

/** True when starting another checkout would create a duplicate subscription. */
export function isBlockingSubscription(
  status: unknown,
  currentPeriodEndMs: number | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  const s = norm(status);
  if (BLOCKING_SUBSCRIPTION_STATUSES.has(s)) return true;
  // Cancelled but still inside the paid period: they already paid for Plus.
  if ((s === "canceled" || s === "cancelled") &&
      typeof currentPeriodEndMs === "number" &&
      Number.isFinite(currentPeriodEndMs) &&
      currentPeriodEndMs > nowMs) {
    return true;
  }
  return false;
}

/**
 * Plan to store for a validated Plus subscription in this status.
 *
 * past_due policy (aligned stored vs effective): past_due is the grace
 * window while Stripe retries the card, and it keeps Plus ONLY inside the
 * paid period. At/after current_period_end a past_due subscription is free.
 * The database effective_plan() implements exactly the same rule, so the
 * stored plan and the effective plan cannot disagree about past_due.
 * Cancelled-inside-the-paid-period likewise keeps Plus until period end.
 * Everything else (incomplete, incomplete_expired, unpaid, paused,
 * refunded, disputed, ...) is stored as free so effective_plan() cannot
 * grant Plus from a future current_period_end alone. Stripe ids/status are
 * still recorded so checkout blocking and the portal keep working.
 */
export function entitlementPlan(
  status: unknown,
  currentPeriodEndMs: number | null | undefined,
  nowMs: number = Date.now(),
): "plus" | "free" {
  const s = norm(status);
  if (s === "active" || s === "trialing") return "plus";
  if ((s === "past_due" || s === "canceled" || s === "cancelled") &&
      typeof currentPeriodEndMs === "number" &&
      Number.isFinite(currentPeriodEndMs) &&
      currentPeriodEndMs > nowMs) {
    return "plus";
  }
  return "free";
}

export interface PriceVerdict {
  ok: boolean;
  interval: BillingInterval | null;
  reason?: string;
}

interface PriceLike {
  id?: unknown;
  active?: unknown;
  type?: unknown;
  currency?: unknown;
  unit_amount?: unknown;
  lookup_key?: unknown;
  metadata?: Record<string, unknown> | null;
  recurring?: { interval?: unknown; interval_count?: unknown } | null;
  product?: unknown;
}

/**
 * A price only counts as Toby Plus when it is exactly the approved offer:
 * $7.99/month or $59.99/year, USD, recurring every 1 interval, and tagged as
 * Toby Plus (metadata toby_plus=1, as checkout already requires, or the
 * approved lookup key for that interval). When an expected product id is
 * configured it must match too. Anything else must never grant Plus.
 */
export function validatePlusPrice(
  price: PriceLike | null | undefined,
  options: { expectedProductId?: string | null } = {},
): PriceVerdict {
  if (!price || typeof price !== "object") return { ok: false, interval: null, reason: "missing_price" };
  if (price.active === false) return { ok: false, interval: null, reason: "inactive_price" };
  if (price.type !== undefined && price.type !== "recurring") {
    return { ok: false, interval: null, reason: "not_recurring" };
  }
  const interval = price.recurring?.interval;
  if (interval !== "month" && interval !== "year") {
    return { ok: false, interval: null, reason: "bad_interval" };
  }
  if (price.recurring?.interval_count !== 1) {
    return { ok: false, interval, reason: "bad_interval_count" };
  }
  if (price.currency !== "usd") return { ok: false, interval, reason: "bad_currency" };
  if (price.unit_amount !== APPROVED_PLUS_AMOUNT_CENTS[interval]) {
    return { ok: false, interval, reason: "bad_amount" };
  }
  const tagged = price.metadata?.toby_plus === "1";
  const lookupOk = price.lookup_key === APPROVED_PLUS_LOOKUP_KEYS[interval];
  if (!tagged && !lookupOk) return { ok: false, interval, reason: "not_toby_plus_price" };

  const product = price.product;
  const productId = typeof product === "string"
    ? product
    : (product && typeof product === "object" ? (product as { id?: unknown }).id : null);
  if (options.expectedProductId && productId !== options.expectedProductId) {
    return { ok: false, interval, reason: "bad_product" };
  }
  if (product && typeof product === "object") {
    const p = product as { active?: unknown; metadata?: Record<string, unknown> | null };
    if (p.active === false) return { ok: false, interval, reason: "inactive_product" };
    if (p.metadata && "toby_plus" in p.metadata && p.metadata.toby_plus !== "1") {
      return { ok: false, interval, reason: "not_toby_plus_product" };
    }
  }
  return { ok: true, interval };
}

interface ItemLike {
  quantity?: unknown;
  price?: PriceLike | null;
}

/** Exactly one line item, quantity 1, at an approved Plus price. */
export function validatePlusItems(
  items: ItemLike[] | null | undefined,
  options: { expectedProductId?: string | null } = {},
): PriceVerdict {
  if (!Array.isArray(items) || items.length !== 1) {
    return { ok: false, interval: null, reason: "bad_item_count" };
  }
  if (items[0].quantity !== 1) return { ok: false, interval: null, reason: "bad_quantity" };
  return validatePlusPrice(items[0].price, options);
}

/** Full refund only: a partial refund does not by itself end Plus. */
export function isFullRefund(charge: { amount?: unknown; amount_refunded?: unknown }): boolean {
  return typeof charge.amount === "number" && charge.amount > 0 &&
    typeof charge.amount_refunded === "number" &&
    charge.amount_refunded >= charge.amount;
}

/**
 * Anyone with a Stripe customer record may open the portal — including
 * former, incomplete, unpaid and paused subscribers, who are exactly the
 * people who need it to fix a card or see invoices. Only the customer id
 * (from our own DB row for the signed-in user) gates access.
 */
export function portalEligible(stripeCustomerId: unknown): boolean {
  return typeof stripeCustomerId === "string" && stripeCustomerId.startsWith("cus_");
}

/**
 * Deterministic per user+interval inside a 10-minute window, so a double
 * click or a retried request reuses the same Checkout Session instead of
 * creating a second one. Stripe expires idempotency keys after 24h and the
 * window rolls, so a genuinely new checkout later is not blocked.
 */
export function checkoutIdempotencyKey(
  userId: string,
  interval: BillingInterval,
  nowMs: number = Date.now(),
): string {
  const bucket = Math.floor(nowMs / 600_000);
  return `toby-checkout-${userId}-${interval}-${bucket}`;
}
