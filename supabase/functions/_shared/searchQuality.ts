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

/**
 * Require the actual shopping subject to match, not merely a filler word such
 * as "near" or "deals". Multi-part product names need at least two matches.
 */
export function isRelevantSearchResult(
  result: SearchResultText,
  term: string,
  pillar: string,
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
  if (!matchesCandidate) return false;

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

  if (pillar !== "D") {
    const dealTerms = /deal|offer|discount|sale|save|special|coupon|promo|rebate|clearance|bogo|cashback|cash\s*back|off\b/i;
    if (!dealTerms.test(combined)) return false;
  }

  return content.trim().length >= 50;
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
  offerType?: string;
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
  const seen = new Set<string>();
  const output: T[] = [];
  for (const item of byUrl) {
    const merchant = normKey(item.merchant || "");
    const title = normKey(item.businessName || "");
    const amount = item.estimatedSavings != null ? String(item.estimatedSavings) : "";
    const keys: string[] = [];
    if (title) keys.push(`title:${title}`);
    // Same merchant + same dollar amount + same offer type = same coupon
    // syndicated across Groupon/LivingSocial/etc.
    if (merchant && amount) keys.push(`offer:${merchant}:${amount}:${normKey(item.offerType || "")}`);
    // Same business name core (first 4 significant words) = duplicate listing
    const core = title.split(" ").filter((w) => w.length > 2).slice(0, 4).join(" ");
    if (core.split(" ").length >= 3) keys.push(`biz:${core}:${amount}`);
    if (keys.some((k) => seen.has(k))) continue;
    keys.forEach((k) => seen.add(k));
    output.push(item);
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
];

export function buildSearchPlan(term: string, areaLabel: string, stores: string, year = new Date().getUTCFullYear()): PillarPlan[] {
  const intent = classifySearchIntent(term);
  const area = areaLabel || "";
  const plans: PillarPlan[] = [];
  if (intent.chainDomain) {
    plans.push({ pillar: "A", query: `${intent.chain} official deals offers specials coupons ${year}`, includeDomains: [intent.chainDomain], excludeDomains: JUNK_DOMAINS });
    plans.push({ pillar: "B", query: `${intent.chain} ${area} deals specials locations hours`.trim(), excludeDomains: JUNK_DOMAINS });
    plans.push({ pillar: "C", query: `${intent.chain} rewards loyalty program offers sign up bonus`, excludeDomains: JUNK_DOMAINS });
  } else if (intent.businessName) {
    plans.push({ pillar: "B", query: `"${intent.businessName}" ${area} specials deals happy hour official site address hours`.trim(), excludeDomains: JUNK_DOMAINS });
    plans.push({ pillar: "A", query: `"${intent.businessName}" coupon discount offer special ${year}`, excludeDomains: JUNK_DOMAINS });
  } else if (intent.localFood) {
    plans.push({ pillar: "B", query: `${area} restaurant dinner specials happy hour deals official restaurant specials`.trim(), excludeDomains: JUNK_DOMAINS });
    plans.push({ pillar: "B", query: `${area} local restaurant deals coupons specials eat local`.trim(), excludeDomains: JUNK_DOMAINS });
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
  if (/\b(eating out on a budget|how to save|money-saving tips|budget tips)\b/i.test(result.title)) return true;
  return false;
}

/** Lower is better: official chain, other business/official, aggregator, blog/news. */
export function sourceRank(url: string, chainDomain?: string): number {
  let host = "";
  try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { return 3; }
  if (chainDomain && (host === chainDomain || host.endsWith(`.${chainDomain}`))) return 0;
  if (isBlogNewsAdvice({ title: "", url, content: "" })) return 3;
  if (/(groupon|livingsocial|retailmenot|coupons\.com|slickdeals|tripadvisor|yelp|couponfollow|bradsdeals|restaurant\.com)/.test(host)) return 2;
  return 1;
}

/** A real offer signal on an official/local page, even without a $ amount. */
export function hasOfferSignal(result: SearchResultText): boolean {
  const url = result.url.toLowerCase();
  if (/\/(deals?|specials?|offers?|coupons?|promotions?|happy-hour|rewards?)(\/|$|\?)/.test(url)) return true;
  return /\b(happy hour|daily special|early bird|kids eat free|buy one get one|bogo|free (appetizer|dessert|entree|entrée|shipping)|\d{1,3}%\s*off|\$\s*\d+(\.\d{2})?\s*off|limited[- ]time offer|special offer)\b/i.test(`${result.title} ${result.content}`);
}

/** Real menu/reservation/order links found in page content. Never invented. */
export function extractActionLinks(content: string, baseUrl: string): { menuUrl?: string; reservationUrl?: string } {
  const out: { menuUrl?: string; reservationUrl?: string } = {};
  const links: Array<{ text: string; url: string }> = [];
  for (const m of content.matchAll(/\[([^\]]{1,60})\]\((https?:\/\/[^)\s]+)\)/g)) links.push({ text: m[1], url: m[2] });
  for (const m of content.matchAll(/href=["'](https?:\/\/[^"']+)["'][^>]*>([^<]{1,60})</gi)) links.push({ text: m[2], url: m[1] });
  for (const link of links) {
    const hay = `${link.text} ${link.url}`.toLowerCase();
    if (/google\.com\/maps|facebook|instagram|twitter|x\.com/.test(hay)) continue;
    try { new URL(link.url); } catch { continue; }
    if (!out.menuUrl && /\bmenu\b/.test(hay)) out.menuUrl = link.url;
    if (!out.reservationUrl && /\b(reserv|book a table|opentable|resy)\b/.test(hay)) out.reservationUrl = link.url;
  }
  void baseUrl;
  return out;
}
