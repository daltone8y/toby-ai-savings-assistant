import type { PaywallTrigger, SearchResult } from '@/types';

const STORAGE_KEY = 'toby_pending_billing_action';
const MAX_AGE_MS = 60 * 60 * 1000;

export interface PendingBillingStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface PendingBillingAction {
  result: SearchResult;
  trigger: Pick<PaywallTrigger, 'type' | 'dealId'>;
}

function isTriggerType(value: unknown): value is PaywallTrigger['type'] {
  return value === 'qr' || value === 'promo' || value === 'email';
}

export function getPendingBillingStorage(): PendingBillingStorage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** Save the current report and requested action only when checkout is actually starting. */
export function savePendingBillingAction(
  storage: PendingBillingStorage | null,
  userId: string,
  result: SearchResult | null,
  trigger: PaywallTrigger,
  now = Date.now(),
): boolean {
  if (!storage || !userId || !result || !isTriggerType(trigger.type)) return false;
  if (!result.deals.some((deal) => deal.id === trigger.dealId)) return false;

  try {
    storage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        userId,
        createdAt: now,
        result,
        trigger: { type: trigger.type, dealId: trigger.dealId },
      }),
    );
    return true;
  } catch {
    return false;
  }
}

/** Consume the one-shot action only for the same signed-in account and a fresh report. */
export function consumePendingBillingAction(
  storage: PendingBillingStorage | null,
  userId: string,
  now = Date.now(),
): PendingBillingAction | null {
  if (!storage) return null;

  let raw: string | null = null;
  try {
    raw = storage.getItem(STORAGE_KEY);
    storage.removeItem(STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw || !userId) return null;

  try {
    const saved = JSON.parse(raw) as {
      version?: unknown;
      userId?: unknown;
      createdAt?: unknown;
      result?: SearchResult;
      trigger?: { type?: unknown; dealId?: unknown };
    };
    const createdAt = typeof saved.createdAt === 'number' ? saved.createdAt : Number.NaN;
    const dealId = typeof saved.trigger?.dealId === 'string' ? saved.trigger.dealId : '';

    if (
      saved.version !== 1 ||
      saved.userId !== userId ||
      !Number.isFinite(createdAt) ||
      now - createdAt > MAX_AGE_MS ||
      createdAt > now + 60_000 ||
      !isTriggerType(saved.trigger?.type) ||
      !dealId ||
      !saved.result ||
      typeof saved.result.query !== 'string' ||
      typeof saved.result.summary !== 'string' ||
      !Array.isArray(saved.result.deals) ||
      !saved.result.deals.some((deal) => deal.id === dealId)
    ) {
      return null;
    }

    return {
      result: saved.result,
      trigger: { type: saved.trigger.type, dealId },
    };
  } catch {
    return null;
  }
}

export function clearPendingBillingAction(storage: PendingBillingStorage | null): void {
  try {
    storage?.removeItem(STORAGE_KEY);
  } catch {
    // Session storage can be unavailable in private browsing.
  }
}
