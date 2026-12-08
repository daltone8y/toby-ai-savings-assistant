import assert from "node:assert/strict";
import { isWithinSameMetro, SAME_METRO_MILES } from "../supabase/functions/_shared/geo.ts";

assert.equal(SAME_METRO_MILES, 40);
assert.equal(isWithinSameMetro(0), true);
assert.equal(isWithinSameMetro(12.5), true);
assert.equal(isWithinSameMetro(40), true);
assert.equal(isWithinSameMetro(40.1), false);
assert.equal(isWithinSameMetro(85), false);
assert.equal(isWithinSameMetro(-1), false);
assert.equal(isWithinSameMetro(Number.NaN), false);
assert.equal(isWithinSameMetro(Number.POSITIVE_INFINITY), false);

console.log("Geo same-metro regression checks passed.");
