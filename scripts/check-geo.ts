import assert from "node:assert/strict";
import { canShowExactDistance, isWithinSameMetro, SAME_METRO_MILES, type ParsedAddress, type UserLocation } from "../supabase/functions/_shared/geo.ts";

assert.equal(SAME_METRO_MILES, 40);
assert.equal(isWithinSameMetro(0), true);
assert.equal(isWithinSameMetro(12.5), true);
assert.equal(isWithinSameMetro(40), true);
assert.equal(isWithinSameMetro(40.1), false);
assert.equal(isWithinSameMetro(85), false);
assert.equal(isWithinSameMetro(-1), false);
assert.equal(isWithinSameMetro(Number.NaN), false);
assert.equal(isWithinSameMetro(Number.POSITIVE_INFINITY), false);

const zipUser: UserLocation = { city: "Orlando", state: "FL", zip: "32801", point: { lat: 28.54, lon: -81.38 }, precision: "zip" };
const cityUser: UserLocation = { city: "Orlando", state: "FL", point: { lat: 28.54, lon: -81.38 }, precision: "city" };
const streetDeal: ParsedAddress = { line: "123 Main St", city: "Orlando", state: "FL" };
const zipOnlyDeal: ParsedAddress = { city: "Orlando", state: "FL", zip: "32801" };

assert.equal(canShowExactDistance(zipUser, streetDeal), true);
assert.equal(canShowExactDistance(cityUser, streetDeal), false);
assert.equal(canShowExactDistance(zipUser, zipOnlyDeal), false);

console.log("Geo same-metro and exact-distance regression checks passed.");

// --- Dec 23 v38 regressions: address parse + fake 0.0-mile distance ---
import { extractAddress, formatMiles, isDisplayableDistance, isValidState } from "../supabase/functions/_shared/geo.ts";

const applebees = extractAddress("Applebee's Grill + Bar, 2615 SW 19th Ave Rd., Ocala, FL 34471. Dinner specials daily.");
assert.equal(applebees?.city, "Ocala", `City must not parse as 'Rd.', got ${JSON.stringify(applebees)}`);
assert.equal(applebees?.state, "FL", `State must not parse as 'OC', got ${JSON.stringify(applebees)}`);
assert.equal(applebees?.zip, "34471");
const applebees2 = extractAddress("Located at 2615 SW 19th Ave., Rd., Ocala, FL for dinner");
assert.equal(applebees2?.city, "Ocala");
assert.equal(applebees2?.state, "FL");
assert.equal(isValidState("OC"), false);
assert.equal(isValidState("FL"), true);
assert.equal(isValidState("Florida"), true);
assert.equal(formatMiles(0), "", "0.0 miles must be suppressed");
assert.equal(formatMiles(0.04), "", "Sub-tenth-mile centroid distance must be suppressed");
assert.equal(formatMiles(1.8), "1.8");
assert.equal(isDisplayableDistance(0), false);
assert.equal(isDisplayableDistance(0.1), true);
console.log("Address-parse and distance regression checks passed.");
