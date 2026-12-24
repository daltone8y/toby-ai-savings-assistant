/**
 * Geocoding and distance helpers.
 *
 * Rules that matter for Toby's honesty guarantees:
 *  - A distance is only produced when the *deal* has a real street address and
 *    the *user* gave a ZIP code. Anything else is reported as unknown.
 *  - City/state only gives us a city centroid, which is good enough to tell
 *    "same metro" from "three states away" but is never presented as a
 *    distance from the user's home.
 *
 * All network access is injectable so the check scripts run offline.
 */

export interface GeoPoint {
  lat: number;
  lon: number;
}

export interface GeoCache {
  get(key: string): Promise<GeoPoint | null>;
  set(key: string, point: GeoPoint): Promise<void>;
}

export interface GeoDeps {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  cache?: GeoCache | null;
}

export interface ParsedAddress {
  /** Street line when the text contained one, e.g. "1234 S Lamar Blvd". */
  line?: string;
  city: string;
  state: string;
  zip?: string;
}

const EARTH_RADIUS_MILES = 3958.7613;

const STATE_NAMES: Record<string, string> = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA",
  colorado: "CO", connecticut: "CT", delaware: "DE", "district of columbia": "DC",
  florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID", illinois: "IL",
  indiana: "IN", iowa: "IA", kansas: "KS", kentucky: "KY", louisiana: "LA",
  maine: "ME", maryland: "MD", massachusetts: "MA", michigan: "MI",
  minnesota: "MN", mississippi: "MS", missouri: "MO", montana: "MT",
  nebraska: "NE", nevada: "NV", "new hampshire": "NH", "new jersey": "NJ",
  "new mexico": "NM", "new york": "NY", "north carolina": "NC",
  "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR",
  pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC",
  "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT",
  vermont: "VT", virginia: "VA", washington: "WA", "west virginia": "WV",
  wisconsin: "WI", wyoming: "WY", "puerto rico": "PR",
};

/** "Texas" | "tx" | " TX " -> "TX". Unknown input is upper-cased and trimmed. */
export function normalizeState(value: string): string {
  const cleaned = value.trim();
  const named = STATE_NAMES[cleaned.toLowerCase()];
  if (named) return named;
  return cleaned.toUpperCase().slice(0, 2);
}

export function isValidZip(value: string): boolean {
  return /^\d{5}(-\d{4})?$/.test(value.trim());
}

export function haversineMiles(a: GeoPoint, b: GeoPoint): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_MILES * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Distances under a tenth of a mile are centroid artifacts, not real
 * distances (v38 showed IHOP "0.0 miles away" from a same-ZIP centroid).
 * They are suppressed entirely rather than displayed. */
export function isDisplayableDistance(miles: number): boolean {
  return Number.isFinite(miles) && miles >= 0.1;
}

/** "3.4 miles away" style precision without pretending to be survey-grade. */
export function formatMiles(miles: number): string {
  if (!isDisplayableDistance(miles)) return "";
  return miles < 10 ? miles.toFixed(1) : String(Math.round(miles));
}

const STREET_SUFFIX =
  "Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr|Lane|Ln|Way|Parkway|Pkwy|Court|Ct|Place|Pl|Highway|Hwy|Square|Terrace|Ter|Circle|Cir|Trail|Trl";

const VALID_STATE_ABBRS = new Set(Object.values(STATE_NAMES));

export function isValidState(value: string): boolean {
  const cleaned = value.trim();
  return VALID_STATE_ABBRS.has(cleaned.toUpperCase()) || cleaned.toLowerCase() in STATE_NAMES;
}

const STATE_ALT = [
  ...Object.keys(STATE_NAMES).map((name) => name.replace(/\s+/g, "\\s+")),
  ...VALID_STATE_ABBRS,
].join("|");

// The state must be a real state and the city must not be a street suffix:
// the old loose pattern parsed "2615 SW 19th Ave Rd., Ocala, FL" as city
// "Rd.", state "OC" (slicing "Ocala"), mislabelling a local Applebee's as
// outside-area. A second suffix in the street line ("Ave Rd") is consumed
// as part of the line, and every candidate match is validated in turn.
const ADDRESS_RE = new RegExp(
  `(\\d{1,6}\\s+[A-Za-z0-9][A-Za-z0-9.'\\- ]{1,40}?\\b(?:${STREET_SUFFIX})\\.?(?:,?\\s+(?:${STREET_SUFFIX})\\.?)?)` +
    `[,\\s]+(?:in\\s+)?([A-Za-z][A-Za-z .'\\-]{1,28}?),\\s*(${STATE_ALT})\\b(?:\\s+(\\d{5})(?:-\\d{4})?)?`,
  "gi",
);

const CITY_STATE_RE = new RegExp(
  `([A-Za-z][A-Za-z .'\\-]{1,28}),\\s*(${[...VALID_STATE_ABBRS].join("|")})\\s+(\\d{5})(?:-\\d{4})?\\b`,
  "g",
);

const STREET_SUFFIX_WORDS = new Set(
  STREET_SUFFIX.toLowerCase().split("|"),
);

function validCity(city: string): boolean {
  const cleaned = city.replace(/\s+/g, " ").trim().replace(/\.$/, "");
  return cleaned.length >= 2 && !STREET_SUFFIX_WORDS.has(cleaned.toLowerCase());
}

/**
 * Pull a US address out of free text (Tavily snippets). Returns null when the
 * text has no address-shaped evidence — we never guess a location.
 */
export function extractAddress(content: string): ParsedAddress | null {
  if (!content) return null;
  for (const street of content.matchAll(ADDRESS_RE)) {
    const line = street[1].replace(/\s+/g, " ").trim();
    const city = street[2].replace(/\s+/g, " ").trim();
    if (!validCity(city) || !isValidState(street[3])) continue;
    const state = normalizeState(street[3]);
    if (line.length >= 6 && VALID_STATE_ABBRS.has(state)) {
      return { line, city, state, zip: street[4] };
    }
  }
  for (const loose of content.matchAll(CITY_STATE_RE)) {
    const city = loose[1].replace(/\s+/g, " ").trim();
    if (!validCity(city)) continue;
    const state = normalizeState(loose[2]);
    if (VALID_STATE_ABBRS.has(state)) {
      return { city, state, zip: loose[3] };
    }
  }
  return null;
}

function toPoint(lat: unknown, lon: unknown): GeoPoint | null {
  const latitude = Number(lat);
  const longitude = Number(lon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  if (latitude === 0 && longitude === 0) return null;
  return { lat: latitude, lon: longitude };
}

/** Tolerant reader for zippopotam.us responses (zip and city endpoints). */
export function parseZippopotam(data: unknown): GeoPoint | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  const places = Array.isArray(record.places) ? record.places : [];
  for (const place of places) {
    if (!place || typeof place !== "object") continue;
    const entry = place as Record<string, unknown>;
    const point = toPoint(entry.latitude, entry.longitude);
    if (point) return point;
  }
  return toPoint(record.latitude, record.longitude);
}

/** Reader for the US Census geocoder onelineaddress response. */
export function parseCensusAddress(data: unknown): GeoPoint | null {
  const matches = (data as { result?: { addressMatches?: unknown[] } } | null)?.result
    ?.addressMatches;
  if (!Array.isArray(matches) || matches.length === 0) return null;
  const coordinates = (matches[0] as { coordinates?: { x?: unknown; y?: unknown } })
    ?.coordinates;
  if (!coordinates) return null;
  return toPoint(coordinates.y, coordinates.x);
}

async function fetchJson(url: string, deps: GeoDeps): Promise<unknown> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 3000);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: { accept: "application/json", "user-agent": "TobyDealFinder/1.0" },
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function cached(
  key: string,
  deps: GeoDeps,
  load: () => Promise<GeoPoint | null>,
): Promise<GeoPoint | null> {
  if (deps.cache) {
    const hit = await deps.cache.get(key).catch(() => null);
    if (hit) return hit;
  }
  const point = await load();
  if (point && deps.cache) {
    await deps.cache.set(key, point).catch(() => undefined);
  }
  return point;
}

export async function geocodeZip(zip: string, deps: GeoDeps = {}): Promise<GeoPoint | null> {
  const normalized = zip.trim().slice(0, 5);
  if (!/^\d{5}$/.test(normalized)) return null;
  return cached(`zip:${normalized}`, deps, async () => {
    const data = await fetchJson(
      `https://api.zippopotam.us/us/${normalized}`,
      deps,
    );
    return parseZippopotam(data);
  });
}

export async function geocodeCityState(
  city: string,
  state: string,
  deps: GeoDeps = {},
): Promise<GeoPoint | null> {
  const abbr = normalizeState(state);
  const cleanedCity = city.trim();
  if (!cleanedCity || abbr.length !== 2) return null;
  return cached(`city:${abbr}:${cleanedCity.toLowerCase()}`, deps, async () => {
    const data = await fetchJson(
      `https://api.zippopotam.us/us/${abbr}/${encodeURIComponent(cleanedCity)}`,
      deps,
    );
    const point = parseZippopotam(data);
    if (point) return point;
    const census = await fetchJson(
      "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress" +
        `?address=${encodeURIComponent(`${cleanedCity}, ${abbr}`)}` +
        "&benchmark=Public_AR_Current&format=json",
      deps,
    );
    return parseCensusAddress(census);
  });
}

export async function geocodeAddress(
  address: ParsedAddress,
  deps: GeoDeps = {},
): Promise<GeoPoint | null> {
  if (!address.line) {
    if (address.zip) return geocodeZip(address.zip, deps);
    return geocodeCityState(address.city, address.state, deps);
  }
  const key = `addr:${[address.line, address.city, address.state, address.zip ?? ""]
    .join(",")
    .toLowerCase()}`;
  return cached(key, deps, async () => {
    const query = `${address.line}, ${address.city}, ${address.state} ${address.zip ?? ""}`.trim();
    const data = await fetchJson(
      "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress" +
        `?address=${encodeURIComponent(query)}&benchmark=Public_AR_Current&format=json`,
      deps,
    );
    // No ZIP-centroid fallback for a street address: that fabricates a point
    // at the ZIP centre and produced fake "0.0 miles away" distances when
    // the user shared that ZIP. Unknown is honest; the caller keeps the
    // local label from the city match without inventing mileage.
    return parseCensusAddress(data);
  });
}

export interface UserLocation {
  city: string;
  state: string;
  /** ZIP the user volunteered, if any. */
  zip?: string;
  /** Coarse point: ZIP centroid when given, otherwise the city centroid. */
  point: GeoPoint | null;
  /** "zip" allows exact distances from the saved location; "city" does not. */
  precision: "zip" | "city" | "unknown";
}

export async function resolveUserLocation(
  input: { city?: string; state?: string; zipCode?: string },
  deps: GeoDeps = {},
): Promise<UserLocation> {
  const city = (input.city ?? "").trim();
  const state = (input.state ?? "").trim();
  const zip = (input.zipCode ?? "").trim();

  if (zip && /^\d{5}/.test(zip)) {
    const point = await geocodeZip(zip, deps);
    return {
      city,
      state,
      zip,
      point,
      precision: point ? "zip" : "unknown",
    };
  }

  if (city && state) {
    const point = await geocodeCityState(city, state, deps);
    return { city, state, point, precision: point ? "city" : "unknown" };
  }

  return { city, state, point: null, precision: "unknown" };
}

/** A business this far from a city centroid is not "local" to that user. */
export const SAME_METRO_MILES = 40;

/** True only when a point falls within Toby's conservative local-area radius. */
export function isWithinSameMetro(miles: number): boolean {
  return Number.isFinite(miles) && miles >= 0 && miles <= SAME_METRO_MILES;
}

/** Exact mileage requires both a ZIP-based user point and a street-level deal address. */
export function canShowExactDistance(
  userLocation: UserLocation,
  address: ParsedAddress,
): boolean {
  return userLocation.precision === "zip" && userLocation.point !== null && !!address.line;
}

export function describeUserArea(location: UserLocation): string {
  const parts = [location.city, location.state].filter(Boolean);
  return parts.join(", ");
}

/** True when text/URL names the user's own city + state (official location pages). */
export function mentionsUserCity(text: string, city: string, state: string): boolean {
  const c = city.trim().toLowerCase();
  if (c.length < 3) return false;
  const abbr = normalizeState(state);
  const lower = text.toLowerCase();
  const citySlug = c.replace(/[^a-z0-9]+/g, "-");
  if (lower.includes(`/location/${citySlug}`) || lower.includes(`/${citySlug}/`)) return true;
  const stateName = Object.entries(STATE_NAMES).find(([, v]) => v === abbr)?.[0];
  return lower.includes(`${c}, ${abbr.toLowerCase()}`) ||
    (!!stateName && lower.includes(`${c}, ${stateName}`)) ||
    lower.includes(`${c} ${abbr.toLowerCase()} `);
}
