import {
  deduplicateBySourceUrl,
  isRelevantSearchResult,
  isConversationalGreeting,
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

assert(isConversationalGreeting("what's up Toby"), "A casual Toby greeting must not trigger deal search");
assert(isConversationalGreeting("Hey, Toby!"), "A direct greeting must not trigger deal search");
assert(!isConversationalGreeting("find pizza deals near me"), "A shopping request must not be treated as a greeting");

console.log("Search quality checks passed.");
