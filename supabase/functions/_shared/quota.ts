/**
 * Monthly Free and Toby Plus allowances, plus the owner's lifetime usage counter.
 *
 * The counting itself happens inside Postgres (`reserve_search_quota`) so two
 * concurrent searches can never both take the last free search. This module
 * only normalises the returned row and maps failures to a clear error.
 */

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { planSearchLimit, type PlanId } from "./plans.ts";

export interface QuotaSnapshot {
  plan: PlanId;
  limit: number;
  used: number;
  remaining: number;
  /** First day of the current calendar month (UTC), ISO date. */
  periodStart: string;
  /** First day of the next calendar month (UTC), ISO date. */
  periodEnd: string | null;
  periodType: 'lifetime' | 'monthly' | 'trial';
  unlimited: boolean;
}

function asNumber(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function asDate(value: unknown): string {
  if (typeof value === "string" && value.length >= 10) return value.slice(0, 10);
  return new Date().toISOString().slice(0, 10);
}

/** Accepts the jsonb payload returned by the SQL helper functions. */
export function normalizeQuota(raw: unknown): QuotaSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const plan: PlanId = record.plan === "plus" ? "plus" : "free";
  const limit = asNumber(record.limit ?? record.search_limit, planSearchLimit(plan));
  const used = Math.max(0, asNumber(record.used, 0));
  const remainingRaw = record.remaining;
  const remaining = Number.isFinite(Number(remainingRaw))
    ? Math.max(0, Number(remainingRaw))
    : Math.max(0, limit - used);
  return {
    plan,
    limit,
    used,
    remaining,
    periodStart: asDate(record.period_start ?? record.periodStart),
    periodEnd: record.periodEnd == null && record.period_end == null ? null : asDate(record.period_end ?? record.periodEnd),
    periodType: record.periodType === 'lifetime' ? 'lifetime' : record.periodType === 'trial' ? 'trial' : 'monthly',
    unlimited: record.unlimited === true,
  };
}

export async function readQuota(
  client: SupabaseClient,
  userId: string,
  isOwner = false,
): Promise<QuotaSnapshot | null> {
  const { data, error } = await client.rpc("get_search_quota", { p_user_id: userId, p_is_owner: isOwner });
  if (error) return null;
  return normalizeQuota(data);
}

export interface Reservation {
  allowed: boolean;
  quota: QuotaSnapshot | null;
}

/**
 * Claim one search from this month's allowance. Returns `allowed: false` when
 * the allowance is already used up (the row is not incremented in that case).
 */
export async function reserveSearch(
  client: SupabaseClient,
  userId: string,
  isOwner = false,
): Promise<Reservation> {
  const { data, error } = await client.rpc("reserve_search_quota", { p_user_id: userId, p_is_owner: isOwner });
  if (error) throw new Error(`quota reservation failed: ${error.message}`);
  const quota = normalizeQuota(data);
  if (!quota) throw new Error("quota reservation returned no data");
  const rawRecord = data as Record<string, unknown>;
  // The SQL reservation RPC is authoritative and returns allowed=false when
  // the limit has already been reached. Comparing used <= limit here would
  // incorrectly allow the request that consumes the final slot plus one.
  const allowed = typeof rawRecord.allowed === "boolean"
    ? rawRecord.allowed
    : quota.remaining > 0;
  return { allowed, quota };
}

/** Give the search back — used when the provider failed, so errors are free. */
export async function releaseSearch(
  client: SupabaseClient,
  userId: string,
  plan: PlanId,
  isOwner = false,
  periodStart: string | null = null,
): Promise<QuotaSnapshot | null> {
  const { data, error } = await client.rpc("release_search_quota", {
    p_user_id: userId,
    p_plan: plan,
    p_is_owner: isOwner,
    p_period_start: periodStart,
  });
  if (error) throw new Error(`quota release failed: ${error.message}`);
  return normalizeQuota(data);
}

export interface QuotaView {
  plan: PlanId;
  limit: number;
  used: number;
  remaining: number;
  periodStart: string;
  periodEnd: string | null;
  periodType: 'lifetime' | 'monthly' | 'trial';
  canSearch: boolean;
  unlimited: boolean;
}

export function toQuotaView(quota: QuotaSnapshot): QuotaView {
  return {
    plan: quota.plan,
    limit: quota.limit,
    used: quota.used,
    remaining: quota.remaining,
    periodStart: quota.periodStart,
    periodEnd: quota.periodEnd,
    periodType: quota.periodType,
    canSearch: quota.unlimited || quota.remaining > 0,
    unlimited: quota.unlimited,
  };
}
