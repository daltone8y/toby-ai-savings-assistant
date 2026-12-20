/** Recognize short conversational voice commands before deal search. */
export function isConversationalGreeting(value: string): boolean {
  const normalized = value.toLowerCase().replace(/[’]/g, "'").replace(/[.,!?;:]+/g, " ").replace(/\s+/g, " ").trim();
  return /^(?:(?:hey|hi|hello|yo|howdy|good morning|good afternoon|good evening|good night|what's up|what is up|how are you|thanks|thank you)(?:\s+(?:there|toby|buddy))?|(?:hey|hi|hello|yo)\s+toby)$/.test(normalized);
}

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
