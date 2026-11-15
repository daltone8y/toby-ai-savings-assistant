/**
 * Deal-quality gates shared by the live search pipeline and the offline checks.
 *
 * Everything here is pure: no network, no Deno globals. That keeps the rules
 * testable with `npm run check:extraction` and keeps the edge function thin.
 *
 * The rules exist so Toby never presents something it cannot support:
 *  - a promo code is only surfaced when a source we can point at publishes it
 *    for that merchant, and the snippet does not say it is dead;
 *  - a link is classified, so a business homepage is never sold as "the offer";
 *  - results are scored against the words the user actually typed.
 */

export type LinkType = "offer" | "homepage" | "listing" | "invalid";

export interface LinkClassification {
  type: LinkType;
  /** Shown on the card when the link is not a direct offer page. */
  note: string;
}

const LISTING_LAST_SEGMENT =
  /^(?:coupons?|promo-?codes?|deals?|offers?|sales?|discounts?|vouchers?|search|category|categories|collections?|shop|store|stores|index)$/i;

const TRACKING_PARAMS =
  /^(?:utm_.*|gclid|dclid|fbclid|msclkid|mc_.*|ref|ref_.*|referrer|source|campaign|aff|affiliate|aff_id|coupon_?id|session|sid|_ga|igshid)$/i;

/**
 * Canonical form of a URL for duplicate detection: lowercase host without
 * `www.`, no trailing slash and no tracking parameters. Two snippets that point
 * at the same offer page collapse to one key.
 */
export function normalizeUrlForCompare(raw: string): string {
  try {
    const url = new URL(raw.trim());
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    const path = url.pathname.toLowerCase().replace(/\/+$/, "");
    const kept = [...url.searchParams.entries()]
      .filter(([key]) => !TRACKING_PARAMS.test(key))
      .map(([key, value]) => `${key.toLowerCase()}=${value.toLowerCase()}`)
      .sort();
    const query = kept.length > 0 ? `?${kept.join("&")}` : "";
    return `${host}${path}${query}`;
  } catch {
    return raw.trim().toLowerCase();
  }
}

/**
 * What kind of page is this link?
 *
 * `offer`   — a specific page on the merchant or a publisher (what we want).
 * `listing` — a coupon/deal index, useful but not one offer.
 * `homepage`— the business front page; never a direct link to a deal.
 */
export function classifyLink(raw: string): LinkClassification {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { type: "invalid", note: "This result had no usable link." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { type: "invalid", note: "This result had no usable link." };
  }
  const path = url.pathname.replace(/\/+$/, "");
  if (!path || /^\/(?:index|home|default|main)(?:\.(?:html?|php|aspx?))?$/i.test(path)) {
    return {
      type: "homepage",
      note:
        "This link goes to the business homepage rather than a specific offer page — you may have to look for the deal on the site.",
    };
  }
  const last = path.split("/").filter(Boolean).pop() ?? "";
  if (LISTING_LAST_SEGMENT.test(last)) {
    return {
      type: "listing",
      note:
        "This link goes to the site's coupon/deal index rather than one specific offer — check the current list before relying on it.",
    };
  }
  return { type: "offer", note: "" };
}

// ---------------------------------------------------------------------------
// Promo-code trust
// ---------------------------------------------------------------------------

/** Publishers whose whole job is listing current codes for merchants. */
const TRUSTED_CODE_PUBLISHERS = [
  "retailmenot.com",
  "slickdeals.net",
  "couponfollow.com",
  "coupons.com",
  "dealnews.com",
  "bradsdeals.com",
  "offers.com",
  "savings.com",
  "groupon.com",
  "couponcabin.com",
  "promocodes.com",
  "couponbirds.com",
  "dealspotr.com",
  "rakuten.com",
  "joinhoney.com",
  "capitaloneshopping.com",
  "cashbackmonitor.com",
  "hip2save.com",
  "thekrazycouponlady.com",
];

/** Hosts where a code is somebody's claim, never a merchant's own offer. */
const UNTRUSTED_CODE_HOSTS = [
  "pinterest.com",
  "facebook.com",
  "instagram.com",
  "reddit.com",
  "quora.com",
  "medium.com",
  "youtube.com",
  "tiktok.com",
  "x.com",
  "twitter.com",
  "linkedin.com",
  "tumblr.com",
  "blogspot.com",
  "wordpress.com",
  "substack.com",
  "wikihow.com",
  "wikipedia.org",
  "threads.net",
  "snapchat.com",
];

/** Words that appear where a code should be but are not codes. */
const GENERIC_CODES = new Set([
  "code",
  "codes",
  "promo",
  "promos",
  "promocode",
  "promocodes",
  "coupon",
  "coupons",
  "discount",
  "discounts",
  "save",
  "savings",
  "deal",
  "deals",
  "offer",
  "offers",
  "voucher",
  "vouchers",
  "yourcode",
  "yourpromo",
  "example",
  "sample",
  "test",
  "testing",
  "null",
  "none",
  "todo",
  "tbd",
  "xxx",
  "xxxx",
  "placeholder",
  "insertcode",
  "that",
  "this",
  "these",
  "below",
  "above",
  "here",
  "working",
  "works",
  "valid",
  "invalid",
  "available",
  "click",
  "term",
  "terms",
  "see",
  "more",
  "details",
  "apply",
  "checkout",
  "cart",
  "order",
  "online",
  "store",
  "site",
  "today",
  "best",
  "top",
]);

const CODE_PATTERNS: RegExp[] = [
  /(?:promo|coupon|discount|offer|voucher)\s*code\s*(?:is|:|=|#|-)?\s*["'“]?([A-Za-z0-9][A-Za-z0-9_-]{2,19})/i,
  /use\s+(?:the\s+)?(?:promo\s+|coupon\s+|discount\s+)?code\s+["'“]?([A-Za-z0-9][A-Za-z0-9_-]{2,19})/i,
  /(?:enter|apply|redeem)\s+(?:the\s+)?(?:promo\s+|coupon\s+|discount\s+)?code\s+["'“]?([A-Za-z0-9][A-Za-z0-9_-]{2,19})/i,
  /code\s+["'“]?([A-Za-z0-9][A-Za-z0-9_-]{2,19})["'”]?\s+(?:at|during|in)\s+checkout/i,
];

const NEGATIVE_CODE_CONTEXT =
  /(?:expired|no\s+longer\s+(?:valid|works?|active|available)|not\s+(?:valid|working)|doesn'?t\s+work|didn'?t\s+work|invalid|no\s+(?:promo|coupon)\s+code\s+(?:needed|required)|codes?\s+may\s+(?:vary|not\s+work)|fake|scam)/i;

function contextAround(text: string, index: number, radius = 160): string {
  return text.slice(Math.max(0, index - radius), Math.min(text.length, index + radius));
}

function hostOf(raw: string): string {
  try {
    return new URL(raw.trim()).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * Can we point at a source that actually publishes codes for this merchant?
 *
 * Yes for a known coupon publisher, or for the merchant's own site (the page
 * title carries the host's brand, so a random blog named after somebody else's
 * store does not qualify). Homepages never qualify.
 */
function codeSource(
  title: string,
  rawUrl: string,
): { trusted: boolean; label: string } {
  const host = hostOf(rawUrl);
  if (!host) return { trusted: false, label: "" };

  const publisher = TRUSTED_CODE_PUBLISHERS.find((domain) => hostMatches(host, domain));
  if (publisher) {
    return { trusted: true, label: `Code listed by ${host}.` };
  }
  if (UNTRUSTED_CODE_HOSTS.some((domain) => hostMatches(host, domain))) {
    return { trusted: false, label: "" };
  }
  if (classifyLink(rawUrl).type === "homepage") {
    return { trusted: false, label: "" };
  }

  const brand = host.split(".").slice(0, -1).join("").replace(/[^a-z0-9]/g, "");
  if (brand.length < 3) return { trusted: false, label: "" };
  const titleLower = title.toLowerCase();
  const titleCompact = titleLower.replace(/[^a-z0-9]/g, "");
  if (titleLower.includes(brand) || titleCompact.includes(brand)) {
    return { trusted: true, label: `Code published on the merchant's own site (${host}).` };
  }
  return { trusted: false, label: "" };
}

/**
 * A code has to look like one: not a bare number (ZIP, price, order id), not a
 * bare year, not a generic word, and either upper-case or carrying a digit.
 */
function plausibleCode(token: string, sourceText: string): boolean {
  const value = token.trim();
  if (value.length < 3 || value.length > 20) return false;
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value)) return false;
  if (/^\d+$/.test(value)) return false;
  if (/^(?:19|20)\d{2}$/.test(value)) return false;
  if (GENERIC_CODES.has(value.toLowerCase())) return false;
  if (!/\d/.test(value) && value !== value.toUpperCase()) return false;
  return sourceText.includes(value);
}

export interface PromoCodeAssessment {
  /** The code we are willing to show, upper-cased. */
  code?: string;
  /** Where it came from, shown on the card as the trust basis. */
  sourceNote?: string;
  /** Set when a code appeared but was withheld, so the UI can stay honest. */
  rejectedReason?: string;
}

/**
 * Extracts a promo code only when the evidence supports it.
 *
 * Rejects codes with no trustworthy publisher, codes the snippet itself calls
 * expired/invalid, and tokens that only look like codes.
 */
export function assessPromoCode(
  content: string,
  title: string,
  url: string,
): PromoCodeAssessment {
  const text = `${title}\n${content}`;
  const source = codeSource(title, url);
  let rejectedReason: string | undefined;

  for (const pattern of CODE_PATTERNS) {
    const match = pattern.exec(text);
    if (!match) continue;
    const token = match[1];

    if (!plausibleCode(token, text)) {
      rejectedReason ??= "it did not look like a real code";
      continue;
    }
    if (NEGATIVE_CODE_CONTEXT.test(contextAround(text, match.index))) {
      rejectedReason ??= "the source says the code is expired or invalid";
      continue;
    }
    if (!source.trusted) {
      rejectedReason ??= "the source is neither a coupon publisher nor the merchant";
      continue;
    }
    return { code: token.toUpperCase(), sourceNote: source.label };
  }

  return rejectedReason ? { rejectedReason } : {};
}

// ---------------------------------------------------------------------------
// Query relevance
// ---------------------------------------------------------------------------

/**
 * Words that say "this is a deals search" but not what the user wants a deal
 * *on*. Matching only these is how a generic coupon page used to sneak in.
 */
const QUERY_STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "into", "over", "under",
  "about", "near", "around", "cheap", "cheapest", "cheaper", "best", "good",
  "great", "top", "new", "any", "all", "some", "deals", "deal", "coupon",
  "coupons", "code", "codes", "promo", "promos", "promotion", "discount",
  "discounts", "save", "saving", "savings", "offer", "offers", "sale", "sales",
  "special", "specials", "local", "online", "store", "stores", "shop",
  "shopping", "buy", "get", "find", "price", "prices", "off", "free", "me",
  "my", "a", "an", "of", "to", "in", "on", "at", "is", "are", "what", "how",
  "where", "can", "do", "does", "you", "your", "our", "we", "it", "its", "or",
  "vs", "plus", "per", "each", "today", "now", "still", "working", "work",
  "valid",
]);

function normalizeToken(token: string): string {
  const cleaned = token.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (cleaned.length <= 3) return cleaned;
  return cleaned.endsWith("s") ? cleaned.slice(0, -1) : cleaned;
}

/** The subject words of a query — what the deal actually has to be about. */
export function subjectTokens(term: string): string[] {
  const tokens = term.split(/\s+/).map(normalizeToken).filter(Boolean);
  const subject = tokens.filter(
    (token) => token.length >= 3 && !QUERY_STOPWORDS.has(token),
  );
  return [...new Set(subject)];
}

export interface RelevanceScore {
  /** 0 when the result never mentions what the user asked for. */
  score: number;
  matched: number;
  total: number;
}

/**
 * Scores a result against the query's subject words. A title hit counts triple,
 * a snippet hit once, and covering every subject word earns a bonus.
 */
export function relevanceScore(
  result: { title: string; content?: string },
  term: string,
): RelevanceScore {
  const subject = subjectTokens(term);
  if (subject.length === 0) return { score: 1, matched: 0, total: 0 };

  const titleTokens = new Set(
    (result.title || "").toLowerCase().split(/[^a-z0-9]+/).map(normalizeToken).filter(Boolean),
  );
  const contentTokens = new Set(
    (result.content || "").toLowerCase().split(/[^a-z0-9]+/).map(normalizeToken).filter(Boolean),
  );

  let score = 0;
  let matched = 0;
  for (const token of subject) {
    if (titleTokens.has(token)) {
      score += 3;
      matched++;
    } else if (contentTokens.has(token)) {
      score += 1;
      matched++;
    }
  }
  if (matched === subject.length) score += 2;
  return { score, matched, total: subject.length };
}

/** Titles/URLs that announce a dead offer — never worth showing. */
const DEAD_OFFER_PATTERN =
  /(?:expired|no\s+longer\s+(?:valid|available|active)|has\s+ended|ended\s+(?:on|in)|not\s+valid\s+anymore|coupon\s+codes?\s+that\s+(?:don'?t|no\s+longer))/i;

export function isMisleadingResult(result: {
  title: string;
  url: string;
  content?: string;
}): boolean {
  if (DEAD_OFFER_PATTERN.test(result.title || "")) return true;
  const url = (result.url || "").toLowerCase();
  return /\/expired|expired-coupons?|no-longer-available/.test(url);
}

/**
 * Identity of a concrete offer, independent of which page it was found on.
 * Only built when the offer has both a type and a savings figure, so two
 * different promotions from one business are never merged.
 */
export function offerSignature(parts: {
  businessName: string;
  offerType?: string;
  estimatedSavings?: number;
}): string | null {
  if (!parts.offerType || parts.estimatedSavings == null) return null;
  const name = parts.businessName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 40);
  if (!name) return null;
  return `${name}|${parts.offerType.toLowerCase()}|${parts.estimatedSavings}`;
}
