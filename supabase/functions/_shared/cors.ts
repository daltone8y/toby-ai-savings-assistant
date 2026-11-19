/**
 * CORS handling for the public edge functions.
 *
 * Only origins listed in ALLOWED_ORIGINS (comma separated) are answered with an
 * Access-Control-Allow-Origin header; anything else gets no CORS header, which
 * makes the browser block the response. Requests without an Origin header
 * (server-to-server, curl) are not subject to CORS at all.
 */

const PRODUCTION_ORIGINS = [
  "https://toby-ai-savings-assistant.pages.dev",
  "https://tobydiggsdeals.com",
  "https://www.tobydiggsdeals.com",
  "https://feature-personalized-member.toby-ai-savings-assistant.pages.dev",
  "https://feature-toby-family-beta-trial.toby-ai-savings-assistant.pages.dev",
  "https://tobydigsdeals.com",
];

const DEV_ORIGINS = [
  "http://localhost:5173",
  "http://localhost:4173",
  "http://localhost:3000",
  "http://127.0.0.1:5173",
  "http://127.0.0.1:4173",
  "http://127.0.0.1:3000",
];

export function allowedOrigins(): string[] {
  const configured = (Deno.env.get("ALLOWED_ORIGINS") || "")
    .split(",")
    .map((value) => value.trim().replace(/\/+$/, ""))
    .filter(Boolean);

  return [...new Set([...PRODUCTION_ORIGINS, ...configured, ...DEV_ORIGINS])];
}

/**
 * Origins on the AppJet hosting platform. The deployed frontend origin is
 * assigned per app (`https://<id>.dev.onappjet.com`) and is not known at build
 * time, so it is matched by shape rather than listed explicitly.
 */
const PLATFORM_ORIGIN = /^https:\/\/[a-z0-9-]+\.dev\.onappjet\.com$/;

function isAllowedOrigin(origin: string): boolean {
  return allowedOrigins().includes(origin) || PLATFORM_ORIGIN.test(origin);
}

export function resolveCors(req: Request): Record<string, string> {
  const origin = (req.headers.get("Origin") || "").replace(/\/+$/, "");
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, X-Client-Info, Apikey, X-Unlock-Token",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };

  if (origin && isAllowedOrigin(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }

  return headers;
}

export function jsonResponse(
  body: unknown,
  status: number,
  cors: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}
