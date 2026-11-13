// supabase/functions/search-deals/index.ts
import { createClient } from "npm:@supabase/supabase-js@2";

// supabase/functions/_shared/cors.ts
var DEV_ORIGINS = [
  "http://localhost:5173",
  "http://localhost:4173",
  "http://localhost:3000",
  "http://127.0.0.1:5173",
  "http://127.0.0.1:4173",
  "http://127.0.0.1:3000"
];
function allowedOrigins() {
  const configured = (Deno.env.get("ALLOWED_ORIGINS") || "").split(",").map((value) => value.trim().replace(/\/+$/, "")).filter(Boolean);
  return [.../* @__PURE__ */ new Set([...configured, ...DEV_ORIGINS])];
}
function resolveCors(req) {
  const origin = (req.headers.get("Origin") || "").replace(/\/+$/, "");
  const headers = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey, X-Unlock-Token",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin"
  };
  if (origin && allowedOrigins().includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}
function jsonResponse(body, status, cors) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    }
  });
}

// supabase/functions/_shared/crypto.ts
var encoder = new TextEncoder();
var decoder = new TextDecoder();
function base64UrlEncode(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function aesKey(secret) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(secret));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt"
  ]);
}
async function sealJson(secret, payload) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await aesKey(secret);
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(JSON.stringify(payload))
  );
  return `${base64UrlEncode(iv)}.${base64UrlEncode(new Uint8Array(cipher))}`;
}
async function getUnlockSecret(supabase) {
  const fromEnv = Deno.env.get("UNLOCK_SECRET");
  if (fromEnv && fromEnv.length >= 24) return fromEnv;
  const { data } = await supabase.from("api_secrets").select("api_key").eq("service", "unlock_secret").maybeSingle();
  if (data?.api_key && data.api_key.length >= 24) return data.api_key;
  const generated = base64UrlEncode(crypto.getRandomValues(new Uint8Array(48)));
  const { error } = await supabase.from("api_secrets").insert({ service: "unlock_secret", api_key: generated });
  if (!error) return generated;
  const { data: retry } = await supabase.from("api_secrets").select("api_key").eq("service", "unlock_secret").maybeSingle();
  return retry?.api_key ?? null;
}

// supabase/functions/_shared/rateLimit.ts
function clientIp(req) {
  const forwarded = req.headers.get("x-forwarded-for") || "";
  const first = forwarded.split(",")[0].trim();
  return first || req.headers.get("cf-connecting-ip") || "unknown";
}
async function consumeRateLimit(supabase, limitKey, maxCount, windowSeconds) {
  const { data, error } = await supabase.rpc("consume_rate_limit", {
    p_key: limitKey,
    p_max: maxCount,
    p_window_seconds: windowSeconds
  });
  if (error) {
    console.error("rate limit check failed", error.message);
    return true;
  }
  return data !== false;
}

// supabase/functions/_shared/extraction.ts
var MONTH_NAMES = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december"
];
var DAY_MS = 24 * 60 * 60 * 1e3;
function monthIndex(name) {
  const lower = name.toLowerCase();
  if (lower.length < 3) return -1;
  return MONTH_NAMES.findIndex((m) => m.startsWith(lower.slice(0, 3)));
}
function normalizeYear(raw) {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return NaN;
  if (raw.length <= 2) return 2e3 + n;
  return n;
}
function resolveCalendarDate(month, day, yearRaw, now) {
  if (month < 0 || month > 11) return null;
  if (!Number.isInteger(day) || day < 1 || day > 31) return null;
  if (yearRaw) {
    const year = normalizeYear(yearRaw);
    if (!Number.isFinite(year)) return null;
    return { date: new Date(Date.UTC(year, month, day)), hadYear: true };
  }
  const currentYear = now.getUTCFullYear();
  let candidate = new Date(Date.UTC(currentYear, month, day));
  if (candidate.getTime() < now.getTime() - 14 * DAY_MS) {
    candidate = new Date(Date.UTC(currentYear + 1, month, day));
  }
  return { date: candidate, hadYear: false };
}
function formatResolvedDate(raw, resolved, now) {
  const label = raw.replace(/\s+/g, " ").trim();
  if (!resolved) return label;
  if (resolved.date.getTime() < now.getTime() - DAY_MS) {
    return `${label} (may be expired)`;
  }
  return label;
}
function extractExpirationDate(content, now = /* @__PURE__ */ new Date()) {
  const monthDay = String.raw`([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(\d{2,4}))?`;
  const trigger = String.raw`(?:expir(?:e[sd]?|ation|ing)|valid\s+(?:through|until|till)|ends?|through|until|till|good\s+(?:through|until))`;
  const namedPatterns = [
    new RegExp(String.raw`${trigger}\s*(?:on|by|:)?\s*${monthDay}`, "i"),
    new RegExp(String.raw`${monthDay}\s*(?:expiration|expiry)`, "i")
  ];
  for (const pattern of namedPatterns) {
    const match = content.match(pattern);
    if (!match) continue;
    const resolved = resolveCalendarDate(
      monthIndex(match[1]),
      Number.parseInt(match[2], 10),
      match[3],
      now
    );
    return formatResolvedDate(match[0], resolved, now);
  }
  const numericPattern = new RegExp(
    String.raw`${trigger}\s*(?:on|by|:)?\s*(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)`,
    "i"
  );
  const numericStandalone = /(\d{1,2}\/\d{1,2}\/\d{2,4})\s*(?:expiration|expiry|valid\s+until)/i;
  const numeric = content.match(numericPattern) || content.match(numericStandalone);
  if (numeric) {
    const parts = numeric[1].split("/").map((p) => p.trim());
    const resolved = resolveCalendarDate(
      Number.parseInt(parts[0], 10) - 1,
      Number.parseInt(parts[1], 10),
      parts[2],
      now
    );
    return formatResolvedDate(numeric[0], resolved, now);
  }
  return void 0;
}
function toAmount(raw) {
  return Number.parseFloat(raw.replace(/,/g, ""));
}
function extractSavings(content) {
  const patterns = [
    /save\s*(?:up\s*to\s*)?\$\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/i,
    /\$\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:off|discount|savings|saved|cash\s*back|cashback|rebate|bonus|credit)\b/i,
    /\$\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)\s*back\b/i
  ];
  for (const pattern of patterns) {
    const match = content.match(pattern);
    if (!match) continue;
    const amount = toAmount(match[1]);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    return {
      amount,
      note: "Dollar-amount discount found in the source \u2014 your actual savings depend on what you buy",
      confidence: "high"
    };
  }
  const percentPatterns = [
    /(\d{1,3})\s*%\s*(?:off|discount|savings|saved|cash\s*back|cashback|back)\b/i,
    /save\s*(?:up\s*to\s*)?(\d{1,3})\s*%/i,
    /(\d{1,3})\s*%\s*off\b/i
  ];
  for (const pattern of percentPatterns) {
    const match = content.match(pattern);
    if (!match) continue;
    const pct = Number.parseInt(match[1], 10);
    if (!Number.isFinite(pct) || pct <= 0) continue;
    return {
      note: `${pct}% off mentioned in the source \u2014 the dollar amount depends on your purchase`,
      confidence: "medium"
    };
  }
  if (/buy\s+one\s+get\s+one\s+(?:free|(\d{1,3})\s*%?\s*off)/i.test(content)) {
    return {
      note: "Buy-one-get-one offer found in the source \u2014 savings depend on item price",
      confidence: "medium"
    };
  }
  if (/free\s*shipping/i.test(content)) {
    return {
      note: "Free shipping offer found in the source \u2014 shipping savings depend on your order",
      confidence: "medium"
    };
  }
  const hasDealTerms = /deal|offer|discount|sale|save|special|coupon|promo|rebate|clearance/i.test(
    content
  );
  if (hasDealTerms) {
    return {
      note: "Offer mentioned in the source but no specific savings amount was found \u2014 click through to verify current pricing",
      confidence: "low"
    };
  }
  return {
    note: "No specific offer details found in the source \u2014 check the link to see if a deal is available",
    confidence: "low"
  };
}

// supabase/functions/search-deals/index.ts
var SEARCH_YEAR = (/* @__PURE__ */ new Date()).getUTCFullYear();
var PILLAR_CONFIG = [
  {
    pillar: "A",
    label: "Coupons & Cash-Back",
    query: ({ term, stores }) => `${term} coupon code promo code discount ${stores} ${SEARCH_YEAR}`
  },
  {
    pillar: "B",
    label: "Local Deals & Events",
    query: ({ term, location, stores }) => `${term} local deals in-store specials ${location}${stores}`
  },
  {
    pillar: "C",
    label: "Rebates & Loyalty Hacks",
    query: ({ term }) => `${term} manufacturer rebate loyalty program rewards sign up bonus`
  },
  {
    pillar: "D",
    label: "Strategic Savings Advice",
    query: ({ term }) => `how to save money on ${term} price match negotiation cheaper alternatives`
  }
];
function extractHostname(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
function cleanTitle(title) {
  return title.replace(/\s*[|–\-—]\s*.*$/, "").replace(/\s*•\s*.*$/, "").replace(/\s*::\s*.*$/, "").trim().substring(0, 80);
}
function dealFingerprint(url, title) {
  const input = `${url.toLowerCase()}::${title.toLowerCase()}`;
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return `${hash.toString(16)}`;
}
function truncateDescription(text, maxLen = 240) {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const truncated = clean.substring(0, maxLen);
  const lastSentence = truncated.lastIndexOf(". ");
  if (lastSentence > maxLen * 0.5) {
    return truncated.substring(0, lastSentence + 1);
  }
  return truncated + "...";
}
function extractMerchant(result, hostname) {
  const content = result.content || "";
  const title = result.title || "";
  const atStoreMatch = content.match(/\bat\s+([A-Z][a-zA-Z0-9]+(?:\s+[A-Z][a-zA-Z0-9]+)?)\b/);
  if (atStoreMatch) return atStoreMatch[1];
  const knownRetailers = [
    "Walmart",
    "Target",
    "Amazon",
    "Best Buy",
    "Costco",
    "Kroger",
    "Dollar General",
    "Dollar Tree",
    "Family Dollar",
    "Walgreens",
    "CVS",
    "Home Depot",
    "Lowes",
    "Macy's",
    "Kohl's",
    "TJ Maxx",
    "Marshalls",
    "Ross",
    "Aldi",
    "Trader Joe's",
    "Publix",
    "Safeway",
    "Sam's Club",
    "BJ's",
    "Rite Aid",
    "Staples",
    "Office Depot",
    "Big Lots",
    "Five Below",
    "IKEA",
    "Nordstrom",
    "Gap",
    "Old Navy"
  ];
  for (const retailer of knownRetailers) {
    if (content.includes(retailer) || title.includes(retailer)) {
      return retailer;
    }
  }
  const domainMatch = hostname.match(/^([a-z]+)/);
  if (domainMatch) {
    return domainMatch[1].charAt(0).toUpperCase() + domainMatch[1].slice(1);
  }
  return void 0;
}
function detectOfferType(content) {
  const lower = content.toLowerCase();
  if (/coupon\s*code|promo\s*code|promo\s*code/.test(lower)) return "Coupon Code";
  if (/cashback|cash\s*back/.test(lower)) return "Cash Back";
  if (/rebate/.test(lower)) return "Rebate";
  if (/buy\s+one\s+get\s+one|bogo/.test(lower)) return "BOGO";
  if (/loyalty|rewards?\s+program|sign\s*up\s*bonus/.test(lower)) return "Loyalty Reward";
  if (/clearance|closeout|final\s*sale/.test(lower)) return "Clearance";
  if (/free\s*shipping/.test(lower)) return "Free Shipping";
  if (/\d{1,2}%\s*off|save\s+\d{1,2}%/.test(lower)) return "Percent Off";
  if (/\$\d+\s*off|save\s*\$/.test(lower)) return "Dollar Off";
  if (/price\s*match/.test(lower)) return "Price Match";
  return void 0;
}
function extractPromoCode(content) {
  const patterns = [
    /(?:promo|coupon|code)\s*[:#]\s*([A-Z0-9]{3,20})\b/i,
    /use\s+code\s+([A-Z0-9]{3,20})\b/i,
    /code\s+([A-Z0-9]{3,20})\s+at\s+checkout/i,
    /promo\s*code\s*[:\s]+([A-Z0-9]{3,20})\b/i,
    /with\s+code\s+([A-Z0-9]{3,20})\b/i
  ];
  for (const pattern of patterns) {
    const match = content.match(pattern);
    if (match) return match[1].toUpperCase();
  }
  return void 0;
}
function detectLocation(result, pillar, zipCode, favoriteStores) {
  const content = (result.content || "").toLowerCase();
  const title = (result.title || "").toLowerCase();
  const fullText = `${content} ${title}`;
  if (pillar === "D") {
    return {
      label: "unverified",
      note: "Savings strategy \u2014 not a location-specific offer",
      isLocal: false
    };
  }
  if (pillar === "B") {
    const hasSpecificLocation = /\b\d{5}\b/.test(content) || /in\s+your\s+area|at\s+your\s+local|near\s+you/.test(content) || zipCode && content.includes(zipCode);
    const mentionedStores2 = (favoriteStores || []).filter((store) => {
      const storeLower = store.toLowerCase();
      return content.includes(storeLower) || title.includes(storeLower);
    });
    if (mentionedStores2.length > 0 && hasSpecificLocation) {
      return {
        label: "store-specific",
        note: `Available at ${mentionedStores2[0]} \u2014 location based on search results`,
        isLocal: true,
        distance: "Nearby"
      };
    }
    if (hasSpecificLocation) {
      return {
        label: "local",
        note: zipCode ? `Local deal found near ZIP code ${zipCode}` : "Local deal found based on your area",
        isLocal: true,
        distance: "Nearby"
      };
    }
    return {
      label: "unverified",
      note: "Found in local deals search but no specific store location was identified \u2014 verify local availability before visiting",
      isLocal: false
    };
  }
  const hasGeoRestriction = /\bonly\s+(?:at|in|available\s+at)\b/.test(fullText) || /select\s+(?:locations|stores|areas)/.test(fullText) || /not\s+(?:available|valid)\s+(?:in|at)\s+(?:all\s+)?(?:locations|stores|areas)/.test(fullText);
  const participatingOnly = /participating\s+(?:locations|stores|retailers)/.test(fullText);
  const mentionedStores = (favoriteStores || []).filter((store) => {
    const storeLower = store.toLowerCase();
    return content.includes(storeLower) || title.includes(storeLower);
  });
  if (hasGeoRestriction || participatingOnly) {
    return {
      label: "national",
      note: "National offer \u2014 local availability may vary. Check if your local store is participating.",
      isLocal: false
    };
  }
  if (mentionedStores.length > 0) {
    return {
      label: "national",
      note: `Offer found mentioning ${mentionedStores[0]} \u2014 appears to be a national offer. Verify it's available at your local store.`,
      isLocal: false
    };
  }
  return {
    label: "national",
    note: "National offer \u2014 local availability may vary",
    isLocal: false
  };
}
function assessVerification(result, savings, promoCode, expirationDate, offerType, pillar) {
  const content = result.content || "";
  const contentLower = content.toLowerCase();
  if (pillar === "D") {
    return {
      label: "partially-verified",
      note: "Savings strategy from a web source \u2014 advice quality varies. Read the full article for details."
    };
  }
  const hasPromoCode = !!promoCode;
  const hasDollarSavings = savings.confidence === "high";
  const hasPercentOff = savings.confidence === "medium";
  const hasOfferType = !!offerType;
  const hasExpiration = !!expirationDate;
  const isAggregator = /retailmenot|slickdeals|couponfollow|coupons\.com|dealnews|bradsdeals|groupon|cashbackmonitor/.test(
    result.url.toLowerCase()
  );
  if (hasPromoCode && hasDollarSavings && hasOfferType) {
    let note = "Specific promo code, savings amount, and offer type found in source.";
    if (hasExpiration) {
      note += ` Expires ${expirationDate}.`;
    }
    note += " Verify the code works at checkout before purchasing.";
    return { label: "verified", note };
  }
  if (hasPromoCode && hasOfferType) {
    let note = "Promo code and offer type found in source, but exact savings could not be confirmed.";
    if (hasExpiration) {
      note += ` Expires ${expirationDate}.`;
    }
    note += " Test the code at checkout to confirm the discount.";
    return { label: "partially-verified", note };
  }
  if (hasDollarSavings && hasOfferType) {
    let note = `Specific savings amount and offer type found in source${isAggregator ? " (deal aggregator site)" : ""}.`;
    if (hasExpiration) {
      note += ` Expires ${expirationDate}.`;
    } else {
      note += " No expiration date found \u2014 the offer may have expired.";
    }
    note += " Click through to confirm the deal is still active.";
    return { label: "verified", note };
  }
  if (hasPercentOff && hasOfferType) {
    let note = `Percentage discount found in source${isAggregator ? " (deal aggregator site)" : ""}.`;
    if (hasExpiration) {
      note += ` Expires ${expirationDate}.`;
    } else {
      note += " No expiration date found \u2014 the offer may have expired.";
    }
    note += " Click through to confirm the deal is still active and check final pricing.";
    return { label: "partially-verified", note };
  }
  if (hasOfferType) {
    let note = `Offer found${isAggregator ? " on deal aggregator site" : ""}, but specific savings details could not be extracted from the source.`;
    if (hasExpiration) {
      note += ` Expires ${expirationDate}.`;
    }
    note += " Click through to check current pricing and offer details.";
    return { label: "partially-verified", note };
  }
  if (contentLower.includes("deal") || contentLower.includes("offer") || contentLower.includes("discount")) {
    return {
      label: "unverified",
      note: "Page mentions deals or offers but no specific deal details could be extracted. Check the source link to see if a current offer is available."
    };
  }
  return {
    label: "unverified",
    note: "No specific deal details found in the source content. This may be a general information page rather than an active offer. Check the link to verify."
  };
}
function isRelevant(result, term, pillar) {
  const text = `${result.title} ${result.content}`.toLowerCase();
  const queryWords = term.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  const matchedWords = queryWords.filter((w) => text.includes(w));
  if (matchedWords.length === 0 && queryWords.length > 0) return false;
  const junkPatterns = [
    /404|not found|page not found|access denied|suspended domain/i,
    /pinterest|facebook\.com\/(posts|photos)/i,
    /login|sign\s*in\s*to\s*(?:continue|view)/i,
    /are\s+you\s+a\s+robot|captcha/i
  ];
  for (const pattern of junkPatterns) {
    if (pattern.test(result.title) || pattern.test(result.url)) return false;
  }
  if (pillar !== "D") {
    const dealTerms = /deal|offer|discount|sale|save|special|coupon|promo|rebate|clearance|bogo|cashback|cash\s*back|off\b/i;
    if (!dealTerms.test(text)) return false;
  }
  if ((result.content || "").trim().length < 50) return false;
  return true;
}
function deduplicateDeals(deals) {
  const seen = /* @__PURE__ */ new Set();
  const result = [];
  for (const deal of deals) {
    const normalizedUrl = deal.sourceUrl.replace(/\/$/, "").toLowerCase();
    if (seen.has(normalizedUrl)) continue;
    const nameKey = deal.businessName.substring(0, 30).toLowerCase().trim();
    if (seen.has(nameKey)) continue;
    seen.add(normalizedUrl);
    seen.add(nameKey);
    result.push(deal);
  }
  return result;
}
function buildSteps(result, hasPromoCode, pillarLabel, offerType) {
  const hostname = extractHostname(result.url);
  const steps = [];
  if (pillarLabel === "Strategic Savings Advice") {
    steps.push(`Read the full guide on ${hostname} for detailed savings strategies.`);
    steps.push("Compare prices across multiple retailers before making a purchase.");
    steps.push("Check if your preferred store offers price matching with competitors.");
    return steps;
  }
  steps.push(`Click the source link to visit ${hostname} and review the offer.`);
  if (offerType === "Rebate") {
    steps.push("Check the rebate eligibility requirements and purchase window.");
    steps.push("Complete your purchase and save the receipt.");
    steps.push("Submit the rebate form online or by mail within the required timeframe.");
  } else if (offerType === "Loyalty Reward") {
    steps.push("Sign up for the store's loyalty or rewards program if you haven't already.");
    steps.push("Check if the offer requires a minimum purchase or specific item.");
    steps.push("Complete your purchase using your loyalty account to earn the bonus.");
  } else if (hasPromoCode) {
    steps.push(`Add your items to the cart and proceed to checkout.`);
    steps.push("Reveal the promo code on this card, then enter it in the discount field.");
    steps.push("Verify the discount is applied before completing your purchase.");
  } else if (offerType === "BOGO") {
    steps.push("Add two qualifying items to your cart.");
    steps.push("The discount should apply automatically at checkout \u2014 verify before completing.");
  } else {
    steps.push("Review the offer details and check if it's still active.");
    steps.push("Follow the on-site instructions to redeem the deal.");
    steps.push("Confirm the discount or offer is applied before completing your purchase.");
  }
  return steps;
}
async function extractDealFromResult(result, pillar, pillarLabel, index, secret, zipCode, favoriteStores) {
  if (!result.title || !result.url) return null;
  const content = result.content || "";
  const hostname = extractHostname(result.url);
  const savings = extractSavings(content);
  const extractedCode = extractPromoCode(content);
  const promoCode = extractedCode;
  const offerType = detectOfferType(content);
  const expirationDate = extractExpirationDate(content);
  const merchant = extractMerchant(result, hostname);
  const location = detectLocation(result, pillar, zipCode, favoriteStores);
  const verification = assessVerification(
    result,
    savings,
    promoCode,
    expirationDate,
    offerType,
    pillar
  );
  const promoRef = extractedCode && secret ? await sealJson(secret, {
    c: extractedCode,
    exp: Date.now() + 7 * 24 * 60 * 60 * 1e3
  }) : void 0;
  return {
    id: `deal-${pillar}-${dealFingerprint(result.url, result.title)}`,
    pillar,
    pillarLabel,
    businessName: cleanTitle(result.title),
    merchant,
    description: truncateDescription(content) || result.title,
    estimatedSavings: savings.amount,
    savingsNote: savings.note,
    savingsConfidence: savings.confidence,
    hasPromo: !!extractedCode,
    promoRef,
    destinationUrl: result.url,
    sourceUrl: result.url,
    sourceName: hostname,
    steps: buildSteps(result, !!extractedCode, pillarLabel, offerType),
    isLocal: location.isLocal,
    distance: location.distance,
    locationLabel: location.label,
    locationNote: location.note,
    verificationLabel: verification.label,
    verificationNote: verification.note,
    expirationDate,
    offerType
  };
}
async function searchPillar(tavilyKey, pillarConfig, term, location, stores, secret, zipCode, favoriteStores) {
  const searchQuery = pillarConfig.query({ term, location, stores });
  const response = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: tavilyKey,
      query: searchQuery,
      search_depth: "advanced",
      max_results: 5,
      include_answer: true
    })
  });
  if (!response.ok) {
    throw new Error(`Search service error: ${response.status}`);
  }
  const data = await response.json();
  const deals = [];
  for (let i = 0; i < (data.results || []).length; i++) {
    if (!isRelevant(data.results[i], term, pillarConfig.pillar)) continue;
    const deal = await extractDealFromResult(
      data.results[i],
      pillarConfig.pillar,
      pillarConfig.label,
      i,
      secret,
      zipCode,
      favoriteStores
    );
    if (deal) deals.push(deal);
  }
  return deals;
}
Deno.serve(async (req) => {
  const cors = resolveCors(req);
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405, cors);
  }
  const origin = req.headers.get("Origin");
  if (origin && !cors["Access-Control-Allow-Origin"]) {
    return jsonResponse({ error: "Origin not allowed." }, 403, cors);
  }
  const authorization = req.headers.get("Authorization") || "";
  if (!/^Bearer\s+\S+$/i.test(authorization)) {
    return jsonResponse({ error: "Authentication required." }, 401, cors);
  }
  try {
    const { query, zipCode, favoriteStores } = await req.json();
    if (!query || !query.trim()) {
      return jsonResponse({ error: "Please enter what you're shopping for." }, 400, cors);
    }
    if (query.length > 200) {
      return jsonResponse({ error: "That search is too long. Please shorten it." }, 400, cors);
    }
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const supabase = createClient(supabaseUrl, serviceRoleKey);
    const allowed = await consumeRateLimit(
      supabase,
      `search:${clientIp(req)}`,
      15,
      5 * 60
    );
    if (!allowed) {
      return jsonResponse(
        { error: "Too many searches in a row. Please wait a few minutes and try again." },
        429,
        cors
      );
    }
    const secret = await getUnlockSecret(supabase);
    const { data: secretRow, error: secretError } = await supabase.from("api_secrets").select("api_key").eq("service", "tavily").maybeSingle();
    if (secretError || !secretRow) {
      return jsonResponse(
        { error: "Search is temporarily unavailable. Please try again later." },
        503,
        cors
      );
    }
    const tavilyKey = secretRow.api_key;
    const term = query.trim();
    const location = zipCode ? `near zip code ${zipCode}` : "near me";
    const stores = favoriteStores && favoriteStores.length > 0 ? ` at ${favoriteStores.join(", ")}` : "";
    const pillarResults = await Promise.allSettled(
      PILLAR_CONFIG.map(
        (pc) => searchPillar(tavilyKey, pc, term, location, stores, secret, zipCode, favoriteStores)
      )
    );
    const allDeals = [];
    let allFailed = true;
    for (const result of pillarResults) {
      if (result.status === "fulfilled") {
        allFailed = false;
        allDeals.push(...result.value);
      }
    }
    if (allFailed) {
      return jsonResponse(
        { error: "Search is temporarily unavailable. Please try again in a moment." },
        502,
        cors
      );
    }
    const dedupedDeals = deduplicateDeals(allDeals);
    const verificationOrder = {
      verified: 0,
      "partially-verified": 1,
      unverified: 2
    };
    dedupedDeals.sort((a, b) => {
      const va = verificationOrder[a.verificationLabel];
      const vb = verificationOrder[b.verificationLabel];
      if (va !== vb) return va - vb;
      if (a.estimatedSavings != null && b.estimatedSavings != null) {
        return b.estimatedSavings - a.estimatedSavings;
      }
      if (a.estimatedSavings != null) return -1;
      if (b.estimatedSavings != null) return 1;
      return 0;
    });
    const pillarsWithResults = PILLAR_CONFIG.filter(
      (pc) => dedupedDeals.some((d) => d.pillar === pc.pillar)
    );
    const dealsWithSavings = dedupedDeals.filter((d) => d.estimatedSavings != null);
    const totalSavings = dealsWithSavings.reduce((sum, d) => sum + (d.estimatedSavings || 0), 0);
    const verifiedCount = dedupedDeals.filter((d) => d.verificationLabel === "verified").length;
    let summary;
    if (dedupedDeals.length === 0) {
      summary = `Toby searched across all 4 savings pillars for "${term}" but couldn't find any active deals or offers right now. Try a more specific search term, or check back later as new deals appear regularly.`;
    } else if (dealsWithSavings.length > 0) {
      summary = `Toby found ${dedupedDeals.length} result${dedupedDeals.length === 1 ? "" : "s"} for "${term}" across ${pillarsWithResults.length} savings categor${pillarsWithResults.length === 1 ? "y" : "ies"}. ${dealsWithSavings.length} include specific savings amounts totaling $${totalSavings.toFixed(2)}${verifiedCount > 0 ? `, and ${verifiedCount} have verified offer details` : ""}. Always verify offers are still active before purchasing.`;
    } else {
      summary = `Toby found ${dedupedDeals.length} result${dedupedDeals.length === 1 ? "" : "s"} for "${term}" across ${pillarsWithResults.length} savings categor${pillarsWithResults.length === 1 ? "y" : "ies"}. No specific dollar savings amounts were found in the sources \u2014 click through to each link to check current pricing and offers. Always verify deals are still active before purchasing.`;
    }
    const searchQueries = {};
    for (const pc of PILLAR_CONFIG) {
      searchQueries[pc.pillar] = pc.query({ term, location, stores });
    }
    return jsonResponse(
      { query: term, summary, deals: dedupedDeals, searchQueries },
      200,
      cors
    );
  } catch (err) {
    console.error("search failed", err instanceof Error ? err.message : "unknown error");
    return jsonResponse(
      { error: "Something went wrong during search. Please try again." },
      500,
      cors
    );
  }
});
