/**
 * Shared search-quality gates for Toby's deal search.
 * Kept free of runtime-specific APIs so the same rules can be tested locally.
 */
export interface SearchResultText {
  title: string;
  url: string;
  content: string;
}

const INTENT_WORDS = new Set([
  "a", "an", "the", "and", "or", "for", "to", "in", "at", "on", "with",
  "near", "nearby", "around", "me", "my", "local", "area", "best", "cheap",
  "cheapest", "affordable", "under", "less", "than", "deal", "deals",
  "discount", "discounts", "coupon", "coupons", "promo", "promos", "code",
  "codes", "offer", "offers", "sale", "sales", "free",
]);

function words(value: string): string[] {
  return value.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}


export function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; }
}

/** Registrable-ish root: restaurants.applebees.com -> applebees.com. */
export function rootDomain(host: string): string {
  const parts = host.replace(/^www\./, "").toLowerCase().split(".").filter(Boolean);
  return parts.length <= 2 ? parts.join(".") : parts.slice(-2).join(".");
}

const SOCIAL_REVIEW_HOSTS = [
  "tiktok.com", "instagram.com", "facebook.com", "pinterest.com", "x.com",
  "twitter.com", "youtube.com", "yelp.com", "tripadvisor.com", "zomato.com",
  "foursquare.com", "nextdoor.com",
];
const GUIDE_HOSTS = ["nears.me", "findglocal.com", "restaurantji.com", "chamberofcommerce.com", "mapquest.com", "yellowpages.com", "superpages.com"];
const AGGREGATOR_HOSTS = [
  "groupon.com", "livingsocial.com", "retailmenot.com", "coupons.com",
  "slickdeals.net", "couponfollow.com", "bradsdeals.com", "restaurant.com",
  "valpak.com", "dealnews.com", "woot.com",
];

function hostMatches(host: string, domains: string[]): boolean {
  const root = rootDomain(host);
  return domains.some((d) => host === d || host.endsWith(`.${d}`) || root === d);
}
export function isSocialOrReviewHost(host: string): boolean { return hostMatches(host, SOCIAL_REVIEW_HOSTS); }
export function isGuideHost(host: string): boolean { return hostMatches(host, GUIDE_HOSTS); }
export function isAggregatorHost(host: string): boolean { return hostMatches(host, AGGREGATOR_HOSTS); }

/**
 * Listicle / index pages ("Happy Hour in Ocala: Times & Deals by Day",
 * "Kids Eat Free in ...", "Monday Food Deals", onlyin<city>.com) mention many
 * businesses and are never the usable deal itself. An official page titled
 * e.g. "IHOP Happy Hour Specials" does not match these anchored patterns.
 */
export function isListicleResult(result: SearchResultText): boolean {
  const host = hostOf(result.url);
  if (/^onlyin[a-z]+\./.test(host) || /dailyeat|eathours/.test(host)) return true;
  const title = (result.title || "").trim();
  if (/^(happy hour|kids eat free|best|top\s+\d+|\d+\s+(best|top|great))\b[^|]*\b(in|near|around)\b/i.test(title)) return true;
  if (/^(monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekday|daily)\s+(food|restaurant|dining)\s+(deals|specials|discounts)\b/i.test(title)) return true;
  if (/\b(deals|specials|happy hour)\s+by\s+day\b/i.test(title)) return true;
  if (/^(best|top)\b.*\b(restaurants|places to eat|happy hours?)\b/i.test(title)) return true;
  return false;
}

/**
 * Sources that are never a usable deal: social posts, review/search pages,
 * coupon indexes and listicles. Guide listings (nears.me etc.) are junk for a
 * generic search but may stay as a named-business fallback carrying the real
 * address/distance when the official page snippet has none; dedupe then
 * merges that address into the official result.
 */
export function isJunkDealSource(result: SearchResultText, namedBusiness = false): boolean {
  const host = hostOf(result.url);
  if (!host) return true;
  if (isSocialOrReviewHost(host)) return true;
  if (hostMatches(host, ["valpak.com"])) return true;
  if (isListicleResult(result)) return true;
  if (!namedBusiness && isGuideHost(host)) return true;
  try {
    const u = new URL(result.url);
    if (/\/search(\/|$)/.test(u.pathname) && isSocialOrReviewHost(host)) return true;
  } catch { /* ignore */ }
  return false;
}

const GENERIC_BUSINESS_WORDS = new Set([
  "the", "and", "bar", "grille", "grill", "restaurant", "restaurants", "cafe",
  "seafood", "steakhouse", "diner", "bakery", "market", "shop", "store",
  "kitchen", "tavern", "pub", "eatery", "bistro",
]);

/** Distinctive name tokens: "Harry's Seafood Bar & Grille Ocala" -> ["harry", "ocala"]. */
export function businessNameTokens(businessName: string): string[] {
  return [...new Set(words(businessName.replace(/['’]s\b/gi, "")).filter((w) => w.length > 2 && !GENERIC_BUSINESS_WORDS.has(w)))];
}

export function matchesNamedBusiness(result: SearchResultText, businessName: string): boolean {
  const tokens = businessNameTokens(businessName);
  if (tokens.length === 0) return false;
  const hay = `${result.title} ${result.url} ${result.content}`.toLowerCase().replace(/['’]/g, "");
  // The distinctive first token (the actual name, not the city) must appear.
  return hay.includes(tokens[0]);
}

export function isNamedBusinessResult(result: SearchResultText, businessName: string): boolean {
  return matchesNamedBusiness(result, businessName) && !isJunkDealSource(result, true);
}

/** Official page of the named/chain business, as opposed to a guide or aggregator. */
export function isOfficialBusinessPage(result: SearchResultText, businessName?: string, chainDomain?: string): boolean {
  const host = hostOf(result.url);
  if (!host || isSocialOrReviewHost(host) || isGuideHost(host) || isAggregatorHost(host) || isListicleResult(result)) return false;
  if (chainDomain && (host === chainDomain || host.endsWith(`.${chainDomain}`))) return true;
  if (!businessName) return false;
  const tokens = businessNameTokens(businessName);
  const hostFlat = host.replace(/[^a-z0-9]/g, "");
  if (tokens[0] && hostFlat.includes(tokens[0])) return true;
  const title = (result.title || "").toLowerCase().replace(/['’]/g, "");
  return !!tokens[0] && title.includes(tokens[0]) && tokens.slice(1).every((t) => title.includes(t) || hostFlat.includes(t));
}

const KNOWN_MERCHANT_NAMES = [
  "Applebee's", "IHOP", "Pizza Hut", "Domino's", "Papa John's", "Little Caesars",
  "McDonald's", "Burger King", "Wendy's", "Taco Bell", "KFC", "Subway",
  "Olive Garden", "Outback Steakhouse", "Chili's", "Denny's", "Starbucks",
  "Dunkin'", "Walmart", "Target", "Amazon", "Best Buy", "Costco", "Kroger",
  "Dollar General", "Dollar Tree", "Family Dollar", "Walgreens", "CVS",
  "Home Depot", "Lowe's", "Macy's", "Kohl's", "TJ Maxx", "Marshalls", "Ross",
  "Aldi", "Trader Joe's", "Publix", "Safeway", "Sam's Club", "BJ's",
  "Rite Aid", "Staples", "Office Depot", "Big Lots", "Five Below", "IKEA",
  "Nordstrom", "Gap", "Old Navy",
];

/**
 * Real merchant name, never a truncation: "at The Black Sheep on Broadway"
 * stays whole and "Applebee's" keeps its apostrophe-s (the old two-word
 * capitalised pattern produced "The Black" and "Applebee").
 */
export function extractMerchantName(result: SearchResultText, businessName?: string): string | undefined {
  const title = result.title || "";
  const content = result.content || "";
  if (businessName && matchesNamedBusiness(result, businessName)) {
    // Drop a trailing city token the user typed ("... Grille Ocala") only when
    // the page itself does not use it as part of the name in its title.
    return businessName.trim();
  }
  for (const name of KNOWN_MERCHANT_NAMES) {
    const re = new RegExp(`\\b${name.replace(/['’]/g, "['’]").replace(/\s+/g, "\\s+")}\\b`, "i");
    if (re.test(title) || re.test(content)) return name;
  }
  const atMatch = `${title}. ${content}`.match(/\bat\s+((?:The\s+)?[A-Z][A-Za-z'’&-]+(?:\s+(?:[A-Z][A-Za-z'’&-]+|on|and|&)){0,4})/);
  if (atMatch) {
    const name = atMatch[1].replace(/\s+(on|and|&)$/i, "").replace(/-+$/, "").trim();
    // A single bare word after "at" is usually a place ("at Ocala"), not a
    // business; possessives ("at Harry's") and multi-word names are fine.
    if (!/^(the\s+)?(participating|select|your|a|an)$/i.test(name) && name.length >= 3 &&
        (name.includes(" ") || /['’]/.test(name))) return name;
  }
  // Business-name title ("Carrabba's Italian Grill", "18 South Restaurant
  // & Saloon", "La Cuisine" in "Reservations | La Cuisine") beats a domain guess.
  for (const segment of title.split(/\s*(?:\||::|•)\s*/).map((part) => part.trim())) {
    if (/^(?:[A-Z0-9][A-Za-z0-9'’&-]*)(?:\s+(?:[A-Z][A-Za-z'’&-]+|on|and|&)){1,5}$/.test(segment) &&
        !/^(best|top|reservations?|events?|menu|specials?|home|welcome)\b/i.test(segment) &&
        !isListicleResult(result)) return segment;
  }
  const host = hostOf(result.url);
  if (host && !isSocialOrReviewHost(host) && !isGuideHost(host) && !isAggregatorHost(host) && !isListicleResult(result)) {
    const core = rootDomain(host).split(".")[0];
    if (core.length >= 3) return core.charAt(0).toUpperCase() + core.slice(1);
  }
  return undefined;
}

/**
 * Maps destination: a real street address, or business name + city.
 * Never a page title ("Happy Hour in Ocala, FL: Times & Deals by Day").
 */
export function buildMapsQuery(input: {
  addressLine?: string; addressCity?: string; addressState?: string;
  merchant?: string; businessName?: string; city?: string; state?: string;
}): string | undefined {
  if (input.addressLine && input.addressCity && input.addressState) {
    return `${input.addressLine}, ${input.addressCity}, ${input.addressState}`;
  }
  const name = (input.businessName || input.merchant || "").trim();
  if (!name || !input.city || !input.state) return undefined;
  if (/^(happy hour|kids eat free|best|top|\d+)\b/i.test(name) || /\b(deals|specials)\s+(in|by)\b/i.test(name)) return undefined;
  const city = input.city.trim();
  const nameNoCity = name.replace(new RegExp(`\\s+${city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"), "").trim();
  return `${nameNoCity || name}, ${city}, ${input.state.trim()}`;
}

/**
 * Card title from a page title: pick the segment that names the business,
 * not a bare city or page label ("Ocala | Harry's Seafood Bar & Grille"
 * must not display as "Ocala"; "Reservations | La Cuisine" not as
 * "Reservations").
 */
export function cleanBusinessTitle(title: string): string {
  const segments = title.split(/\s*(?:\||::|•)\s*/).map((part) => part.trim()).filter(Boolean);
  const weak = (seg: string) =>
    seg.split(/\s+/).length < 2 ||
    /^(reservations?|events?|menu|menus|specials?|home|welcome|locations?|contact|about)$/i.test(seg);
  const chosen = segments.find((seg) => !weak(seg)) || segments[0] || title.trim();
  return chosen.replace(/\s+[–—-]\s+.*$/, "").trim().substring(0, 80) || title.trim().substring(0, 80);
}

/**
 * Require the actual shopping subject to match, not merely a filler word such
 * as "near" or "deals". Multi-part product names need at least two matches.
 */
export function isRelevantSearchResult(
  result: SearchResultText,
  term: string,
  pillar: string,
  userCity?: string,
): boolean {
  const title = result.title || "";
  const content = result.content || "";
  const combined = `${title} ${content}`;
  const ignored = INTENT_WORDS;
  const available = new Set(words(combined));
  // My Deals sends a compact comma-separated list. A result only needs to
  // match one saved interest, rather than two words from the entire list.
  const interestTerms = term.split(",").map((part) => part.trim()).filter(Boolean);
  const candidates = interestTerms.length > 1 ? interestTerms : [term];
  const matchesCandidate = candidates.some((candidate) => {
    const queryWords = [...new Set(words(candidate).filter((word) => word.length > 2 && !ignored.has(word)))];
    const fallbackWords = [...new Set(words(candidate).filter((word) => word.length > 2))];
    const requiredWords = queryWords.length > 0 ? queryWords : fallbackWords;
    if (requiredWords.length === 0) return true;
    const matched = requiredWords.filter((word) => available.has(word)).length;
    const minimum = requiredWords.length === 1 ? 1 : Math.min(2, requiredWords.length);
    return matched >= minimum;
  });
  const intent = classifySearchIntent(term);
  const namedMatch = !!intent.businessName && isNamedBusinessResult(result, intent.businessName);
  if (intent.businessName && !matchesNamedBusiness(result, intent.businessName)) return false;
  if (!matchesCandidate && !namedMatch) return false;
  // Social/review/listicle/index sources are never a usable deal (Dec 23 v38:
  // TikTok, onlyinocala listicles, Yelp search + wrong-city Yelp, Instagram
  // and Valpak all surfaced). Guide listings survive only as a named fallback.
  if ((pillar !== "D" || intent.dealIntent) && isJunkDealSource(result, !!intent.businessName)) return false;
  // A guide listing for a named business is only a fallback for the user's
  // own city; a wrong-city guide (Harry's St. Augustine for an Ocala user)
  // is junk, not a national offer.
  if (intent.businessName && userCity && isGuideHost(hostOf(result.url)) &&
      !`${result.title} ${result.url}`.toLowerCase().includes(userCity.trim().toLowerCase())) return false;

  const junkPatterns = [
    /404|not found|page not found|access denied|suspended domain/i,
    /pinterest|facebook\.com\/(posts|photos)/i,
    /login|sign\s*in\s*to\s*(?:continue|view)/i,
    /are\s+you\s+a\s+robot|captcha/i,
  ];
  // Dec 23 live test: news, blogs, aggregator index/listing pages and foreign
  // coupon pages are not usable deals for a US customer. Pillar D advice is
  // exempt only for non-deal queries; on a deal search a blog is junk in any
  // pillar (rerun: "Eating Out on a Budget" was the sole dinner result).
  if (pillar !== "D" || classifySearchIntent(term).dealIntent) {
    if (isBlogNewsAdvice(result)) return false;
    const url = result.url.toLowerCase();
    if (/\.(co\.uk|com\.au|ca|de|fr|in)(\/|$)/.test(url) || /groupon\.co\.uk/.test(url)) return false;
    if (/£|\bUK\b.*\b(codes|deals|offers)\b/i.test(`${title} ${content}`)) return false;
    if (/\/(news|blog|blogs|article|articles|stories)\//.test(url)) return false;
    if (/^\d+\s+(verified\s+)?.*(promo codes|coupons|discount codes)/i.test(title)) return false;
    if (/groupon\.com\/local\//.test(url) || /\/(coupons|promo-codes|discount-codes)\/?$/.test(url)) return false;
    if (/\b(opens|opening|now open|grand opening)\b/i.test(title) && !/\$|%\s*off|coupon|promo/i.test(combined)) return false;
  }
  if (junkPatterns.some((pattern) => pattern.test(title) || pattern.test(result.url))) {
    return false;
  }

  if (pillar !== "D" && !namedMatch) {
    const dealTerms = /deal|offer|discount|sale|save|special|coupon|promo|rebate|clearance|bogo|cashback|cash\s*back|off\b/i;
    if (!dealTerms.test(combined)) return false;
  }
  // A named business's own page is the answer the user asked for even when it
  // carries no deal wording or $ amount (v38 lost hookedonharrys.com/location/
  // ocala exactly this way); savings stay honestly null in that case.
  return content.trim().length >= (namedMatch ? 30 : 50);
}

/** Remove only repeated source URLs, never every offer from a similarly named merchant. */
export function deduplicateBySourceUrl<T extends { sourceUrl: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  const output: T[] = [];

  for (const item of items) {
    let key = item.sourceUrl.trim().toLowerCase();
    try {
      const url = new URL(item.sourceUrl);
      url.hash = "";
      url.hostname = url.hostname.replace(/^www\./, "");
      for (const param of [...url.searchParams.keys()]) {
        if (/^(utm_.+|gclid|fbclid|ref|source)$/i.test(param)) {
          url.searchParams.delete(param);
        }
      }
      url.pathname = url.pathname.replace(/\/+$/, "") || "/";
      key = url.toString().toLowerCase();
    } catch {
      key = key.replace(/\/+$/, "");
    }

    if (!key || seen.has(key)) continue;
    seen.add(key);
    output.push(item);
  }

  return output;
}

/** Conversational queries must never consume a search or return deal junk. */
export function isConversationalQuery(value: string): boolean {
  const normalized = value.toLowerCase().replace(/[’]/g, "'").replace(/[.,!?;:]+/g, " ").replace(/\s+/g, " ").trim();
  if (!normalized) return false;
  // Any shopping intent means it is a real search, even with a greeting.
  if (/\b(deal|deals|discount|coupon|promo|offer|offers|sale|cheap|price|buy|shop|shopping|find|looking|need|want|restaurant|pizza|dinner|lunch|food|save|savings)\b/.test(normalized)) return false;
  const stripped = normalized.replace(/\b(toby|buddy|there)\b/g, " ").replace(/\s+/g, " ").trim();
  return /^(?:hey|hi|hello|yo|howdy|good morning|good afternoon|good evening|good night|what's up|what is up|how are you|how's it going|how is it going|thanks|thank you|who are you|what can you do|are you there|you there)(?:\s+(?:hey|hi|hello|yo|howdy|good morning|good afternoon|good evening|what's up|what is up|how are you|how's it going|how is it going|thanks|thank you))*$/.test(stripped);
}

export interface OfferLike {
  sourceUrl: string;
  businessName?: string;
  merchant?: string;
  estimatedSavings?: number;
  savingsNote?: string;
  offerType?: string;
  isLocal?: boolean;
  distance?: string;
  distanceMiles?: number;
  mapsUrl?: string;
  websiteUrl?: string;
  menuUrl?: string;
  reservationUrl?: string;
  expirationDate?: string;
  locationLabel?: string;
  locationNote?: string;
}

function normKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * Collapse the same offer repeated across aggregators/social pages, and the
 * same business listed twice. Distinct offers (different amount or clearly
 * different title) from one merchant remain.
 */
export function deduplicateOffers<T extends OfferLike>(items: T[]): T[] {
  const byUrl = deduplicateBySourceUrl(items);
  const output: T[] = [];

  const identityTokens = (item: T): string[] =>
    businessNameTokens(`${item.merchant || ""} ${item.businessName || ""}`);
  const sameBusiness = (a: T, b: T): boolean => {
    const hostA = hostOf(a.sourceUrl);
    const hostB = hostOf(b.sourceUrl);
    const tokensA = identityTokens(a);
    const tokensB = new Set(identityTokens(b));
    const shared = tokensA.filter((t) => tokensB.has(t));
    // Same official domain + a shared name token: events page + homepage of
    // one restaurant, chain location page + chain specials page.
    if (hostA && rootDomain(hostA) === rootDomain(hostB) &&
        !isAggregatorHost(hostA) && !isGuideHost(hostA) && shared.length >= 1) return true;
    // Same local business via official site + guide listing: merge so the
    // guide's real address/distance enriches the official result instead of
    // showing the business twice. National chain coupon vs official page is
    // NOT merged (both would have to be local).
    if (a.isLocal && b.isLocal && shared.length >= 1 &&
        normKey(a.merchant || "") && normKey(a.merchant || "") === normKey(b.merchant || "")) return true;
    const titleA = normKey(a.businessName || "");
    if (titleA && titleA === normKey(b.businessName || "")) return true;
    const core = (item: T) => normKey(item.businessName || "").split(" ").filter((w) => w.length > 2).slice(0, 4).join(" ");
    const coreA = core(a);
    if (coreA.split(" ").length >= 3 && coreA === core(b)) return true;
    return false;
  };
  const sameOffer = (a: T, b: T): boolean => {
    const merchant = normKey(a.merchant || "");
    return !!merchant && merchant === normKey(b.merchant || "") &&
      a.estimatedSavings != null && a.estimatedSavings === b.estimatedSavings &&
      normKey(a.offerType || "") === normKey(b.offerType || "");
  };
  const mergeInto = (kept: T, dup: T): void => {
    const k = kept as OfferLike;
    const d = dup as OfferLike;
    if (k.distance == null && d.distance != null && d.locationNote) k.locationNote = d.locationNote;
    for (const field of ["distance", "distanceMiles", "mapsUrl", "websiteUrl", "menuUrl", "reservationUrl", "expirationDate", "offerType"] as const) {
      if (k[field] == null && d[field] != null) (k as unknown as Record<string, unknown>)[field] = d[field];
    }
    if (k.estimatedSavings == null && d.estimatedSavings != null) {
      k.estimatedSavings = d.estimatedSavings;
      if (d.savingsNote) k.savingsNote = d.savingsNote;
    }
    if (!k.isLocal && d.isLocal) {
      k.isLocal = true;
      if (d.locationLabel) k.locationLabel = d.locationLabel;
      if (d.locationNote) k.locationNote = d.locationNote;
    }
  };

  for (const item of byUrl) {
    const existing = output.find((kept) => {
      // Distinct explicit offers from one business stay distinct.
      const distinctAmounts = kept.estimatedSavings != null && item.estimatedSavings != null &&
        kept.estimatedSavings !== item.estimatedSavings;
      if (distinctAmounts && !sameOffer(kept, item)) {
        // Still collapse a pure business-listing duplicate (same domain)
        // only when neither side is a priced offer; priced ones remain.
        return false;
      }
      return sameOffer(kept, item) || sameBusiness(kept, item);
    });
    if (existing) { mergeInto(existing, item); continue; }
    output.push({ ...item });
  }
  return output;
}

// --- Dec 23 rerun: retrieval, not just filtering ---
// PR #91 cleaned junk but Toby still did not FIND good local deals: pillar D
// advice ran on deal searches (dinner = 1 blog), queries invited aggregators,
// and official chain/local pages were neither targeted nor ranked first.

export const KNOWN_CHAINS: Record<string, string> = {
  "pizza hut": "pizzahut.com", "dominos": "dominos.com", "domino's": "dominos.com",
  "papa johns": "papajohns.com", "papa john's": "papajohns.com",
  "little caesars": "littlecaesars.com", "mcdonalds": "mcdonalds.com",
  "mcdonald's": "mcdonalds.com", "burger king": "bk.com", "wendys": "wendys.com",
  "wendy's": "wendys.com", "taco bell": "tacobell.com", "kfc": "kfc.com",
  "subway": "subway.com", "olive garden": "olivegarden.com",
  "outback steakhouse": "outback.com", "outback": "outback.com",
  "applebees": "applebees.com", "applebee's": "applebees.com",
  "chilis": "chilis.com", "chili's": "chilis.com", "ihop": "ihop.com",
  "dennys": "dennys.com", "denny's": "dennys.com", "starbucks": "starbucks.com",
  "dunkin": "dunkindonuts.com", "walmart": "walmart.com", "target": "target.com",
  "kroger": "kroger.com", "publix": "publix.com", "cvs": "cvs.com",
  "walgreens": "walgreens.com", "home depot": "homedepot.com",
  "lowes": "lowes.com", "lowe's": "lowes.com", "best buy": "bestbuy.com",
};

export interface SearchIntent {
  dealIntent: boolean;
  localFood: boolean;
  chain?: string;
  chainDomain?: string;
  businessName?: string;
}

export function classifySearchIntent(term: string): SearchIntent {
  const lower = term.toLowerCase().trim();
  const localFood = /\b(dinner|lunch|breakfast|brunch|restaurant|restaurants|food|eat|eating|happy hour|pizza|burger|taco|sushi|seafood|steakhouse|cafe|coffee|bakery|bar and grille|grille|diner)\b/.test(lower);
  const dealIntent = localFood || /\b(deal|deals|discount|coupon|promo|offer|offers|sale|special|specials|cheap|save|savings|rebate|clearance)\b/.test(lower);
  let chain: string | undefined;
  for (const name of Object.keys(KNOWN_CHAINS)) {
    if (lower.includes(name)) { chain = name; break; }
  }
  // Named business: strip deal/location filler; what remains with a proper
  // name shape (apostrophe, grille/cafe/etc, or 2+ capitalized words in the
  // original query) is treated as a specific business to look up directly.
  const stripped = term
    .replace(/\b(deals?|discounts?|coupons?|promos?|offers?|specials?|near me|nearby|in|at|the|best|cheap)\b/gi, " ")
    .replace(/\s+/g, " ").trim();
  const capitalized = (term.match(/\b[A-Z][a-z']+/g) ?? []).length;
  const businessName = !chain && stripped.length >= 3 &&
    (/['’]/.test(stripped) || /\b(grille|grill|cafe|restaurant|seafood|steakhouse|diner|bakery|market|shop|store)\b/i.test(stripped) || capitalized >= 2)
    ? stripped : undefined;
  return { dealIntent, localFood, chain, chainDomain: chain ? KNOWN_CHAINS[chain] : undefined, businessName };
}

export interface PillarPlan {
  pillar: string;
  query: string;
  includeDomains?: string[];
  excludeDomains: string[];
}

const JUNK_DOMAINS = [
  "dealnews.com", "medium.com", "substack.com", "wordpress.com",
  "blogspot.com", "github.io", "pinterest.com", "facebook.com",
  "tiktok.com", "instagram.com", "yelp.com", "tripadvisor.com",
  "valpak.com", "x.com", "youtube.com", "dailyeathours.com", "onlyinocala.com",
];

/** "Harry's Seafood Bar & Grille Ocala" + "Ocala, FL" -> "Harry's Seafood Bar & Grille". */
export function stripAreaFromBusinessName(businessName: string, areaLabel: string): string {
  let name = businessName.trim();
  const [city, state] = areaLabel.split(",").map((part) => part.trim());
  for (const part of [state, city]) {
    if (part) name = name.replace(new RegExp(`\\s+${part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"), "").trim();
  }
  return name || businessName.trim();
}

export function buildSearchPlan(term: string, areaLabel: string, stores: string, year = new Date().getUTCFullYear()): PillarPlan[] {
  const intent = classifySearchIntent(term);
  const area = areaLabel || "";
  const plans: PillarPlan[] = [];
  if (intent.chainDomain) {
    plans.push({ pillar: "A", query: `${intent.chain} official deals offers specials coupons ${year}`, includeDomains: [intent.chainDomain], excludeDomains: JUNK_DOMAINS });
    plans.push({ pillar: "B", query: `${intent.chain} ${area} deals specials locations hours`.trim(), excludeDomains: JUNK_DOMAINS });
    plans.push({ pillar: "C", query: `${intent.chain} rewards loyalty program offers sign up bonus`, excludeDomains: JUNK_DOMAINS });
  } else if (intent.businessName) {
    // Official page first: quote the business name WITHOUT the city inside
    // the quotes and without deal words forcing coupon/listicle pages
    // (v38 quoted "...Grille Ocala" + deals and lost the official site).
    const name = stripAreaFromBusinessName(intent.businessName, area);
    plans.push({ pillar: "B", query: `"${name}" ${area} official website location address hours`.trim(), excludeDomains: JUNK_DOMAINS });
    plans.push({ pillar: "B", query: `"${name}" ${area} menu reservations happy hour specials`.trim(), excludeDomains: JUNK_DOMAINS });
    plans.push({ pillar: "A", query: `"${name}" deals specials gift card offer ${year}`, excludeDomains: JUNK_DOMAINS });
  } else if (intent.localFood) {
    plans.push({ pillar: "B", query: `${area} restaurant dinner specials happy hour deals official restaurant specials`.trim(), excludeDomains: JUNK_DOMAINS });
    plans.push({ pillar: "B", query: `${area} local restaurant specials happy hour menu reservations official sites`.trim(), excludeDomains: JUNK_DOMAINS });
    plans.push({ pillar: "A", query: `restaurant chain dinner deals coupons official offers ${year}${stores}`, excludeDomains: JUNK_DOMAINS });
  } else {
    plans.push({ pillar: "A", query: `${term} coupon code promo code discount official offers terms ${stores} ${year}`, excludeDomains: JUNK_DOMAINS });
    plans.push({ pillar: "B", query: `${term} local deals in-store specials near ${area}${stores}`.trim(), excludeDomains: JUNK_DOMAINS });
    plans.push({ pillar: "C", query: `${term} manufacturer rebate loyalty program rewards sign up bonus`, excludeDomains: JUNK_DOMAINS });
  }
  // Advice (pillar D) only when the user did not ask for a deal. Running it on
  // "dinner deals" is how a budget blog became the only result.
  if (!intent.dealIntent) {
    plans.push({ pillar: "D", query: `how to save money on ${term} price match negotiation cheaper alternatives`, excludeDomains: [] });
  }
  return plans;
}

export function isBlogNewsAdvice(result: SearchResultText): boolean {
  const url = result.url.toLowerCase();
  let host = "";
  try { host = new URL(result.url).hostname.replace(/^www\./, ""); } catch { /* ignore */ }
  if (/(^|\.)(github\.io|medium\.com|substack\.com|wordpress\.com|blogspot\.com)$/.test(host)) return true;
  if (/^(blog|news)\./.test(host)) return true;
  if (/\/(blog|blogs|news|article|articles|stories|advice|tips|guide|guides)\//.test(url)) return true;
  if (/(dealnews|pizzahutsmenu|menus?blog|couponblog)/.test(host)) return true;
  if (isListicleResult(result) || isSocialOrReviewHost(host)) return true;
  if (/\b(eating out on a budget|how to save|money-saving tips|budget tips)\b/i.test(result.title)) return true;
  return false;
}

/** Lower is better: official chain/named business, other business, aggregator/guide, blog/listicle/social. */
export function sourceRank(url: string, chainDomain?: string, businessName?: string, title = ""): number {
  const host = hostOf(url);
  if (!host) return 3;
  if (isOfficialBusinessPage({ title, url, content: "" }, businessName, chainDomain)) return 0;
  if (isBlogNewsAdvice({ title, url, content: "" }) || isSocialOrReviewHost(host) || isListicleResult({ title, url, content: "" })) return 3;
  if (isAggregatorHost(host) || isGuideHost(host)) return 2;
  return 1;
}

/** A real offer signal on an official/local page, even without a $ amount. */
export function hasOfferSignal(result: SearchResultText): boolean {
  const url = result.url.toLowerCase();
  if (/\/(deals?|specials?|offers?|coupons?|promotions?|happy-hour|rewards?)(\/|$|\?)/.test(url)) return true;
  return /\b(happy hour|daily special|early bird|kids eat free|buy one get one|bogo|free (appetizer|dessert|entree|entrée|shipping)|\d{1,3}%\s*off|\$\s*\d+(\.\d{2})?\s*off|limited[- ]time offer|special offer)\b/i.test(`${result.title} ${result.content}`);
}

/** Real menu/reservation links found in page content. Never invented:
 * only links actually present (absolute or relative) or the source page
 * itself when it is the menu/reservation page. */
export function extractActionLinks(content: string, baseUrl: string): { menuUrl?: string; reservationUrl?: string } {
  const out: { menuUrl?: string; reservationUrl?: string } = {};
  const consider = (text: string, rawUrl: string) => {
    let url: string;
    try { url = new URL(rawUrl, baseUrl).toString(); } catch { return; }
    const host = hostOf(url);
    if (/google\.com$/.test(host) || isSocialOrReviewHost(host)) return;
    if (/\.(png|jpe?g|gif|svg|webp|ico|css|js)(\?|$)/i.test(url)) return;
    const hay = `${text} ${url}`.toLowerCase();
    if (!out.menuUrl && (/\bmenus?\b/.test(hay) || /\/(menus?)(\/|$|\?)/.test(url.toLowerCase()))) out.menuUrl = url;
    if (!out.reservationUrl && (/\b(reserv\w*|book a table|make a reservation)\b/.test(hay) ||
        /(opentable|resy|sevenrooms|exploretock)\.com/.test(host) ||
        /\/(reservations?|reserve)(\/|$|\?)/.test(url.toLowerCase()))) out.reservationUrl = url;
  };
  for (const m of content.matchAll(/\[([^\]]{1,80})\]\(([^)\s]+)\)/g)) consider(m[1], m[2]);
  for (const m of content.matchAll(/href=["']([^"']+)["'][^>]*>([^<]{1,80})</gi)) consider(m[2], m[1]);
  consider("", baseUrl);
  return out;
}
