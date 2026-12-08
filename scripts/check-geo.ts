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
