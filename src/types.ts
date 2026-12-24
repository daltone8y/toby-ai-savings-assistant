export type Pillar = 'A' | 'B' | 'C' | 'D';

export type Confidence = 'high' | 'medium' | 'low';

export type SearchStatus = 'loading' | 'success' | 'no-results' | 'error';

export type LocationLabel = 'local' | 'national' | 'store-specific' | 'unverified' | 'outside-area';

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
  /**
   * Never populated by the search endpoint. The promo code is only released by
   * the unlock-deal edge function after the caller proves entitlement.
   */
  promoCode?: string;
  /** True when the source content contained a promo code. */
  hasPromo?: boolean;
  /** Opaque handle the client exchanges for the real code after unlocking. */
  promoRef?: string;
  destinationUrl: string;
  sourceUrl: string;
  sourceName: string;
  steps: string[];
  isLocal: boolean;
  distance?: string;
  /** Google Maps search/directions link for this local listing. */
  mapsUrl?: string;
  websiteUrl?: string;
  menuUrl?: string;
  reservationUrl?: string;
  locationLabel: LocationLabel;
  locationNote: string;
  verificationLabel: VerificationLabel;
  verificationNote: string;
  expirationDate?: string;
  offerType?: string;
  /** Eligibility, restrictions, and redemption conditions extracted from the source. */
  offerDetails?: string[];
}

export interface SearchResult {
  query: string;
  summary: string;
  deals: Deal[];
  searchQueries: Record<Pillar, string>;
  /** True when the input was a greeting handled without running a deal search. */
  conversational?: boolean;
}

export interface UserSettings {
  zipCode: string;
  favoriteStores: string[];
  email: string;
}

export interface PaywallTrigger {
  type: 'qr' | 'promo' | 'email' | 'search' | 'upgrade';
  dealId: string;
  /** Distinguishes repeated requests for the same deal/action pair. */
  nonce?: number;
}
