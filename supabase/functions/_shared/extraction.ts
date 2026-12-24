export type Confidence = "high" | "medium" | "low";

const MONTH_NAMES = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

const DAY_MS = 24 * 60 * 60 * 1000;

function monthIndex(name: string): number {
  const lower = name.toLowerCase();
  if (lower.length < 3) return -1;
  return MONTH_NAMES.findIndex((m) => m.startsWith(lower.slice(0, 3)));
}

function normalizeYear(raw: string): number {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return NaN;
  if (raw.length <= 2) return 2000 + n;
  return n;
}

interface ResolvedDate {
  date: Date;
  hadYear: boolean;
}

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function resolveCalendarDate(
  month: number,
  day: number,
  yearRaw: string | undefined,
  now: Date,
): ResolvedDate | null {
  if (month < 0 || month > 11) return null;
  if (!Number.isInteger(day) || day < 1 || day > DAYS_IN_MONTH[month]) return null;

  if (yearRaw) {
    const year = normalizeYear(yearRaw);
    if (!Number.isFinite(year)) return null;
    return { date: new Date(Date.UTC(year, month, day)), hadYear: true };
  }

  // A yearless date means "the next time this month/day comes around". Anchoring
  // it to the current year (what `new Date("Dec 31")` does — it yields 2001)
  // made every undated offer look expired.
  const currentYear = now.getUTCFullYear();
  let candidate = new Date(Date.UTC(currentYear, month, day));
  if (candidate.getTime() < now.getTime() - 14 * DAY_MS) {
    candidate = new Date(Date.UTC(currentYear + 1, month, day));
  }
  return { date: candidate, hadYear: false };
}

function formatResolvedDate(
  raw: string,
  resolved: ResolvedDate | null,
  now: Date,
): string {
  const label = raw.replace(/\s+/g, " ").trim();
  if (!resolved) return label;
  if (resolved.date.getTime() < now.getTime() - DAY_MS) {
    return `${label} (may be expired)`;
  }
  return label;
}

/**
 * Extracts an expiry date from scraped offer content.
 *
 * Handles "expires October 31", "valid through 12/31/2025", "ends 11/15" and
 * similar phrasings. Yearless dates resolve forward instead of into the past.
 */
export function extractExpirationDate(
  content: string,
  now: Date = new Date(),
): string | undefined {
  const monthDay = String.raw`([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(\d{2,4}))?`;
  const trigger = String.raw`(?:expir(?:e[sd]?|ation|ing)|valid\s+(?:through|until|till)|ends?|through|until|till|good\s+(?:through|until))`;

  const namedPatterns = [
    new RegExp(String.raw`${trigger}\s*(?:on|by|:)?\s*${monthDay}`, "i"),
    new RegExp(String.raw`${monthDay}\s*(?:expiration|expiry)`, "i"),
  ];

  for (const pattern of namedPatterns) {
    // Every candidate is validated: a weekday is not a month, so
    // "through Friday 11" (v38 listicle garbage) is rejected and the search
    // continues for a real date instead of returning the raw phrase.
    for (const match of content.matchAll(new RegExp(pattern.source, "gi"))) {
      const month = monthIndex(match[1]);
      if (month < 0) continue;
      const resolved = resolveCalendarDate(
        month,
        Number.parseInt(match[2], 10),
        match[3],
        now,
      );
      if (!resolved) continue;
      return formatResolvedDate(match[0], resolved, now);
    }
  }

  const numericPattern = new RegExp(
    String.raw`${trigger}\s*(?:on|by|:)?\s*(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)`,
    "i",
  );
  const numericStandalone = /(\d{1,2}\/\d{1,2}\/\d{2,4})\s*(?:expiration|expiry|valid\s+until)/i;

  for (const numeric of [
    ...content.matchAll(new RegExp(numericPattern.source, "gi")),
    ...content.matchAll(new RegExp(numericStandalone.source, "gi")),
  ]) {
    const parts = numeric[1].split("/").map((p) => p.trim());
    const resolved = resolveCalendarDate(
      Number.parseInt(parts[0], 10) - 1,
      Number.parseInt(parts[1], 10),
      parts[2],
      now,
    );
    if (!resolved) continue;
    return formatResolvedDate(numeric[0], resolved, now);
  }

  return undefined;
}

function toAmount(raw: string): number {
  return Number.parseFloat(raw.replace(/,/g, ""));
}

/**
 * Extracts a savings estimate from scraped content.
 *
 * Dollar amounts are checked before percentages so "$20 off" is not reported as
 * "2% off", and percentages allow three digits so "100% off" is parsed.
 */
export function extractSavings(content: string): {
  amount?: number;
  note: string;
  confidence: Confidence;
} {
  // Composite/aggregator pages listing many different dollar offers cannot
  // support one savings amount for this result — show none rather than guess.
  const explicitAmounts = [...content.matchAll(/\$\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:off|discount)\b/gi)]
    .map((m) => toAmount(m[1])).filter((n) => Number.isFinite(n) && n > 0);
  const distinctExplicit = [...new Set(explicitAmounts)];
  if (distinctExplicit.length > 1) {
    return {
      note: "This page lists several different offers — Toby could not confirm one savings amount for this result. Check the source for current details.",
      confidence: "medium",
    };
  }

  // Explicit bonus gift card ("FREE $30 bonus gift card with $100 in gift
  // cards") is a real, stated amount — but only that bonus amount, never the
  // purchase denomination, and only when the qualifying purchase is stated.
  const bonusCards = [...content.matchAll(/(?:free\s+)?\$\s*(\d+(?:\.\d{1,2})?)\s*bonus\s+(?:gift\s+)?card/gi)]
    .map((m) => toAmount(m[1])).filter((n) => Number.isFinite(n) && n > 0);
  const distinctBonus = [...new Set(bonusCards)];
  if (distinctBonus.length === 1 && /\b(buy|purchase|spend|with)\b[^.]{0,60}\$\s*\d+/i.test(content)) {
    return {
      amount: distinctBonus[0],
      note: "Bonus gift card amount stated in the source with a qualifying purchase — check the source for terms and end date",
      confidence: "medium",
    };
  }

  // Explicit "$X off" is the offer itself; prefer it over a larger generic
  // "save $Y" claim elsewhere on the page (Dec 23: $5 coupon claimed as $10).
  const patterns: Array<RegExp> = [
    /\$\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:off|discount)\b/i,
    /save\s*(?:up\s*to\s*)?\$\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/i,
    /\$\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:savings|saved|cash\s*back|cashback|rebate|bonus|credit)\b/i,
    /\$\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)\s*back\b/i,
  ];

  for (const pattern of patterns) {
    const match = content.match(pattern);
    if (!match) continue;
    const amount = toAmount(match[1]);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    // A gift-card denomination / spend amount is not savings.
    const around = content.slice(Math.max(0, (match.index ?? 0) - 40), (match.index ?? 0) + match[0].length + 40);
    if (/gift\s*card/i.test(around) && !/\boff\b/i.test(match[0])) continue;
    return {
      amount,
      note: "Dollar-amount discount found in the source — your actual savings depend on what you buy",
      confidence: "high",
    };
  }

  const percentPatterns = [
    /(\d{1,3})\s*%\s*(?:off|discount|savings|saved|cash\s*back|cashback|back)\b/i,
    /save\s*(?:up\s*to\s*)?(\d{1,3})\s*%/i,
    /(\d{1,3})\s*%\s*off\b/i,
  ];

  for (const pattern of percentPatterns) {
    const match = content.match(pattern);
    if (!match) continue;
    const pct = Number.parseInt(match[1], 10);
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100) continue;
    return {
      note: `${pct}% off mentioned in the source — the dollar amount depends on your purchase`,
      confidence: "medium",
    };
  }

  if (/buy\s+one\s+get\s+one\s+(?:free|(\d{1,3})\s*%?\s*off)/i.test(content)) {
    return {
      note: "Buy-one-get-one offer found in the source — savings depend on item price",
      confidence: "medium",
    };
  }

  if (/free\s*shipping/i.test(content)) {
    return {
      note: "Free shipping offer found in the source — shipping savings depend on your order",
      confidence: "medium",
    };
  }

  const hasDealTerms = /deal|offer|discount|sale|save|special|coupon|promo|rebate|clearance/i.test(
    content,
  );
  if (hasDealTerms) {
    return {
      note: "Offer mentioned in the source but no specific savings amount was found — click through to verify current pricing",
      confidence: "low",
    };
  }

  return {
    note: "No specific offer details found in the source — check the link to see if a deal is available",
    confidence: "low",
  };
}
