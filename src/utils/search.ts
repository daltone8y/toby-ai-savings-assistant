import type { UserSettings, SearchResult, Pillar } from '@/types';
import { getSupabaseAnonKey, getSupabaseUrl } from '@/utils/config';
import { getSupabaseClient } from '@/utils/supabase';

export class SearchLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SearchLimitError';
  }
}

const PILLAR_LABELS: Record<Pillar, string> = {
  A: 'Coupons & Cash-Back',
  B: 'Local Deals & Events',
  C: 'Rebates & Loyalty Hacks',
  D: 'Strategic Savings Advice',
};

export async function searchDealsLive(
  input: string,
  settings: UserSettings,
): Promise<SearchResult> {
  const supabaseUrl = getSupabaseUrl();
  const anonKey = getSupabaseAnonKey();
  const supabase = getSupabaseClient();
  const { data: sessionData } = supabase ? await supabase.auth.getSession() : { data: { session: null } };
  const accessToken = sessionData.session?.access_token;

  if (!supabaseUrl || !anonKey) {
    throw new Error(
      'Live search is not configured on this deployment. The Supabase URL and public anon key are missing from the runtime configuration.',
    );
  }
  if (!accessToken) {
    throw new Error('Your Toby session expired. Please sign in again.');
  }

  const response = await fetch(`${supabaseUrl}/functions/v1/search-deals`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      apikey: anonKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      query: input.trim(),
      zipCode: settings.zipCode || undefined,
      favoriteStores: settings.favoriteStores.length > 0 ? settings.favoriteStores : undefined,
    }),
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const limitMessage = typeof body.error === 'string' ? body.error : '';
    const isSearchLimit =
      body.code === 'search_limit_reached' ||
      (response.status === 402 && /used (your )?(five|all).*search|search allowance.*used/i.test(limitMessage));
    if (isSearchLimit) {
      throw new SearchLimitError(limitMessage || 'Your search allowance is used up.');
    }
    if (response.status === 429) {
      throw new Error('Too many searches in a row. Please wait a moment and try again.');
    }
    if (response.status === 503 || response.status === 502) {
      throw new Error('Search is temporarily unavailable. Please try again in a moment.');
    }
    throw new Error(body.error || 'Search failed. Please try again.');
  }

  const data = await response.json();
  if (!data || !Array.isArray(data.deals)) {
    throw new Error('Received invalid search results. Please try again.');
  }

  return data as SearchResult;
}

export { PILLAR_LABELS };
