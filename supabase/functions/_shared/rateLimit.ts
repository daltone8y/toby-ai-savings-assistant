/**
 * Only `rpc` is needed here. Declaring that one method (rather than the whole
 * client slice) keeps the assignability check cheap: comparing the real
 * Supabase client against a wider structural type can exceed TypeScript's
 * instantiation depth.
 */
export interface RpcCapable {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data?: unknown; error: { message: string } | null }>;
}

/**
 * Server-side rate limiting for the public edge functions.
 *
 * Counting happens inside Postgres (`consume_rate_limit`) so the limit holds
 * across concurrent isolates instead of per warm instance.
 */

export function clientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for") || "";
  const first = forwarded.split(",")[0].trim();
  return first || req.headers.get("cf-connecting-ip") || "unknown";
}

/**
 * Returns true when the caller is still inside its allowance.
 * Fails open only when the limiter itself is unavailable, so a missing
 * migration degrades availability rather than taking search down.
 */
export async function consumeRateLimit(
  supabase: SupabaseClientLike,
  limitKey: string,
  maxCount: number,
  windowSeconds: number,
): Promise<boolean> {
  const { data, error } = await supabase.rpc("consume_rate_limit", {
    p_key: limitKey,
    p_max: maxCount,
    p_window_seconds: windowSeconds,
  });

  if (error) {
    console.error("rate limit check failed", error.message);
    return true;
  }

  return data !== false;
}
