export type Pillar = 'A' | 'B' | 'C' | 'D';

export type Confidence = 'high' | 'medium' | 'low';

export type SearchStatus = 'loading' | 'success' | 'no-results' | 'error';

export type LocationLabel =
  | 'local'
  | 'outside-area'
  | 'national'
  | 'store-specific'
  | 'unverified';

export type VerificationLabel = 'verified' | 'partially-verified' | 'unverified';

/** What a deal's link actually points at. */
export type LinkType = 'offer' | 'homepage' | 'listing';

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
  locationLabel: LocationLabel;
  locationNote: string;
  verificationLabel: VerificationLabel;
  verificationNote: string;
  expirationDate?: string;
  offerType?: string;
  /** Whether destinationUrl is a specific offer, a listing, or a homepage. */
  linkType?: LinkType;
  /** Shown when the link is not a direct offer page. */
  linkNote?: string;
  /** Why a shown promo code can be trusted. */
  promoSourceNote?: string;
  /** Set when a code was found but withheld as unreliable. */
  promoRejectedNote?: string;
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
  /** Distinguishes repeated requests for the same deal/action pair. */
  nonce?: number;
}
