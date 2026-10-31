/**
 * The narrow slice of the Supabase client the edge functions actually use.
 *
 * Declaring it structurally keeps the shared helpers independent of the
 * generated client types (which are not available at Deno type-check time) and
 * avoids `any`.
 */

export interface SecretQuery {
  eq(
    column: string,
    value: string,
  ): {
    maybeSingle<T>(): PromiseLike<{ data: T | null; error: { message: string } | null }>;
  };
}

export interface SupabaseClientLike {
  from(table: string): {
    select(columns: string): SecretQuery;
    insert(row: Record<string, unknown>): PromiseLike<{ error: { message: string } | null }>;
  };
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data?: unknown; error: { message: string } | null }>;
}
