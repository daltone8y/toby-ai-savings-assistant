export type Pillar = 'A' | 'B' | 'C' | 'D';

export type Confidence = 'high' | 'medium' | 'low';

export type SearchStatus = 'loading' | 'success' | 'no-results' | 'error';

export type LocationLabel = 'local' | 'national' | 'store-specific' | 'unverified';

export type VerificationLabel = 'verified' | 'partially-verified' | 'unverified';

export interface Deal {
  id: string;
  pillar: Pillar;
  pillarLabel: string;
  businessName: string;
  merchant?: string;
  description: string;
  estimatedSavings?: number;
  savingsNote?: string;
  savingsConfidence: Confidence;
  promoCode?: string;
  destinationUrl: string;
  sourceUrl: string;
  sourceName: string;
  steps: string[];
  isLocal: boolean;
  distance?: string;
  locationLabel: LocationLabel;
  locationNote: string;
  verificationLabel: VerificationLabel;
  verificationNote: string;
  expirationDate?: string;
  offerType?: string;
}

export interface SearchResult {
  query: string;
  summary: string;
  deals: Deal[];
  searchQueries: Record<Pillar, string>;
}

export interface UserSettings {
  zipCode: string;
  favoriteStores: string[];
  email: string;
}

export interface PaywallTrigger {
  type: 'qr' | 'promo' | 'email';
  dealId: string;
}
