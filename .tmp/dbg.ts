import { extractExpirationDate, extractSavings } from "../supabase/functions/_shared/extraction.ts";
console.log("1", JSON.stringify(extractSavings("New store opening downtown this weekend")));
console.log("2", JSON.stringify(extractExpirationDate("Sale ends 12/31/2026", new Date("2026-10-31T00:00:00Z"))));
console.log("3", JSON.stringify(extractExpirationDate("Expires January 2, 2025", new Date("2026-10-31T00:00:00Z"))));
console.log("4", JSON.stringify(extractSavings("Get $1,200 cash back on solar installs")));
console.log("5", JSON.stringify(extractExpirationDate("Offer valid through December 31", new Date("2026-10-31T00:00:00Z"))));
