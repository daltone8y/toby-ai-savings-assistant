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

function resolveCalendarDate(
  month: number,
  day: number,
  yearRaw: string | undefined,
  now: Date,
): ResolvedDate | null {
  if (month < 0 || month > 11) return null;
  if (!Number.isInteger(day) || day < 1 || day > 31) return null;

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

export interface OfferExpiry {
  /** The date exactly as the source phrased it, plus an expiry warning. */
  label: string;
  /** True when the resolved date is already in the past. */
  expired: boolean;
}

function expiryFromMatch(
  raw: string,
  resolved: ResolvedDate | null,
  now: Date,
): OfferExpiry {
  const label = raw.replace(/\s+/g, " ").trim();
  if (!resolved) return { label, expired: false };
  const expired = resolved.date.getTime() < now.getTime() - DAY_MS;
  return { label: expired ? `${label} (may be expired)` : label, expired };
}

/**
 * Extracts an expiry date from scraped offer content, with a structured flag.
 *
 * Handles "expires October 31", "valid through 12/31/2025", "ends 11/15" and
 * similar phrasings. Yearless dates resolve forward instead of into the past.
 * `expired` lets the search pipeline drop a deal the source already retired
 * instead of showing it behind an "Expired" badge.
 */
export function extractOfferExpiry(
  content: string,
  now: Date = new Date(),
): OfferExpiry | undefined {
  const monthDay = String.raw`([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(\d{2,4}))?`;
  const trigger = String.raw`(?:expir(?:e[sd]?|ation|ing)|valid\s+(?:through|until|till)|ends?|through|until|till|good\s+(?:through|until))`;

  const namedPatterns = [
    new RegExp(String.raw`${trigger}\s*(?:on|by|:)?\s*${monthDay}`, "i"),
    new RegExp(String.raw`${monthDay}\s*(?:expiration|expiry)`, "i"),
  ];

  for (const pattern of namedPatterns) {
    const match = content.match(pattern);
    if (!match) continue;
    const resolved = resolveCalendarDate(
      monthIndex(match[1]),
      Number.parseInt(match[2], 10),
      match[3],
      now,
    );
    return expiryFromMatch(match[0], resolved, now);
  }

  const numericPattern = new RegExp(
    String.raw`${trigger}\s*(?:on|by|:)?\s*(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)`,
    "i",
  );
  const numericStandalone = /(\d{1,2}\/\d{1,2}\/\d{2,4})\s*(?:expiration|expiry|valid\s+until)/i;

  const numeric = content.match(numericPattern) || content.match(numericStandalone);
  if (numeric) {
    const parts = numeric[1].split("/").map((p) => p.trim());
    const resolved = resolveCalendarDate(
      Number.parseInt(parts[0], 10) - 1,
      Number.parseInt(parts[1], 10),
      parts[2],
      now,
    );
    return expiryFromMatch(numeric[0], resolved, now);
  }

  return undefined;
}

/** Backwards-compatible string form of {@link extractOfferExpiry}. */
export function extractExpirationDate(
  content: string,
  now: Date = new Date(),
): string | undefined {
  return extractOfferExpiry(content, now)?.label;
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
  const patterns: Array<RegExp> = [
    /save\s*(?:up\s*to\s*)?\$\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/i,
    /\$\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:off|discount|savings|saved|cash\s*back|cashback|rebate|bonus|credit)\b/i,
    /\$\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)\s*back\b/i,
  ];

  for (const pattern of patterns) {
    const match = content.match(pattern);
    if (!match) continue;
    const amount = toAmount(match[1]);
    if (!Number.isFinite(amount) || amount <= 0) continue;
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
    if (!Number.isFinite(pct) || pct <= 0) continue;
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
