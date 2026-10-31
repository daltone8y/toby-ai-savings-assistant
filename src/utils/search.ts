import type { UserSettings, SearchResult, Pillar } from '@/types';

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
  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !anonKey) {
    throw new Error(
      'Live search is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY, then rebuild.',
    );
  }

  const response = await fetch(`${supabaseUrl}/functions/v1/search-deals`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${anonKey}`,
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
