import type { Confidence } from "../_shared/extraction.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { jsonResponse, resolveCors } from "../_shared/cors.ts";
import { sealJson, getUnlockSecret, type SecretStore } from "../_shared/crypto.ts";
import { clientIp, consumeRateLimit } from "../_shared/rateLimit.ts";
import { extractExpirationDate, extractSavings } from "../_shared/extraction.ts";
import { isRelevantSearchResult, deduplicateOffers, isConversationalQuery, buildSearchPlan, classifySearchIntent, sourceRank, hasOfferSignal, extractActionLinks, extractMerchantName, buildMapsQuery, isNamedBusinessResult, isOfficialBusinessPage, stripAreaFromBusinessName, type PillarPlan } from "../_shared/searchQuality.ts";
import {
  canShowExactDistance,
  describeUserArea,
  extractAddress,
  formatMiles,
  geocodeAddress,
  haversineMiles,
  isWithinSameMetro,
  isDisplayableDistance,
  mentionsUserCity,
  isValidZip,
  normalizeState,
  resolveUserLocation,
  type GeoCache,
  type GeoDeps,
  type GeoPoint,
  type UserLocation,
} from "../_shared/geo.ts";
import {
  readQuota,
  releaseSearch,
  reserveSearch,
  toQuotaView,
  type Reservation,
} from "../_shared/quota.ts";
import { isApproachingLimit } from "../_shared/plans.ts";

interface SearchRequest {
  query: string;
  /** Optional ZIP from the saved profile; enables exact distances. */
  zipCode?: string;
  city?: string;
  state?: string;
  favoriteStores?: string[];
}

/** Profile row a search requires before it may spend a search credit. */
interface ProfileRow {
  first_name: string | null;
  last_name: string | null;
  city: string | null;
  state: string | null;
  street_address: string | null;
  zip_code: string | null;
}

interface TavilyResult {
  title: string;
  url: string;
  content: string;
  /** Full extracted page content when Tavily can retrieve it. */
  raw_content?: string | null;
  score?: number;
}

interface TavilyResponse {
  results: TavilyResult[];
  answer?: string;
}

type LocationLabel = "local" | "outside-area" | "national" | "store-specific" | "unverified";
type VerificationLabel = "verified" | "partially-verified" | "unverified";

interface DealResult {
  id: string;
  pillar: string;
  pillarLabel: string;
  businessName: string;
  merchant?: string;
  description: string;
  estimatedSavings?: number;
  savingsNote?: string;
  savingsConfidence: Confidence;
  /** True when the source content contained a promo code. */
  hasPromo: boolean;
  /** Sealed handle the client exchanges for the real code after unlocking. */
  promoRef?: string;
  destinationUrl: string;
  sourceUrl: string;
  sourceName: string;
  steps: string[];
  isLocal: boolean;
  distance?: string;
  /** Verified straight-line miles; only set when the deal address and the user's ZIP are both known. */
  distanceMiles?: number;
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
  offerDetails?: string[];
}

const PILLAR_LABELS: Record<string, string> = {
  A: "Coupons & Cash-Back",
  B: "Local Deals & Events",
  C: "Rebates & Loyalty Hacks",
  D: "Strategic Savings Advice",
};

// ---------------------------------------------------------------------------
// Utility helpers
// ---------------------------------------------------------------------------

function extractHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function cleanTitle(title: string): string {
  return title
    .replace(/\s*[|–\-—]\s*.*$/, "")
    .replace(/\s*•\s*.*$/, "")
    .replace(/\s*::\s*.*$/, "")
    .trim()
    .substring(0, 80);
}

/** Deterministic id so the same offer keeps its identity between searches. */
function dealFingerprint(url: string, title: string): string {
  const input = `${url.toLowerCase()}::${title.toLowerCase()}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${hash.toString(16)}`;
}

function truncateDescription(text: string, maxLen = 240): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const truncated = clean.substring(0, maxLen);
  const lastSentence = truncated.lastIndexOf(". ");
  if (lastSentence > maxLen * 0.5) {
    return truncated.substring(0, lastSentence + 1);
  }
  return truncated + "...";
}

// ---------------------------------------------------------------------------
// Merchant extraction
// ---------------------------------------------------------------------------

function extractMerchant(
  result: TavilyResult,
  term: string,
  userLocation?: UserLocation,
): string | undefined {
  const intent = classifySearchIntent(term);
  const businessName = intent.businessName
    ? stripAreaFromBusinessName(intent.businessName, describeUserArea(userLocation ?? { city: "", state: "", point: null, precision: "unknown" }))
    : undefined;
  return extractMerchantName(
    { title: result.title, url: result.url, content: result.content || "" },
    businessName,
  );
}

// ---------------------------------------------------------------------------
// Offer type detection
// ---------------------------------------------------------------------------

/** Pull concise, actionable restrictions and eligibility details from the source. */
function extractOfferDetails(content: string): string[] {
  const sentences = content
    .split(/\n+|(?<=[.!?])\s+/)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter((part) => part.length >= 18 && part.length <= 260);
  const evidence = /minimum purchase|minimum order|orders? over|new customers?|first[- ]time|first order|one per customer|limit(?:ed)? to|while supplies last|participating (?:locations|stores)|online only|in[- ]store only|excludes?|not valid|cannot be combined|cannot be used|subscription|required|membership|required|delivery only|pickup only|valid (?:from|through|until)|expires?\b|redeem(?:able)? (?:online|in store)|promo code|coupon code/i;
  const seen = new Set<string>();
  const details: string[] = [];
  for (const sentence of sentences) {
    if (!evidence.test(sentence)) continue;
    const clean = sentence.replace(/^[-*•\s]+/, "").trim();
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    details.push(clean);
    if (details.length === 3) break;
  }
  return details;
}

function detectOfferType(content: string): string | undefined {
  const lower = content.toLowerCase();
  if (/coupon\s*code|promo\s*code|promo\s*code/.test(lower)) return "Coupon Code";
  if (/cashback|cash\s*back/.test(lower)) return "Cash Back";
  if (/rebate/.test(lower)) return "Rebate";
  if (/bonus\s+(gift\s+)?card/.test(lower)) return "Bonus Gift Card";
  if (/buy\s+one\s+get\s+one|bogo/.test(lower)) return "BOGO";
  if (/happy\s+hour/.test(lower)) return "Happy Hour Special";
  if (/daily\s+special|early\s+bird|kids\s+eat\s+free/.test(lower)) return "Daily Special";
  if (/loyalty|rewards?\s+program|sign\s*up\s*bonus/.test(lower)) return "Loyalty Reward";
  if (/clearance|closeout|final\s*sale/.test(lower)) return "Clearance";
  if (/free\s*shipping/.test(lower)) return "Free Shipping";
  if (/\d{1,2}%\s*off|save\s+\d{1,2}%/.test(lower)) return "Percent Off";
  if (/\$\d+\s*off|save\s*\$/.test(lower)) return "Dollar Off";
  if (/price\s*match/.test(lower)) return "Price Match";
  return undefined;
}

// ---------------------------------------------------------------------------
// Promo code extraction — improved
// ---------------------------------------------------------------------------

function extractPromoCode(content: string, searchTerm = ""): string | undefined {
  // Only accept a code when the source gives a direct redemption instruction.
  // Labels like "Promo code: TAKE" are too easy for scraped snippets to invent.
  const nonCodes = new Set([
    "VIEW", "CLICK", "SHOP", "APPLY", "CLAIM", "COPY", "CODE", "HERE",
    "MORE", "DETAILS", "OFFER", "DEAL", "NOW", "LINK", "VISIT", "READ",
    "SEE", "BUY", "GET", "SAVE", "COUPON", "PROMO", "REDEEM", "UNLOCK",
    "FOR", "AND", "THE", "YOU", "YOUR", "OFF", "NEW", "ALL", "ONE",
    "TWO", "FOUR", "FREE", "USE", "WITH", "FROM", "THIS", "THAT",
    "OUR", "ARE", "CAN", "NOT", "YES", "NO", "TO", "AT", "IN", "ON",
    "ONLINE", "STORE", "MEMBER", "EXTRA", "SPECIAL", "TODAY", "AVAILABLE",
    "EXCLUSIVE", "SELECT", "CLICKING", "SHOPPING", "ORDER", "ORDERS", "WEBSITE",
    "BOX", "TAKE", "TAKEN", "GIVE", "GIVEN", "ENTER", "APPLYING",
  ]);
  const patterns = [
    /\buse\s+(?:the\s+)?(?:(?:promo|coupon)\s+)?code\s+([A-Z0-9]{3,20})\s+(?:at|during)\s+(?:the\s+)?checkout\b/i,
    /\benter\s+(?:the\s+)?(?:(?:promo|coupon)\s+)?code\s+([A-Z0-9]{3,20})\s+(?:at|during)\s+(?:the\s+)?checkout\b/i,
    /\bapply\s+(?:the\s+)?(?:(?:promo|coupon)\s+)?code\s+([A-Z0-9]{3,20})\s+(?:at|during)\s+(?:the\s+)?checkout\b/i,
    /\bredeem\s+(?:the\s+)?(?:(?:promo|coupon)\s+)?code\s+([A-Z0-9]{3,20})\s+(?:at|during)\s+(?:the\s+)?checkout\b/i,
    /\buse\s+(?:the\s+)?(?:(?:promo|coupon)\s+)?code\s+([A-Z0-9]{3,20})\s+when\s+you\s+check\s+out\b/i,
  ];
  const searchTerms = new Set(searchTerm.toUpperCase().match(/[A-Z0-9]{3,}/g) || []);
  for (const pattern of patterns) {
    const match = content.match(pattern);
    if (!match) continue;
    const candidate = match[1].toUpperCase();
    const looksLikeRealCode = candidate.length >= 4 || /\d/.test(candidate);
    if (looksLikeRealCode && !nonCodes.has(candidate) && !searchTerms.has(candidate)) return candidate;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Location detection — evidence-based, not keyword-based
// ---------------------------------------------------------------------------

function detectLocation(
  result: TavilyResult,
  pillar: string,
  zipCode?: string,
  favoriteStores?: string[],
): {
  label: LocationLabel;
  note: string;
  isLocal: boolean;
  distance?: string;
} {
  const content = (result.content || "").toLowerCase();
  const title = (result.title || "").toLowerCase();
  const fullText = `${content} ${title}`;

  // Pillar D (Strategic Savings Advice) is never location-specific
  if (pillar === "D") {
    return {
      label: "unverified",
      note: "Savings strategy — not a location-specific offer",
      isLocal: false,
    };
  }

  // Pillar B (Local Deals) — needs real evidence of local specificity
  if (pillar === "B") {
    // Evidence that a specific store/location is mentioned
    // A ZIP appearing in a result, or generic "near you" copy, is not proof
    // this offer is near the user. Local status comes from assessDealArea
    // comparing a real address to the user's saved city/ZIP (same-metro).
    const hasSpecificLocation = false;

    // Check if a favorite store is specifically mentioned
    const mentionedStores = (favoriteStores || []).filter((store) => {
      const storeLower = store.toLowerCase();
      return content.includes(storeLower) || title.includes(storeLower);
    });

    if (mentionedStores.length > 0 && hasSpecificLocation) {
      return {
        label: "store-specific",
        note: `Available at ${mentionedStores[0]} — location based on search results`,
        isLocal: true,
        // No distance here: only geocoded address evidence may produce miles.
      };
    }

    if (hasSpecificLocation) {
      return {
        label: "local",
        note: zipCode
          ? `Local deal found near ZIP code ${zipCode}`
          : "Local deal found based on your area",
        isLocal: true,
      };
    }

    // Pillar B results without specific location evidence
    return {
      label: "unverified",
      note: "Found in local deals search but no specific store location was identified — verify local availability before visiting",
      isLocal: false,
    };
  }

  // Pillars A and C — coupons and rebates are typically national
  // Check for evidence of geographic restriction
  const hasGeoRestriction =
    /\bonly\s+(?:at|in|available\s+at)\b/.test(fullText) ||
    /select\s+(?:locations|stores|areas)/.test(fullText) ||
    /not\s+(?:available|valid)\s+(?:in|at)\s+(?:all\s+)?(?:locations|stores|areas)/.test(fullText);

  // Check for "participating locations" — means national but local may vary
  const participatingOnly = /participating\s+(?:locations|stores|retailers)/.test(fullText);

  // Check if a specific store chain is the primary subject
  const mentionedStores = (favoriteStores || []).filter((store) => {
    const storeLower = store.toLowerCase();
    return content.includes(storeLower) || title.includes(storeLower);
  });

  if (hasGeoRestriction || participatingOnly) {
    return {
      label: "national",
      note: "National offer — local availability may vary. Check if your local store is participating.",
      isLocal: false,
    };
  }

  if (mentionedStores.length > 0) {
    // The store is mentioned but that doesn't mean the deal is at that specific store
    return {
      label: "national",
      note: `Offer found mentioning ${mentionedStores[0]} — appears to be a national offer. Verify it's available at your local store.`,
      isLocal: false,
    };
  }

  // Default for coupons/rebates: national offer
  return {
    label: "national",
    note: "National offer — local availability may vary",
    isLocal: false,
  };
}

// ---------------------------------------------------------------------------
// Verification logic — based on what evidence the source actually provides
// ---------------------------------------------------------------------------

function assessVerification(
  result: TavilyResult,
  savings: { amount?: number; note: string; confidence: Confidence },
  promoCode: string | undefined,
  expirationDate: string | undefined,
  offerType: string | undefined,
  pillar: string,
): { label: VerificationLabel; note: string } {
  const content = result.content || "";
  const contentLower = content.toLowerCase();

  // Pillar D is advice, not a verifiable deal
  if (pillar === "D") {
    return {
      label: "partially-verified",
      note: "Savings strategy from a web source — advice quality varies. Read the full article for details.",
    };
  }

  // Check for strong evidence: promo code + savings amount + offer type
  const hasPromoCode = !!promoCode;
  const hasDollarSavings = savings.confidence === "high";
  const hasPercentOff = savings.confidence === "medium";
  const hasOfferType = !!offerType;
  const hasExpiration = !!expirationDate;

  // Is this a coupon/deal aggregator page? (RetailMeNot, Slickdeals, etc.)
  const isAggregator = /retailmenot|slickdeals|couponfollow|coupons\.com|dealnews|bradsdeals|groupon|cashbackmonitor/.test(
    result.url.toLowerCase(),
  );

  // Even a well-described code has not been redeemed by Toby. Never label
  // it as verified until a merchant checkout confirms it.
  if (hasPromoCode && hasDollarSavings && hasOfferType) {
    let note = "Source lists a promo code and specific savings amount; Toby has not tested the code at checkout.";
    if (hasExpiration) {
      note += ` Listed expiration: ${expirationDate}.`;
    }
    note += " Confirm the discount on the merchant's checkout page before purchasing.";
    return { label: "partially-verified", note };
  }

  // Has promo code + some offer type (but no exact dollar amount)
  if (hasPromoCode && hasOfferType) {
    let note = "Promo code and offer type found in source, but exact savings could not be confirmed.";
    if (hasExpiration) {
      note += ` Expires ${expirationDate}.`;
    }
    note += " Test the code at checkout to confirm the discount.";
    return { label: "partially-verified", note };
  }

  // Has dollar savings + offer type (but no promo code). The source may
  // substantiate the advertised amount, but Toby cannot test checkout itself.
  if (hasDollarSavings && hasOfferType) {
    let note = `Source lists a specific savings amount and offer type${isAggregator ? " (deal aggregator site)" : ""}; checkout has not been tested.`;
    if (hasExpiration) {
      note += ` Listed expiration: ${expirationDate}.`;
    } else {
      note += " No expiration date found — the offer may have expired.";
    }
    note += " Confirm the offer on the merchant's site before purchasing.";
    return { label: "partially-verified", note };
  }

  // Percentage savings are source-reported, not confirmed at checkout.
  if (hasPercentOff && hasOfferType) {
    let note = `Source lists a percentage discount${isAggregator ? " (deal aggregator site)" : ""}; checkout has not been tested.`;
    if (hasExpiration) {
      note += ` Listed expiration: ${expirationDate}.`;
    } else {
      note += " No expiration date found — the offer may have expired.";
    }
    note += " Confirm the offer on the merchant's site before purchasing.";
    return { label: "partially-verified", note };
  }

  // Has offer type but no specific savings
  if (hasOfferType) {
    let note = `Offer found${isAggregator ? " on deal aggregator site" : ""}, but specific savings details could not be extracted from the source.`;
    if (hasExpiration) {
      note += ` Expires ${expirationDate}.`;
    }
    note += " Click through to check current pricing and offer details.";
    return { label: "partially-verified", note };
  }

  // No specific offer details found at all
  if (contentLower.includes("deal") || contentLower.includes("offer") || contentLower.includes("discount")) {
    return {
      label: "unverified",
      note: "Page mentions deals or offers, but Toby could not extract enough detail to confirm a current offer.",
    };
  }

  return {
    label: "unverified",
    note: "Toby could not extract enough detail to confirm an active offer from this source.",
  };
}

// ---------------------------------------------------------------------------
// Relevance filtering — improved to filter out non-deal pages
// ---------------------------------------------------------------------------

function isRelevant(result: TavilyResult, term: string, pillar: string): boolean {
  return isRelevantSearchResult(
    { title: result.title, url: result.url, content: result.content || "" },
    term,
    pillar,
  );
}

// ---------------------------------------------------------------------------
// Deduplication — filter out offers with the same URL or very similar titles
// ---------------------------------------------------------------------------

function deduplicateDeals(deals: DealResult[]): DealResult[] {
  // Collapse the same coupon syndicated across aggregators and the same
  // business listed twice; distinct offers from one merchant remain.
  return deduplicateOffers(deals);
}

// ---------------------------------------------------------------------------
// Step building — deal-specific
// ---------------------------------------------------------------------------

function buildSteps(
  result: TavilyResult,
  hasPromoCode: boolean,
  pillarLabel: string,
  offerType?: string,
): string[] {
  const hostname = extractHostname(result.url);
  const steps: string[] = [];

  if (pillarLabel === "Strategic Savings Advice") {
    steps.push(`Read the full guide on ${hostname} for detailed savings strategies.`);
    steps.push("Compare prices across multiple retailers before making a purchase.");
    steps.push("Check if your preferred store offers price matching with competitors.");
    return steps;
  }

  if (offerType === "Rebate") {
    steps.push("Check the rebate eligibility requirements and purchase window.");
    if (hasPromoCode) {
      steps.push("Use the revealed code in the merchant’s discount or promo-code field.");
    }
    steps.push("Complete your purchase and save the receipt.");
    steps.push("Submit the rebate form online or by mail within the required timeframe.");
    return steps;
  }

  if (offerType === "BOGO") {
    steps.push("Add two qualifying items to your cart.");
    if (hasPromoCode) {
      steps.push("Use the revealed code in the merchant’s discount or promo-code field.");
    }
    steps.push("Verify the buy-one-get-one discount appears at checkout before paying.");
    return steps;
  }

  if (offerType === "Loyalty Reward") {
    steps.push("Sign up for the store's loyalty or rewards program if you haven't already.");
    steps.push("Check if the offer requires a minimum purchase or specific item.");
    if (hasPromoCode) {
      steps.push("Use the revealed code in the merchant’s discount or promo-code field.");
    }
    steps.push("Complete your purchase using your loyalty account to earn the bonus.");
    return steps;
  }

  if (hasPromoCode) {
    steps.push("Use the revealed code in the merchant’s discount or promo-code field.");
    steps.push("Check that the advertised savings appear in your order total before paying.");
    return steps;
  }

  steps.push("Check the offer conditions Toby extracted and confirm the offer is still active.");
  steps.push("Apply the offer through the merchant’s stated redemption method.");
  steps.push("Confirm the discount appears in your order total before paying.");

  return steps;
}

// ---------------------------------------------------------------------------
// Area assessment — what the UI is allowed to claim about a deal's location
// ---------------------------------------------------------------------------

interface AreaAssessment {
  label: LocationLabel;
  note: string;
  isLocal: boolean;
  distance?: string;
  distanceMiles?: number;
}

/** Per-request geo cache so one search never geocodes the same place twice. */
function memoryGeoCache(): GeoCache {
  const store = new Map<string, GeoPoint>();
  return {
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, point: GeoPoint) => {
      store.set(key, point);
    },
  };
}

/**
 * The user's saved city/state is the baseline for "local":
 *  - a business in another state is labelled `outside-area`, never sold as local;
 *  - miles are only shown when the snippet holds a street address AND the user
 *    saved a ZIP, so both sides are geocoded for real;
 *  - with city/state only we show where the business is and say plainly that an
 *    exact distance needs a ZIP — no invented numbers.
 */
async function assessDealArea(
  content: string,
  resultUrl: string,
  pillar: string,
  location: { label: LocationLabel; note: string; isLocal: boolean },
  userLocation: UserLocation | undefined,
  geoDeps: GeoDeps,
): Promise<AreaAssessment> {
  const base: AreaAssessment = {
    label: location.label,
    note: location.note,
    isLocal: location.isLocal,
  };

  if (!userLocation || pillar === "D") return base;

  const address = extractAddress(content);
  if (!address) {
    // Official location page naming the user's city/state (e.g.
    // hookedonharrys.com/location/ocala) is local evidence even when the
    // snippet carries no street address. No distance is invented.
    if (userLocation.city && userLocation.state &&
        mentionsUserCity(`${content} ${resultUrl}`, userLocation.city, userLocation.state)) {
      return {
        label: "local",
        note: `${userLocation.city}, ${normalizeState(userLocation.state)} — in your city. Exact distance needs a street address in the listing.`,
        isLocal: true,
      };
    }
    return base;
  }

  const userState = normalizeState(userLocation.state || "");
  const userCity = (userLocation.city || "").trim().toLowerCase();
  const sameState = userState.length === 2 && address.state === userState;
  const sameCity =
    sameState && userCity.length > 1 && address.city.toLowerCase() === userCity;
  const where = `${address.city}, ${address.state}`;
  const userArea = describeUserArea(userLocation) || "your saved area";

  if (!sameState) {
    return {
      label: "outside-area",
      note: `Located in ${where} — outside ${userArea}.`,
      isLocal: false,
    };
  }

  const promoted: LocationLabel =
    base.label === "unverified" || base.label === "national" ? "local" : base.label;

  // A matching state alone does not make every business in that state
  // "local". With city-only profile data, compare geocoded points to the
  // saved city centroid for a conservative same-metro decision, but never
  // display mileage from a city centroid.
  if (!canShowExactDistance(userLocation, address)) {
    const needsUserZip = userLocation.precision !== "zip";
    const missingStreetNote = "The listing does not include a street address, so an exact store distance is unavailable.";
    if (sameCity) {
      return {
        label: promoted,
        note: needsUserZip
          ? where + " — in your city. Add a ZIP code in your profile for an exact distance."
          : where + " — in your city. " + missingStreetNote,
        isLocal: true,
      };
    }

    if (!userLocation.point) {
      return {
        label: "unverified",
        note: where + " — in your state, but Toby could not verify whether it is near your city.",
        isLocal: false,
      };
    }

    const cityDistancePoint = await geocodeAddress(address, geoDeps);
    if (!cityDistancePoint) {
      return {
        label: "unverified",
        note: where + " — Toby could not verify whether this is near your saved city.",
        isLocal: false,
      };
    }

    const cityMiles = haversineMiles(userLocation.point, cityDistancePoint);
    if (!isWithinSameMetro(cityMiles)) {
      return {
        label: "outside-area",
        note: needsUserZip
          ? where + " — outside the local area around your saved city. Add a ZIP code for a more precise distance."
          : where + " — outside the local area around your saved city. " + missingStreetNote,
        isLocal: false,
      };
    }

    return {
      label: promoted,
      note: needsUserZip
        ? where + " — within the local area around your saved city. Add a ZIP code for an exact distance."
        : where + " — within the local area around your saved city. " + missingStreetNote,
      isLocal: true,
    };
  }

  const dealPoint = await geocodeAddress(address, geoDeps);
  if (!dealPoint) {
    // No street-level point (and no ZIP-centroid substitute): local only
    // when the city itself matches, with no invented mileage.
    return sameCity
      ? {
          label: promoted,
          note: `${address.line ? `${address.line}, ` : ""}${where} — in your city. Exact distance could not be verified for this listing.`,
          isLocal: true,
        }
      : {
          label: "unverified",
          note: `${where} — Toby could not verify whether this is near your saved city.`,
          isLocal: false,
        };
  }

  const miles = haversineMiles(userLocation.point, dealPoint);
  if (!isDisplayableDistance(miles)) {
    // Same-ZIP/centroid artifact ("0.0 miles away"): keep the local label,
    // suppress the fake precision.
    return {
      label: promoted,
      note: `${address.line ? `${address.line}, ` : ""}${where} — in your ZIP code area.`,
      isLocal: true,
    };
  }
  const distance = `${formatMiles(miles)} miles away`;
  const distanceMiles = Math.round(miles * 10) / 10;

  if (!isWithinSameMetro(miles)) {
    return {
      label: "outside-area",
      note: `${where} — ${distance} from your saved location, outside your local area.`,
      isLocal: false,
      distance,
      distanceMiles,
    };
  }

  const line = address.line ? `${address.line}, ` : "";
  return {
    label: promoted,
    note: `${line}${where} — ${distance} from your saved ZIP ${userLocation.zip}.`,
    isLocal: true,
    distance,
    distanceMiles,
  };
}

// ---------------------------------------------------------------------------
// Main deal extraction
// ---------------------------------------------------------------------------

async function extractDealFromResult(
  result: TavilyResult,
  term: string,
  pillar: string,
  pillarLabel: string,
  index: number,
  secret: string | null,
  userId?: string,
  freeSearchEligible = false,
  zipCode?: string,
  favoriteStores?: string[],
  userLocation?: UserLocation,
  geoDeps: GeoDeps = {},
): Promise<DealResult | null> {
  if (!result.title || !result.url) return null;

  const content = result.content || "";
  const hostname = extractHostname(result.url);
  const savings = extractSavings(content);
  const merchant = extractMerchant(result, term, userLocation);
  const intent = classifySearchIntent(term);
  const namedBusiness = intent.businessName
    ? stripAreaFromBusinessName(intent.businessName, userLocation ? describeUserArea(userLocation) : "")
    : undefined;
  const isNamedResult = !!namedBusiness &&
    isNamedBusinessResult({ title: result.title, url: result.url, content }, namedBusiness);
  const extractedCode = extractPromoCode(content, term);
  // A merchant/store name is not a coupon code, even when a search snippet
  // places it after a misleading "promo code" label.
  const promoCode =
    extractedCode && extractedCode !== merchant?.trim().toUpperCase()
      ? extractedCode
      : undefined;
  const offerType = detectOfferType(content);
  const offerDetails = extractOfferDetails(content);

  // Do not return a business listing or generic article as a savings deal.
  // For coupon, local-deal, and rebate searches, require an actual savings
  // signal or a usable promo code tied to a stated offer. Strategy articles
  // (pillar D) remain informational and are handled separately.
  if (
    pillar !== "D" &&
    savings.confidence === "low" &&
    !(promoCode && offerType) &&
    !hasOfferSignal({ title: result.title, url: result.url, content }) &&
    // The named business's own page is usable without a $ offer (official
    // location/menu/reserve/directions); savings stay honestly null.
    !isNamedResult
  ) {
    return null;
  }

  const expirationDate = extractExpirationDate(content);
  // Expired offers are not deals. Never charge a search to show one.
  if (pillar !== "D" && expirationDate && /may be expired/i.test(expirationDate)) {
    return null;
  }
  const location = detectLocation(result, pillar, zipCode, favoriteStores);
  const area = await assessDealArea(
    content,
    result.url,
    pillar,
    location,
    userLocation,
    geoDeps,
  );
  const addressForMaps = extractAddress(content);
  // Maps only to a real address or business name + city — never a page title.
  const mapsQuery = buildMapsQuery({
    addressLine: addressForMaps?.line,
    addressCity: addressForMaps?.city,
    addressState: addressForMaps?.state,
    merchant,
    businessName: isNamedResult ? namedBusiness : undefined,
    city: userLocation?.city,
    state: userLocation?.state ? normalizeState(userLocation.state) : undefined,
  });
  const mapsUrl = (pillar === "B" || area.isLocal) && mapsQuery
    ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(mapsQuery)}`
    : undefined;
  // "Website" tap only when the source really is the business's own site,
  // not a guide/aggregator page about it.
  const websiteUrl = sourceRank(result.url, intent.chainDomain, namedBusiness, result.title) <= 1 ||
      isOfficialBusinessPage({ title: result.title, url: result.url, content }, namedBusiness, intent.chainDomain)
    ? result.url
    : undefined;

  const verification = assessVerification(
    result,
    savings,
    promoCode,
    expirationDate,
    offerType,
    pillar,
  );

  // The code itself never leaves the server: the client gets a sealed handle it
  // can only exchange for the code through unlock-deal.
  // A code is revealable only when extraction found an explicit merchant-style
  // code pattern AND the same source describes a concrete offer type. This
  // includes partially verified offers (for example, a stated code and % off
  // where the source omits an exact dollar amount). Keep the verification badge
  // honest; do not require a dollar amount to reveal an explicitly sourced code.
  // General savings advice (pillar D) can never create a redeemable code.
  const redeemableCode = promoCode && offerType && pillar !== "D"
    ? promoCode
    : undefined;
  const promoRef =
    redeemableCode && secret
      ? await sealJson(secret, {
          c: redeemableCode,
          u: userId,
          f: freeSearchEligible,
          exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
        })
      : undefined;

  return {
    id: `deal-${pillar}-${dealFingerprint(result.url, result.title)}`,
    pillar,
    pillarLabel,
    businessName: cleanTitle(result.title),
    merchant,
    description: truncateDescription(content) || result.title,
    // Prefer no amount over an unverified one (Dec 23: Harry's $30 x3).
    estimatedSavings: verification.label === "unverified" ? undefined : savings.amount,
    savingsNote: savings.note,
    savingsConfidence: savings.confidence,
    hasPromo: !!redeemableCode,
    promoRef,
    destinationUrl: result.url,
    sourceUrl: result.url,
    sourceName: hostname,
    steps: buildSteps(result, !!redeemableCode, pillarLabel, offerType),
    isLocal: area.isLocal,
    distance: area.distance,
    distanceMiles: area.distanceMiles,
    mapsUrl,
    websiteUrl,
    ...extractActionLinks(content, result.url),
    locationLabel: area.label,
    locationNote: area.note,
    verificationLabel: verification.label,
    verificationNote: verification.note,
    expirationDate,
    offerType,
    offerDetails,
  };
}

// ---------------------------------------------------------------------------
// Per-pillar search
// ---------------------------------------------------------------------------

async function searchPillar(
  tavilyKey: string,
  plan: PillarPlan,
  term: string,
  secret: string | null,
  userId: string,
  freeSearchEligible: boolean,
  zipCode?: string,
  favoriteStores?: string[],
  userLocation?: UserLocation,
  geoDeps: GeoDeps = {},
): Promise<DealResult[]> {
  const searchQuery = plan.query;

  const response = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: tavilyKey,
      query: searchQuery,
      // Spend the deeper retrieval budget where exact deal terms matter most.
      // Coupon/code and local-offer searches get page text; broader advice and
      // rebate discovery stay lightweight to keep shared API costs controlled.
      search_depth: plan.pillar === "A" || plan.pillar === "B" ? "advanced" : "basic",
      max_results: plan.pillar === "B" ? 8 : plan.pillar === "A" ? 6 : 3,
      include_raw_content:
        plan.pillar === "A" || plan.pillar === "B" ? "markdown" : false,
      include_answer: true,
      ...(plan.includeDomains ? { include_domains: plan.includeDomains } : {}),
      ...(plan.excludeDomains.length ? { exclude_domains: plan.excludeDomains } : {}),
    }),
  });

  if (!response.ok) {
    throw new Error(`Search service error: ${response.status}`);
  }

  const data = (await response.json()) as TavilyResponse;
  const deals: DealResult[] = [];

  // Prefer the extracted page body, but retain the search snippet as a fallback.
  // Cap the text sent through extraction so unusually long pages cannot overwhelm
  // a single search request or make deal parsing unnecessarily expensive.
  // Keep the snippet AND the page body: the snippet often carries the street
  // address that raw page text omits (Harry's lost its distance this way).
  const sourceResults = (data.results || []).map((result) => ({
    ...result,
    content: `${result.content || ""}\n${result.raw_content || ""}`.trim().slice(0, 18000),
  }));

  for (let i = 0; i < sourceResults.length; i++) {
    if (!isRelevant(sourceResults[i], term, plan.pillar)) continue;
    const deal = await extractDealFromResult(
      sourceResults[i],
      term,
      plan.pillar,
      PILLAR_LABELS[plan.pillar],
      i,
      secret,
      userId,
      freeSearchEligible,
      zipCode,
      favoriteStores,
      userLocation,
      geoDeps,
    );
    if (deal) deals.push(deal);
  }

  return deals;
}

// ---------------------------------------------------------------------------
// Server handler
// ---------------------------------------------------------------------------

/** Fields a profile must have before a search may run. Street/ZIP stay optional. */
function missingProfileFields(profile: ProfileRow | null): string[] {
  if (!profile) return ["first_name", "last_name", "city", "state"];
  const missing: string[] = [];
  if (!profile.first_name || !profile.first_name.trim()) missing.push("first_name");
  if (!profile.last_name || !profile.last_name.trim()) missing.push("last_name");
  if (!profile.city || !profile.city.trim()) missing.push("city");
  if (!profile.state || !profile.state.trim()) missing.push("state");
  return missing;
}

Deno.serve(async (req: Request) => {
  const cors = resolveCors(req);

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405, cors);
  }

  // Browser callers cross the allowlist above; plain HTTP callers still need a
  // signed-in session because this function spends a real Tavily credit.
  const origin = req.headers.get("Origin");
  if (origin && !cors["Access-Control-Allow-Origin"]) {
    return jsonResponse({ error: "Origin not allowed." }, 403, cors);
  }

  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    return jsonResponse(
      { error: "Please sign in to search.", code: "unauthenticated" },
      401,
      cors,
    );
  }

  let refundOnError: (() => Promise<void>) | null = null;

  try {
    const { query, zipCode, city, state, favoriteStores } = (await req.json()) as SearchRequest;

    if (!query || !query.trim()) {
      return jsonResponse({ error: "Please enter what you're shopping for." }, 400, cors);
    }
    if (query.length > 600) {
      return jsonResponse({ error: "That saved-interest search is too large. Please remove a few interests and try again." }, 400, cors);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const supabase = createClient(supabaseUrl, serviceRoleKey);

    // 1. Whose allowance is this? The caller's own JWT decides — never the
    //    service-role key, which can see every account.
    const { data: userData, error: userError } = await supabase.auth.getUser(token);
    const user = userData?.user;
    if (userError || !user) {
      return jsonResponse(
        { error: "Your session expired. Please sign in again.", code: "unauthenticated" },
        401,
        cors,
      );
    }
    // Owner status comes only from the email on the JWT validated above.
    const isOwner = false;    const term = query.trim();

    // Greetings are handled as conversation, not shopping searches. This path
    // does not reserve a quota slot or call Tavily.
    if (isConversationalQuery(term)) {
      const quotaSnapshot = await readQuota(supabase, user.id, isOwner);
      const quota = quotaSnapshot ? toQuotaView(quotaSnapshot) : null;
      return jsonResponse({
        query: term,
        summary: "Hey! I'm here. What are you shopping for or trying to save on today?",
        deals: [],
        searchQueries: {},
        quota,
        limitNotice: null,
        area: null,
        conversational: true,
      }, 200, cors);
    }

    // 2. A completed profile is required before a search may spend a credit.
    //    Street address and ZIP stay optional, so privacy is never a paywall.
    const { data: profileData, error: profileError } = await supabase
      .from("profiles")
      .select("first_name, last_name, city, state, street_address, zip_code")
      .eq("id", user.id)
      .maybeSingle();

    if (profileError) {
      console.error("profile lookup failed", profileError.message);
      return jsonResponse(
        { error: "Search is temporarily unavailable. Please try again later." },
        503,
        cors,
      );
    }

    const profile = (profileData as ProfileRow | null) ?? null;
    const missingFields = missingProfileFields(profile);
    if (missingFields.length > 0) {
      return jsonResponse(
        {
          error: "Add your name, city and state to your profile so Toby can find deals near you.",
          code: "profile_incomplete",
          missing: missingFields,
        },
        409,
        cors,
      );
    }
    const saved = profile as ProfileRow;

    const allowed = await consumeRateLimit(
      supabase,
      `search:${clientIp(req)}`,
      15,
      5 * 60,
    );
    if (!allowed) {
      return jsonResponse(
        { error: "Too many searches in a row. Please wait a few minutes and try again." },
        429,
        cors,
      );
    }

    // `createClient`'s generic type is deep enough that a structural comparison
    // against SecretStore trips TS2589; the cast is a typing boundary only —
    // SecretStore is exactly the slice getUnlockSecret uses.
    const secret = await getUnlockSecret(supabase as unknown as SecretStore);
    const { data: secretRow, error: secretError } = await supabase
      .from("api_secrets")
      .select("api_key")
      .eq("service", "tavily")
      .maybeSingle();

    if (secretError || !secretRow) {
      return jsonResponse(
        { error: "Search is temporarily unavailable. Please try again later." },
        503,
        cors,
      );
    }
    const tavilyKey = secretRow.api_key;

    const stores =
      favoriteStores && favoriteStores.length > 0
        ? ` at ${favoriteStores.join(", ")}`
        : "";

    // 3. Where is this user? The profile's city/state is the baseline; a ZIP
    //    (saved, or typed for this search) upgrades the answer to real mileage.
    //    Geocoding is cached and free, so a lookup failure only reduces
    //    precision — it never blocks a search.
    const requestedZip = zipCode && isValidZip(zipCode) ? zipCode.trim() : undefined;
    const effectiveZip = requestedZip || saved.zip_code || undefined;
    const geoDeps = { cache: memoryGeoCache() };
    const userLocation = await resolveUserLocation(
      {
        city: (city || saved.city || "").trim(),
        state: (state || saved.state || "").trim(),
        zipCode: effectiveZip,
      },
      geoDeps,
    );
    const areaLabel = describeUserArea(userLocation);

    // 4. Claim one search from the account's monthly Free or Plus allowance BEFORE any paid Tavily
    //    call. The Postgres function is atomic, so two tabs cannot both spend
    //    the same last search.
    let reservation: Reservation;
    try {
      reservation = await reserveSearch(supabase, user.id, isOwner);
    } catch (quotaError) {
      console.error(
        "quota reservation failed",
        quotaError instanceof Error ? quotaError.message : "unknown error",
      );
      return jsonResponse(
        { error: "Search is temporarily unavailable. Please try again later." },
        503,
        cors,
      );
    }

    if (!reservation.allowed) {
      const quota = reservation.quota ? toQuotaView(reservation.quota) : null;
      return jsonResponse(
        {
          error: quota
            ? quota.plan === "free"
              ? quota.periodType === "lifetime"
                ? "You've used all 10 free searches. No charge has been made. Subscribe to Toby Plus for $7.99/month or $59.99/year."
                : "You've used your free searches. No charge has been made. Subscribe to Toby Plus for 50 searches each month."
              : `You've used all ${quota.limit} searches your plan includes this month.`
            : "You've used all your searches for this allowance.",
          code: "search_limit_reached",
          quota,
          area: areaLabel || null,
        },
        402,
        cors,
      );
    }

    // Technical failures and empty results are free: hand the credit back once.
    let charged = true;
    const refund = async () => {
      if (!charged) return;
      charged = false;
      try {
        await releaseSearch(supabase, user.id, reservation.quota.plan, isOwner, reservation.quota.periodStart);
      } catch (releaseError) {
        console.error(
          "quota release failed",
          releaseError instanceof Error ? releaseError.message : "unknown error",
        );
      }
    };
    refundOnError = refund;

    const searchPlan = buildSearchPlan(term, areaLabel, stores);
    const pillarResults = await Promise.allSettled(
      searchPlan.map((plan) =>
        searchPillar(
          tavilyKey,
          plan,
          term,
          secret,
          user.id,
          isOwner || (
            reservation.quota.plan === "free" &&
            reservation.quota.used <= reservation.quota.limit
          ),
          effectiveZip,
          favoriteStores,
          userLocation,
          geoDeps,
        ),
      ),
    );

    const allDeals: DealResult[] = [];
    let allFailed = true;
    for (const result of pillarResults) {
      if (result.status === "fulfilled") {
        allFailed = false;
        allDeals.push(...result.value);
      }
    }

    if (allFailed) {
      await refund();
      return jsonResponse(
        { error: "Search is temporarily unavailable. Please try again in a moment." },
        502,
        cors,
      );
    }

    // Sort BEFORE dedupe so the official/local copy is the one kept and
    // duplicates only enrich it (address/distance/menu/reserve merged in).
    const verificationOrder: Record<VerificationLabel, number> = {
      verified: 0,
      "partially-verified": 1,
      unverified: 2,
    };
    const sortIntent = classifySearchIntent(term);
    const chainDomain = sortIntent.chainDomain;
    const namedForRank = sortIntent.businessName
      ? stripAreaFromBusinessName(sortIntent.businessName, areaLabel)
      : undefined;
    const compareDeals = (a: DealResult, b: DealResult): number => {
      const rankA = sourceRank(a.sourceUrl, chainDomain, namedForRank, a.businessName);
      const rankB = sourceRank(b.sourceUrl, chainDomain, namedForRank, b.businessName);
      // Official chain/named-business page first, then local, then source rank.
      if ((rankA === 0) !== (rankB === 0)) return rankA === 0 ? -1 : 1;
      if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
      if (rankA !== rankB) return rankA - rankB;
      const va = verificationOrder[a.verificationLabel];
      const vb = verificationOrder[b.verificationLabel];
      if (va !== vb) return va - vb;
      if (a.estimatedSavings != null && b.estimatedSavings != null) {
        return b.estimatedSavings - a.estimatedSavings;
      }
      if (a.estimatedSavings != null) return -1;
      if (b.estimatedSavings != null) return 1;
      return 0;
    };
    allDeals.sort(compareDeals);
    const dedupedDeals = deduplicateDeals(allDeals);
    dedupedDeals.sort(compareDeals);

    const pillarsWithResults = [...new Set(searchPlan.map((pl) => pl.pillar))]
      .filter((pillar) => dedupedDeals.some((d) => d.pillar === pillar));

    const dealsWithSavings = dedupedDeals.filter((d) => d.estimatedSavings != null);
    // Never sum savings across results: duplicates/composite pages inflated
    // totals ($101 Harry's, $32.50 for three $5 coupons). Amounts are
    // per-offer and source-reported only.
    const verifiedCount = dedupedDeals.filter((d) => d.verificationLabel === "verified").length;

    let summary: string;
    if (dedupedDeals.length === 0) {
      summary = `Toby searched across all 4 savings pillars for "${term}" but couldn't find any active deals or offers right now. Try a more specific search term, or check back later as new deals appear regularly.`;
    } else if (dealsWithSavings.length > 0) {
      summary = `Toby found ${dedupedDeals.length} result${dedupedDeals.length === 1 ? "" : "s"} for "${term}" across ${pillarsWithResults.length} savings categor${pillarsWithResults.length === 1 ? "y" : "ies"}. ${dealsWithSavings.length} list a specific savings amount in the source${verifiedCount > 0 ? `, and ${verifiedCount} have verified offer details` : ""}. Amounts are per offer, not added together — always verify offers are still active before purchasing.`;
    } else {
      summary = `Toby found ${dedupedDeals.length} possible offer${dedupedDeals.length === 1 ? "" : "s"} for "${term}" across ${pillarsWithResults.length} savings categor${pillarsWithResults.length === 1 ? "y" : "ies"}, but could not confirm a specific dollar savings amount from the available page content. Toby will show the details it could extract; offers should be confirmed before purchase.`;
    }

    const searchQueries: Record<string, string> = {};
    for (const pl of searchPlan) {
      searchQueries[pl.pillar] = searchQueries[pl.pillar]
        ? `${searchQueries[pl.pillar]} | ${pl.query}` : pl.query;
    }

    // A search that found nothing useful costs the user nothing.
    if (dedupedDeals.length === 0) {
      await refund();
    }

    const quotaSnapshot = charged ? reservation.quota : await readQuota(supabase, user.id, isOwner);
    const quota = quotaSnapshot ? toQuotaView(quotaSnapshot) : null;
    const limitNotice = quota && !quota.unlimited
      ? quota.remaining === 0
        ? quota.periodType === "lifetime"
          ? "That was your last free search. No charge has been made."
          : quota.plan === "free"
            ? `That was your last free search this month. Your allowance resets on ${quota.periodEnd}.`
            : `That was your last Toby Plus search this month. Your allowance resets on ${quota.periodEnd}.`
        : isApproachingLimit(quota.plan, quota.remaining)
          ? quota.periodType === "lifetime"
            ? `You have ${quota.remaining} of ${quota.limit} free searches remaining.`
            : `You have ${quota.remaining} of ${quota.limit} searches left this month.`
          : null
      : null;

    return jsonResponse(
      {
        query: term,
        summary,
        deals: dedupedDeals,
        searchQueries,
        quota,
        limitNotice,
        area: areaLabel || null,
        areaPrecision: userLocation.precision,
      },
      200,
      cors,
    );
  } catch (err) {
    if (refundOnError) await refundOnError();
    console.error("search failed", err instanceof Error ? err.message : "unknown error");
    return jsonResponse(
      { error: "Something went wrong during search. Please try again." },
      500,
      cors,
    );
  }
});
