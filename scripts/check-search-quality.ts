import {
  deduplicateBySourceUrl,
  deduplicateOffers,
  isConversationalQuery,
  isRelevantSearchResult,
} from "../supabase/functions/_shared/searchQuality.ts";

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

const pizza = {
  title: "Pizza Hut deals and current pizza specials",
  url: "https://www.pizzahut.com/deals",
  content: "Explore current Pizza Hut pizza deals, discounts and limited-time offers for online orders.",
};
assert(isRelevantSearchResult(pizza, "pizza deals near me", "B"), "Relevant local pizza result should pass");

const unrelated = {
  title: "Target weekly deals",
  url: "https://www.target.com/circle",
  content: "Browse weekly offers and discounts on household items, clothing and electronics.",
};
assert(!isRelevantSearchResult(unrelated, "pizza deals near me", "B"), "Unrelated retailer result must be rejected");

const savedInterestMatch = {
  title: "AutoZone weekly automotive deals",
  url: "https://www.autozone.com/deals",
  content: "Find current automotive discounts, auto parts specials and savings offers for drivers.",
};
assert(
  isRelevantSearchResult(savedInterestMatch, "Automotive, Home Improvement, Electronics, Travel", "A"),
  "A My Deals result matching one saved interest should pass even when other interests do not match",
);
const savedInterestMiss = {
  title: "Garden furniture clearance",
  url: "https://example.com/garden",
  content: "Outdoor garden furniture and patio decor clearance discounts and special offers.",
};
assert(
  !isRelevantSearchResult(savedInterestMiss, "Automotive, Electronics, Travel", "A"),
  "A My Deals result matching none of the saved interests must be rejected",
);

const wrongProduct = {
  title: "Dog treats and pet accessories",
  url: "https://example.com/pets",
  content: "Shop dog treats, toys and accessories with weekly discounts and offers.",
};
assert(!isRelevantSearchResult(wrongProduct, "dog food", "A"), "A partial product-name match must not pass");

const genericAdvice = {
  title: "How to save money",
  url: "https://example.com/saving",
  content: "General tips for saving money on everyday purchases and household bills.",
};
assert(!isRelevantSearchResult(genericAdvice, "pizza", "D"), "Unrelated general advice must be rejected");

const sameMerchant = [
  { sourceUrl: "https://merchant.example/deal-a", businessName: "Merchant Deal A" },
  { sourceUrl: "https://merchant.example/deal-b", businessName: "Merchant Deal B" },
  { sourceUrl: "https://www.merchant.example/deal-a?utm_source=test#top", businessName: "Merchant Deal A duplicate" },
];
const kept = deduplicateBySourceUrl(sameMerchant);
assert(kept.length === 2, "Distinct offers from one merchant should remain; tracking duplicates should collapse");

console.log("Search quality checks passed.");

// --- Dec 23 live-test regressions ---
assert(isConversationalQuery("Hi Toby, how are you?"), "Greeting variant must not consume quota");
assert(isConversationalQuery("hey Toby what's up"), "Casual greeting must not consume quota");
assert(isConversationalQuery("thanks Toby"), "Thanks must not consume quota");
assert(!isConversationalQuery("Hi Toby, find Pizza Hut deals"), "Shopping request with greeting must search");
assert(!isConversationalQuery("dinner deals near me"), "Dinner search must search");

const dupes = deduplicateOffers([
  { sourceUrl: "https://groupon.com/deals/pizza-hut-5-off", businessName: "Pizza Hut $5 Off Coupon", merchant: "Pizza Hut", estimatedSavings: 5, offerType: "Coupon" },
  { sourceUrl: "https://livingsocial.com/deals/pizza-hut-5-off", businessName: "$5 Off at Pizza Hut", merchant: "Pizza Hut", estimatedSavings: 5, offerType: "Coupon" },
  { sourceUrl: "https://pizzahut.com/deals", businessName: "Pizza Hut Deals", merchant: "Pizza Hut", estimatedSavings: undefined, offerType: "Special" },
  { sourceUrl: "https://hookedonharrys.com/location/ocala", businessName: "Harry's Seafood Bar & Grille", merchant: "Harry's", estimatedSavings: 30, offerType: "Special" },
  { sourceUrl: "https://facebook.com/harrys.ocala", businessName: "Harry's Seafood Bar & Grille Ocala", merchant: "Harry's", estimatedSavings: 30, offerType: "Special" },
]);
assert(dupes.length === 3, `Duplicate coupons/businesses must collapse, got ${dupes.length}`);

const junk = [
  { title: "48 Verified Groupon Promo Codes", url: "https://groupon.com/coupons", content: "Browse verified promo codes and discount offers for restaurants and dinner deals near you today." },
  { title: "Outback Steakhouse opens in Ocala", url: "https://352today.com/news/outback-ocala", content: "News article about a restaurant opening with dinner specials and deals mentioned for local diners." },
  { title: "Eating Out on a Budget", url: "https://example.com/blog/eating-out", content: "Blog tips for dinner deals, restaurant discounts and saving money when eating out with family." },
  { title: "Groupon UK dinner codes", url: "https://www.groupon.co.uk/dinner", content: "UK dinner discount codes and restaurant offers in pounds for customers across the United Kingdom." },
  { title: "Restaurants in Ocala", url: "https://www.groupon.com/local/ocala/restaurants", content: "Browse restaurants in Ocala with dinner deals, discounts and local offers listed for you." },
];
for (const j of junk) assert(!isRelevantSearchResult(j, "dinner deals", "B"), `Junk must be filtered: ${j.title}`);

// --- Dec 23 rerun regressions: retrieval, not just filtering ---
import { buildSearchPlan, classifySearchIntent, sourceRank, hasOfferSignal, extractActionLinks, isBlogNewsAdvice } from "../supabase/functions/_shared/searchQuality.ts";
import { extractAddress, mentionsUserCity } from "../supabase/functions/_shared/geo.ts";

const dinnerPlan = buildSearchPlan("dinner deals", "Ocala, FL", "");
assert(!dinnerPlan.some((pl) => pl.pillar === "D"), "Advice pillar must not run on a dinner-deal search");
assert(dinnerPlan.some((pl) => /Ocala, FL restaurant dinner specials happy hour/.test(pl.query)), "Local food query must target Ocala restaurant specials");
assert(classifySearchIntent("dinner deals").localFood, "Dinner is local-food intent");

const budgetBlog = { title: "Eating Out on a Budget", url: "https://coutooo.github.io/blog/eating-out", content: "Blog tips for dinner deals, restaurant discounts and saving money when eating out with family tonight." };
assert(isBlogNewsAdvice(budgetBlog), "Budget blog must be recognised");
assert(!isRelevantSearchResult(budgetBlog, "dinner deals", "D"), "Budget blog must not survive any pillar on a deal search");

const pizzaPlan = buildSearchPlan("Pizza Hut deals", "Ocala, FL", "");
assert(pizzaPlan[0].includeDomains?.includes("pizzahut.com"), "Chain search must target the official domain");
assert(sourceRank("https://www.pizzahut.com/deals", "pizzahut.com") < sourceRank("https://pizzahutsmenu.com/deals", "pizzahut.com"), "Official Pizza Hut must outrank menu blog");
assert(sourceRank("https://www.pizzahut.com/deals", "pizzahut.com") < sourceRank("https://groupon.com/deals/pizza-hut", "pizzahut.com"), "Official must outrank aggregator");
assert(!isRelevantSearchResult({ title: "Pizza Hut menu prices", url: "https://pizzahutsmenu.com/", content: "Pizza Hut menu blog with deals, discounts and special offers listed for pizza lovers everywhere." }, "Pizza Hut deals", "A"), "Menu blog must be filtered");

const harrysPlan = buildSearchPlan("Harry's Seafood Bar & Grille Ocala deals", "Ocala, FL", "");
assert(harrysPlan.some((pl) => pl.query.includes("Harry's Seafood")), "Named business must be searched by name");
assert(mentionsUserCity("https://hookedonharrys.com/location/ocala", "Ocala", "FL"), "Official location URL is local evidence");
assert(mentionsUserCity("Visit us in Ocala, FL for dinner specials", "Ocala", "FL"), "City/state mention is local evidence");
assert(!mentionsUserCity("Visit us in Tampa, FL", "Ocala", "FL"), "Other city is not local evidence");
const addr = extractAddress("Harry's Seafood, 24 SE 1st Ave, Ocala, FL 34471. Happy hour specials daily.");
assert(addr?.line === "24 SE 1st Ave" && addr.city === "Ocala" && addr.zip === "34471", `Street address must parse for distance, got ${JSON.stringify(addr)}`);
const addr2 = extractAddress("Located at 24 SE 1st Avenue in Ocala, Florida");
assert(addr2?.city === "Ocala" && addr2.state === "FL", `Full state name address must parse, got ${JSON.stringify(addr2)}`);

assert(hasOfferSignal({ title: "Pizza Hut Deals", url: "https://www.pizzahut.com/deals", content: "Current offers for online orders." }), "Official deals page is an offer signal without a $ amount");
assert(hasOfferSignal({ title: "Harry's Ocala", url: "https://hookedonharrys.com/location/ocala", content: "Happy hour daily with specials at the bar." }), "Happy hour is an offer signal");
const actions = extractActionLinks("[Menu](https://hookedonharrys.com/menu) [Reserve](https://www.opentable.com/harrys)", "https://hookedonharrys.com/location/ocala");
assert(actions.menuUrl?.includes("/menu") && actions.reservationUrl?.includes("opentable"), "Real menu/reservation links must be extracted");
assert(!extractActionLinks("No links here", "https://example.com").menuUrl, "No menu link is invented");
console.log("Retrieval checks passed.");

// --- Dec 23 v38 regressions: named local business + dinner junk ---
import {
  buildMapsQuery, extractMerchantName, isJunkDealSource,
  isNamedBusinessResult, isOfficialBusinessPage, stripAreaFromBusinessName,
} from "../supabase/functions/_shared/searchQuality.ts";
import { extractExpirationDate, extractSavings } from "../supabase/functions/_shared/extraction.ts";

const namedTerm = "Harry's Seafood Bar & Grille Ocala";
const officialHarrys = {
  title: "Ocala | Harry's Seafood Bar & Grille",
  url: "https://hookedonharrys.com/location/ocala",
  content: "Harry's Seafood Bar & Grille in Ocala. 24 SE 1st Ave, Ocala, FL 34471. Open daily 11am-10pm. Fresh seafood, steaks, cocktails, private events and catering. Call us or visit today for lunch and dinner with family and friends in downtown Ocala Florida. [Menu](/menus) [Reservations](/reservations)",
};
// Official page has no deal wording and no $ amount: it must still surface.
assert(isRelevantSearchResult(officialHarrys, namedTerm, "B"), "Official named-business page without deal wording must pass");
assert(isNamedBusinessResult(officialHarrys, "Harry's Seafood Bar & Grille"), "Official page is a named-business result");
assert(isOfficialBusinessPage(officialHarrys, "Harry's Seafood Bar & Grille"), "hookedonharrys.com is the official page");
assert(sourceRank(officialHarrys.url, undefined, "Harry's Seafood Bar & Grille", officialHarrys.title) === 0, "Official named page ranks first");
assert(sourceRank("https://restaurants-florida.nears.me/harrys-ocala", undefined, "Harry's Seafood Bar & Grille", "Harry's Seafood Bar & Grille Ocala") > 0, "Guide listing must not outrank official");
const harrysActions = extractActionLinks(officialHarrys.content, officialHarrys.url);
assert(harrysActions.menuUrl === "https://hookedonharrys.com/menus", `Relative menu link must resolve, got ${harrysActions.menuUrl}`);
assert(harrysActions.reservationUrl === "https://hookedonharrys.com/reservations", `Relative reservation link must resolve, got ${harrysActions.reservationUrl}`);
assert(stripAreaFromBusinessName("Harry's Seafood Bar & Grille Ocala", "Ocala, FL") === "Harry's Seafood Bar & Grille", "City must leave the quoted business name");
const namedPlan = buildSearchPlan(namedTerm, "Ocala, FL", "");
assert(namedPlan[0].query.includes(`"Harry's Seafood Bar & Grille" Ocala, FL official`), `Named plan must target official page first, got ${namedPlan[0].query}`);
assert(namedPlan.every((pl) => pl.excludeDomains.includes("instagram.com") && pl.excludeDomains.includes("yelp.com") && pl.excludeDomains.includes("tiktok.com")), "Named plan must exclude social/review domains");

const namedJunk = [
  { title: "Happy Hour in Ocala, FL: Times & Deals by Day (Oct 2026)", url: "https://onlyinocala.com/happy-hour", content: "Happy hour deals in Ocala including Harry's Seafood Bar and Grille specials, discounts and offers at many restaurants around town every weekday afternoon." },
  { title: "Kids Eat Free in Ocala, FL", url: "https://onlyinocala.com/kids-eat-free", content: "Kids eat free deals in Ocala including Harry's Seafood specials and restaurant discounts for families dining out around town this week." },
  { title: "Harry's Seafood Bar & Grille Lakeland", url: "https://www.yelp.com/biz/harrys-seafood-bar-and-grille-lakeland", content: "Harry's Seafood Bar and Grille in Lakeland, FL reviews, photos, dinner specials and happy hour deals for seafood lovers visiting the area today." },
  { title: "Hooked on Harry's on Instagram", url: "https://www.instagram.com/hookedonharrys/", content: "Harry's Seafood Bar and Grille Ocala: buy $100 in gift cards, get a FREE $30 bonus gift card, ends December 24. Dinner deals and specials." },
];
for (const j of namedJunk) assert(!isRelevantSearchResult(j, namedTerm, "B"), `Named-search junk must be filtered: ${j.url}`);

const dinnerJunk = [
  { title: "Ocala dinner deals", url: "https://www.tiktok.com/@foodie/video/123", content: "Dinner deals and restaurant specials in Ocala Florida, cheap eats, happy hour discounts and food offers you need to try this week with friends." },
  { title: "Monday Food Deals", url: "https://dailyeathours.com/monday-food-deals", content: "Monday food deals, dinner specials, restaurant discounts and happy hour offers across many chains and local restaurants for hungry diners everywhere." },
  { title: "Best Restaurants in Ocala, FL", url: "https://www.yelp.com/search?find_desc=restaurants&find_loc=Ocala%2C+FL", content: "Yelp search results for dinner deals, restaurant specials, happy hour discounts and offers in Ocala Florida from local businesses and chains." },
  { title: "Happy Hour in Ocala, FL: Times & Deals by Day", url: "https://onlyinocala.com/happy-hour", content: "Happy hour specials and dinner deals at restaurants in Ocala Florida, discounts and offers listed by day for local diners and visitors." },
  { title: "Valpak Coupons in Ocala", url: "https://www.valpak.com/ocala-fl/coupons", content: "Valpak coupons for dinner deals, restaurant specials, discounts and offers in Ocala Florida for local dining and family meals this month." },
];
for (const j of dinnerJunk) {
  assert(isJunkDealSource(j), `Dinner junk source must be recognised: ${j.url}`);
  assert(!isRelevantSearchResult(j, "dinner deals", "B"), `Dinner junk must be filtered: ${j.url}`);
}
// Official happy-hour page is not a listicle.
assert(isRelevantSearchResult(
  { title: "IHOP Happy Hour Specials in Ocala", url: "https://www.ihop.com/en/specials", content: "IHOP happy hour dinner specials and deals at 1124 Southwest Pine Avenue, Ocala, FL. Discounts on entrees every weekday afternoon for dine-in guests." },
  "dinner deals", "B"), "Official chain specials page must pass");

// Same business twice collapses and enriches (Black Sheep, Applebee's, Harry's guide).
const merged = deduplicateOffers([
  { sourceUrl: "https://hookedonharrys.com/location/ocala", businessName: "Ocala | Harry's Seafood Bar & Grille", merchant: "Harry's Seafood Bar & Grille", isLocal: true, websiteUrl: "https://hookedonharrys.com/location/ocala" },
  { sourceUrl: "https://restaurants-florida.nears.me/harrys", businessName: "Harry's Seafood Bar & Grille Ocala", merchant: "Harry's Seafood Bar & Grille", isLocal: true, distance: "1.8 miles away", distanceMiles: 1.8, mapsUrl: "https://www.google.com/maps/dir/?api=1&destination=24%20SE%201st%20Ave%2C%20Ocala%2C%20FL" },
  { sourceUrl: "https://theblacksheeponbroadway.com/events", businessName: "Events at The Black Sheep on Broadway", merchant: "The Black Sheep on Broadway", isLocal: true },
  { sourceUrl: "https://theblacksheeponbroadway.com/", businessName: "The Black Sheep on Broadway", merchant: "The Black Sheep on Broadway", isLocal: true, menuUrl: "https://theblacksheeponbroadway.com/menu" },
  { sourceUrl: "https://restaurants.applebees.com/fl/ocala/2615-sw-19th-ave-rd", businessName: "Applebee's Grill + Bar Ocala", merchant: "Applebee's", isLocal: true },
  { sourceUrl: "https://www.applebees.com/en/specials", businessName: "Applebee's Specials", merchant: "Applebee's", isLocal: true },
]);
assert(merged.length === 3, `Same business must collapse to one result each, got ${merged.length}`);
assert(merged[0].distanceMiles === 1.8 && !!merged[0].mapsUrl, "Guide address/distance must merge into the official result");
assert(merged[1].menuUrl?.includes("/menu"), "Menu link must merge into the kept business result");

// Merchant names are never truncated.
assert(extractMerchantName({ title: "Events", url: "https://theblacksheeponbroadway.com/events", content: "Live music and dinner specials at The Black Sheep on Broadway in Ocala this weekend." }) === "The Black Sheep on Broadway", "Merchant must not truncate to 'The Black'");
assert(extractMerchantName({ title: "Specials", url: "https://www.applebees.com/en/specials", content: "Dinner deals and happy hour specials at Applebee's in Ocala, Florida." }) === "Applebee's", "Merchant must not truncate to 'Applebee'");

// Maps destinations: address or business+city, never a page title.
assert(buildMapsQuery({ addressLine: "24 SE 1st Ave", addressCity: "Ocala", addressState: "FL" }) === "24 SE 1st Ave, Ocala, FL", "Maps must use the street address");
assert(buildMapsQuery({ businessName: "Harry's Seafood Bar & Grille Ocala", city: "Ocala", state: "FL" }) === "Harry's Seafood Bar & Grille, Ocala, FL", "Maps must use business name + city");
assert(buildMapsQuery({ merchant: "Happy Hour in Ocala, FL: Times & Deals by Day", city: "Ocala", state: "FL" }) === undefined, "Maps must never use a listicle title");

// Expiration garbage is rejected; real dates still parse.
assert(extractExpirationDate("Happy hour through Friday 11 at participating restaurants") === undefined, "'through Friday 11' is not an expiration");
assert(extractExpirationDate("Offer ends December 24th")?.includes("December 24"), "Real expiration must parse");
assert(extractExpirationDate("Valid through 2/30/2027") === undefined, "Impossible calendar date must be rejected");

// Savings: explicit bonus amount only, never the purchase denomination.
const bonus = extractSavings("Buy $100 in gift cards and get a FREE $30 bonus gift card, ends December 24");
assert(bonus.amount === 30, `Explicit $30 bonus must show as $30, got ${bonus.amount}`);
assert(extractSavings("Gift cards available in $25, $50 and $100 amounts for dinner").amount === undefined, "Gift-card denominations are not savings");
console.log("Named-local and dinner-junk regression checks passed.");

// Merchant/Maps/reserve flaws spotted in the v39 dinner re-test.
assert(extractMerchantName({ title: "Carrabba's Italian Grill", url: "https://locations.carrabbas.com/florida/ocala/2370-sw-college-rd", content: "Dinner specials and happy hour at Ocala, Florida location. Gift card bonus offer available now for guests." }) === "Carrabba's Italian Grill", "Merchant must not be the city 'Ocala'");
assert(extractMerchantName({ title: "Cantina", url: "https://cantina.example.com/", content: "Happy hour specials at Cantina Tex-Mex & Tequila in Ocala this week for dinner guests." }) === "Cantina Tex-Mex & Tequila", "Hyphenated merchant names stay whole");
assert(!extractActionLinks("[Reserve](https://example.com/assets/reserved_sign.png)", "https://example.com/").reservationUrl, "An image file is not a reservation link");
assert(isJunkDealSource({ title: "Cantina Tex-Mex Ocala", url: "https://www.findglocal.com/US/Ocala/123/Cantina", content: "Dinner deals and happy hour specials in Ocala Florida for local diners." }), "findglocal guide listing is dinner junk");
const noteMerged = deduplicateOffers([
  { sourceUrl: "https://theblacksheeponbroadwayocala.com/events", businessName: "Best Restaurant Ocala, FL", merchant: "The Black Sheep On Broadway", isLocal: true, locationNote: "Ocala, FL — in your city. Exact distance needs a street address in the listing." },
  { sourceUrl: "https://theblacksheeponbroadwayocala.com/", businessName: "The Black Sheep on Broadway", merchant: "The Black Sheep On Broadway", isLocal: true, distance: "1.9 miles away", distanceMiles: 1.9, locationNote: "123 Broadway, Ocala, FL — 1.9 miles away from your saved ZIP 34471." },
]);
assert(noteMerged.length === 1 && noteMerged[0].distanceMiles === 1.9 && /1\.9 miles/.test(noteMerged[0].locationNote || ""), "Merged distance must carry its matching location note");
console.log("v39 re-test flaw regression checks passed.");

// Card-title and wrong-city guide flaws from the v40 Harry's re-test.
import { cleanBusinessTitle } from "../supabase/functions/_shared/searchQuality.ts";
assert(cleanBusinessTitle("Ocala | Harry's Seafood Bar & Grille") === "Harry's Seafood Bar & Grille", "Card title must not be the bare city 'Ocala'");
assert(cleanBusinessTitle("Reservations | La Cuisine") === "La Cuisine", "Card title must not be the page label 'Reservations'");
assert(cleanBusinessTitle("Pizza Hut Coupons & Deals") === "Pizza Hut Coupons & Deals", "Plain titles stay whole");
assert(extractMerchantName({ title: "18 South Restaurant & Saloon", url: "https://18southocala.com/", content: "Happy hour dinner specials in Ocala Florida for local guests every weekday." }) === "18 South Restaurant & Saloon", "Digit-start business name must be the merchant");
assert(!isRelevantSearchResult(
  { title: "Harry's Seafood Bar & Grille: St. Augustine, 46 Avenida Menendez", url: "https://www.findglocal.com/US/Saint-Augustine/123/Harrys", content: "Harry's Seafood Bar and Grille happy hour specials and dinner deals in Saint Augustine Florida for visiting diners." },
  namedTerm, "B", "Ocala"), "Wrong-city guide listing must be filtered for a named search");
assert(isRelevantSearchResult(
  { title: "Harry's Seafood Bar & Grille Ocala", url: "https://restaurants-florida.nears.me/harrys-ocala", content: "Harry's Seafood Bar and Grille at 24 SE 1st Ave, Ocala, FL 34471. Happy hour specials and dinner deals daily." },
  namedTerm, "B", "Ocala"), "Own-city guide fallback may remain for a named search");
console.log("Card-title and wrong-city guide regression checks passed.");
assert(cleanBusinessTitle("Cantina Tex-Mex & Tequila - Ocala") === "Cantina Tex-Mex & Tequila", "Hyphenated names must not truncate at the hyphen");
assert(cleanBusinessTitle("Ocala - Harry's Seafood Bar & Grille") === "Harry's Seafood Bar & Grille", "Hyphen-separated city segment must not be the card title");
assert(buildMapsQuery({ merchant: "18 South Restaurant & Saloon", city: "Ocala", state: "FL" }) === "18 South Restaurant & Saloon, Ocala, FL", "Digit-start business names get a Maps destination");
