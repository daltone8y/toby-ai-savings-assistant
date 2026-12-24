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
