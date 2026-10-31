import type { UserSettings, SearchResult, Pillar } from '@/types';

const PILLAR_LABELS: Record<Pillar, string> = {
  A: 'Coupons & Cash-Back',
  B: 'Local Deals & Events',
  C: 'Rebates & Loyalty Hacks',
  D: 'Strategic Savings Advice',
};

export function buildSearchQueries(
  input: string,
  settings: UserSettings,
): Record<Pillar, string> {
  const term = input.trim();
  const location = settings.zipCode
    ? `near zip code ${settings.zipCode}`
    : 'near me';
  const stores = settings.favoriteStores.length > 0
    ? ` at ${settings.favoriteStores.join(', ')}`
    : '';

  return {
    A: `${term} coupon code promo code discount ${stores} 2025`,
    B: `${term} local deals in-store specials ${location}${stores}`,
    C: `${term} manufacturer rebate loyalty program rewards sign up bonus`,
    D: `how to save money on ${term} price match negotiation cheaper alternatives`,
  };
}

export async function searchDealsLive(
  input: string,
  settings: UserSettings,
): Promise<SearchResult> {
  const apiUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/search-deals`;
  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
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
