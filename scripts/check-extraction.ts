/**
 * Regression checks for the deal-text extraction helpers used by search-deals.
 * Run with: npm run check:extraction
 */
import { extractExpirationDate, extractSavings } from "../supabase/functions/_shared/extraction.ts";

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

if (failures > 0) {
  console.error(`\n${failures} extraction check(s) failed`);
  process.exit(1);
}
console.log("extraction checks passed");

// Dec 23: explicit $5 off must not be inflated by a larger "save" claim elsewhere on a composite page
check("explicit off beats inflated save", extractSavings("$5 off your order. Save $10 with other offers.").amount, 5);
check("multiple distinct offers no amount", extractSavings("$5 off pizza. $20 off catering. $15 off wings.").amount, undefined);
check("percent over 100 rejected", extractSavings("Get 150% off everything").amount, undefined);
if (/150%/.test(extractSavings("Get 150% off everything").note)) { failures++; console.error("FAIL >100% note"); }
check("gift card denomination is not savings", extractSavings("Buy a $100 gift card and get a bonus card").amount, undefined);
if (failures > 0) { console.error(`\n${failures} extraction check(s) failed`); process.exit(1); }
