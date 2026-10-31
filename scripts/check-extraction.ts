/**
 * Regression checks for the deal-text extraction helpers used by search-deals.
 * Run with: npx tsx scripts/check-extraction.ts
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
check("percent off", extractSavings("Get 20% off your first order"), {
  estimatedSavings: 20,
  savingsType: "percent",
});
check("100% off parses", extractSavings("Students get 100% off shipping").estimatedSavings, 100);
check("dollar amount", extractSavings("Save $15 on orders over $50").estimatedSavings, 15);
check("dollar beats percent", extractSavings("Save $25 on a 10% off bundle").estimatedSavings, 25);
check("no savings", extractSavings("New store opening downtown this weekend"), {
  estimatedSavings: null,
  savingsType: null,
});

// --- expiry --------------------------------------------------------------
const soon = new Date();
soon.setUTCDate(soon.getUTCDate() + 5);

const yearless = new Date(soon.getTime());
const months = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const yearlessText = `Offer valid through ${months[yearless.getUTCMonth()]} ${yearless.getUTCDate()}`;

const parsedYearless = extractExpirationDate(yearlessText);
if (!parsedYearless) {
  failures++;
  console.error("FAIL yearless date was not parsed");
} else if (parsedYearless.getUTCFullYear() < new Date().getUTCFullYear()) {
  failures++;
  console.error(`FAIL yearless date resolved to the past (${parsedYearless.toISOString()})`);
}

const numeric = extractExpirationDate("Sale ends 12/31/2026");
check("numeric date", numeric?.toISOString().slice(0, 10), "2026-12-31");

const named = extractExpirationDate("Expires October 31, 2026");
check("named date", named?.toISOString().slice(0, 10), "2026-10-31");

check("no date", extractExpirationDate("Always low prices every day"), null);

if (failures > 0) {
  console.error(`\n${failures} extraction check(s) failed`);
  process.exit(1);
}
console.log("extraction checks passed");
