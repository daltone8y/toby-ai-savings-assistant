import assert from "node:assert/strict";
import {
  extractAddress,
  haversineMiles,
  hasLocalSpecificity,
  isValidZip,
  isWithinSameMetro,
  parseCensusAddress,
  parseZippopotam,
  SAME_METRO_MILES,
} from "../supabase/functions/_shared/geo.ts";

assert.equal(SAME_METRO_MILES, 40);
assert.equal(isWithinSameMetro(0), true);
assert.equal(isWithinSameMetro(12.5), true);
assert.equal(isWithinSameMetro(40), true);
assert.equal(isWithinSameMetro(40.1), false);
assert.equal(isWithinSameMetro(85), false);
assert.equal(isWithinSameMetro(-1), false);
assert.equal(isWithinSameMetro(Number.NaN), false);
assert.equal(isWithinSameMetro(Number.POSITIVE_INFINITY), false);

assert.equal(isValidZip("32801"), true);
assert.equal(isValidZip("32801-1234"), true);
assert.equal(isValidZip("3280"), false);
assert.equal(isValidZip("ABCDE"), false);

assert.equal(hasLocalSpecificity("Special offers in ZIP 32801.", "32801"), true);
assert.equal(hasLocalSpecificity("Special offers in ZIP 32802.", "32801"), false);
assert.equal(hasLocalSpecificity("Special offers in ZIP 32801.", "32801-1234"), true);
assert.equal(hasLocalSpecificity("Deals available near you today.", "32801"), true);
assert.equal(hasLocalSpecificity("A 20% discount at checkout.", "32801"), false);

assert.deepEqual(extractAddress("Visit us at 123 Main St, Orlando, FL 32801."), {
  line: "123 Main St",
  city: "Orlando",
  state: "FL",
  zip: "32801",
});
assert.deepEqual(extractAddress("Offer available in Orlando, FL 32801."), {
  city: "Orlando",
  state: "FL",
  zip: "32801",
});
assert.equal(extractAddress("Save 20% on your next order."), null);

assert.deepEqual(parseZippopotam({ places: [{ latitude: "28.5383", longitude: "-81.3792" }] }), {
  lat: 28.5383,
  lon: -81.3792,
});
assert.deepEqual(parseCensusAddress({ result: { addressMatches: [{ coordinates: { x: "-81.3792", y: "28.5383" } }] } }), {
  lat: 28.5383,
  lon: -81.3792,
});
assert.ok(Math.abs(haversineMiles({ lat: 0, lon: 0 }, { lat: 1, lon: 0 }) - 69.09) < 0.2);

console.log("Geo and local-area regression checks passed.");
