/**
 * Regression checks for the deal-text extraction helpers used by search-deals.
 * Run with: npm run check:extraction
 */
import {
  extractExpirationDate,
  extractOfferExpiry,
  extractSavings,
} from "../supabase/functions/_shared/extraction.ts";
import {
  assessPromoCode,
  classifyLink,
  isMisleadingResult,
  normalizeUrlForCompare,
  offerSignature,
  relevanceScore,
  subjectTokens,
} from "../supabase/functions/_shared/offerQuality.ts";

let failures = 0;

function check(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) return;
  failures++;
  console.error(`FAIL ${label}\n  expected ${e}\n  actual   ${a}`);
}

// --- savings -------------------------------------------------------------
check("percent off", extractSavings("Get 20% off your first order").amount, undefined);
if (!/20% off/.test(extractSavings("Get 20% off your first order").note)) {
  failures++;
  console.error("FAIL percent-off note did not mention 20%");
}
check("dollar amount", extractSavings("Save $15 on orders over $50").amount, 15);
check("100% off parses", extractSavings("Students get 100% off shipping").note.includes("100%"), true);
check("dollar beats percent", extractSavings("Save $25 on a 10% off bundle").amount, 25);
check("thousands separator", extractSavings("Get $1,200 cash back on solar installs").amount, 1200);
check(
  "no savings mentions no amount",
  extractSavings("New store opening downtown this weekend").confidence,
  "low",
);

// --- expiry --------------------------------------------------------------
const now = new Date();
const soon = new Date(now.getTime());
soon.setUTCDate(soon.getUTCDate() + 5);

const months = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const yearlessText = `Offer valid through ${months[soon.getUTCMonth()]} ${soon.getUTCDate()}`;

const parsedYearless = extractExpirationDate(yearlessText, now);
if (!parsedYearless) {
  failures++;
  console.error("FAIL yearless date was not parsed");
} else if (!/valid through/i.test(parsedYearless) || /may be expired/i.test(parsedYearless)) {
  failures++;
  console.error(`FAIL yearless upcoming date was treated as expired: ${parsedYearless}`);
}

const staleYearless = extractExpirationDate("Expires December 31", new Date("2026-10-31T00:00:00Z"));
check("yearless December resolves forward", /may be expired/.test(staleYearless ?? ""), false);

const oldYearless = extractExpirationDate("Expires January 2, 2025", new Date("2026-10-31T00:00:00Z"));
check("past yearless date is flagged", /may be expired/.test(oldYearless ?? ""), true);

const numeric = extractExpirationDate("Sale ends 12/31/2026", new Date("2026-10-31T00:00:00Z"));
check("numeric date is parsed", /12\/31\/2026/.test(numeric ?? ""), true);
check("numeric date not flagged", /may be expired/.test(numeric ?? ""), false);

const named = extractExpirationDate("Expires October 31, 2026");
check("named date kept", /October/.test(named ?? "") && /2026/.test(named ?? ""), true);

check("no date", extractExpirationDate("Always low prices every day"), undefined);

// --- structured expiry (used to drop dead offers) -----------------------
check(
  "past date is flagged expired",
  extractOfferExpiry("Expires January 2, 2025", new Date("2026-10-31T00:00:00Z"))?.expired,
  true,
);
check(
  "future date is not expired",
  extractOfferExpiry("Expires December 31, 2026", new Date("2026-10-31T00:00:00Z"))?.expired,
  false,
);
check("no date has no expiry", extractOfferExpiry("Always low prices every day"), undefined);

// --- link classification -------------------------------------------------
check("bare domain is a homepage", classifyLink("https://www.acme.com/").type, "homepage");
check("offer page is an offer", classifyLink("https://www.acme.com/deals/labor-day-sale").type, "offer");
check("coupon index is a listing", classifyLink("https://www.acme.com/coupons").type, "listing");
check("non-url is invalid", classifyLink("acme deals").type, "invalid");
check("javascript url is invalid", classifyLink("javascript:alert(1)").type, "invalid");

check(
  "tracking params collapse to one url",
  normalizeUrlForCompare("https://www.Acme.com/deals/?utm_source=x&utm_medium=y"),
  normalizeUrlForCompare("https://acme.com/deals"),
);

// --- promo code trust ----------------------------------------------------
const publisher = assessPromoCode(
  "Use promo code SAVE20 at checkout for 20% off.",
  "Acme Hardware coupon codes",
  "https://www.retailmenot.com/view/acmehardware.com",
);
check("publisher code is accepted", publisher.code, "SAVE20");
check("publisher code cites its source", Boolean(publisher.sourceNote), true);

const merchant = assessPromoCode(
  "Use promo code ACME15 at checkout.",
  "Acme Hardware deals",
  "https://www.acmehardware.com/deals",
);
check("merchant's own code is accepted", merchant.code, "ACME15");

const social = assessPromoCode(
  "Use promo code SAVE20 at checkout.",
  "Acme Hardware coupon codes",
  "https://www.pinterest.com/pin/12345",
);
check("social-post code is withheld", social.code, undefined);
check("withheld code explains why", Boolean(social.rejectedReason), true);

const randomBlog = assessPromoCode(
  "Use promo code SAVE20 at checkout.",
  "Top Acme Hardware deals",
  "https://bestdealsblog.example/acme",
);
check("unaffiliated blog code is withheld", randomBlog.code, undefined);

const deadCode = assessPromoCode(
  "This promo code SAVE20 is expired and no longer works.",
  "Acme Hardware coupon codes",
  "https://www.retailmenot.com/view/acmehardware.com",
);
check("code the source calls expired is withheld", deadCode.code, undefined);

const genericCode = assessPromoCode(
  "Use coupon code CODE here.",
  "Acme Hardware coupon codes",
  "https://www.retailmenot.com/view/acmehardware.com",
);
check("generic word is not a code", genericCode.code, undefined);

const homepageCode = assessPromoCode(
  "Use promo code ACME15 at checkout.",
  "Acme Hardware deals",
  "https://www.acmehardware.com/",
);
check("homepage cannot vouch for a code", homepageCode.code, undefined);

// --- relevance -----------------------------------------------------------
check("subject words drop deal words", subjectTokens("Deals on dinner for two"), ["dinner", "two"]);

const relevant = relevanceScore(
  { title: "Italian dinner for two special", content: "A three-course dinner for two." },
  "Deals on dinner for two",
);
check("matching result is relevant", relevant.matched, relevant.total);

const irrelevant = relevanceScore(
  { title: "Walmart coupon codes", content: "Save 20% on groceries this week." },
  "Deals on dinner for two",
);
check("unrelated result scores zero", irrelevant.score, 0);

check(
  "expired page is misleading",
  isMisleadingResult({ title: "Expired: Acme 20% off coupon", url: "https://acme.com/deals" }),
  true,
);
check(
  "expired url is misleading",
  isMisleadingResult({ title: "Acme deals", url: "https://acme.com/expired-offers" }),
  true,
);
check(
  "live offer is not misleading",
  isMisleadingResult({ title: "Acme 20% off this week", url: "https://acme.com/deals/summer" }),
  false,
);

check(
  "same offer has one signature",
  offerSignature({ businessName: "Acme Hardware", offerType: "Coupon Code", estimatedSavings: 10 }),
  offerSignature({ businessName: "Acme Hardware", offerType: "Coupon Code", estimatedSavings: 10 }),
);
check(
  "different savings keep two signatures",
  offerSignature({ businessName: "Acme Hardware", offerType: "Coupon Code", estimatedSavings: 10 }) ===
    offerSignature({ businessName: "Acme Hardware", offerType: "Coupon Code", estimatedSavings: 20 }),
  false,
);
check(
  "offer without savings has no signature",
  offerSignature({ businessName: "Acme Hardware", offerType: "Coupon Code" }),
  null,
);

if (failures > 0) {
  console.error(`\n${failures} extraction check(s) failed`);
  process.exit(1);
}
console.log("extraction checks passed");
