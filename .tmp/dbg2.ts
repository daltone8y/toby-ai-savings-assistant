const s = "New store opening downtown this weekend";
console.log("bogo", /buy\s+one\s+get\s+one\s+(?:free|(\d{1,3})\s*%?\s*off)/i.test(s));
console.log("free", /free\s*shipping/i.test(s));
console.log("pct1", /(\d{1,3})\s*%\s*(?:off|discount|savings|saved|cash\s*back|cashback|back)\b/i.test(s));
console.log("pct2", /save\s*(?:up\s*to\s*)?(\d{1,3})\s*%/i.test(s));
console.log("pct3", /(\d{1,3})\s*%\s*off\b/i.test(s));
