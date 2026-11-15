#!/bin/sh
# Generates /config.js from the runtime environment, then serves the static build.
#
# The Vite bundle reads window.__TOBY_CONFIG__ at startup, which lets a single
# image be configured per environment without rebuilding and keeps the values
# out of the Git repository.
set -eu

supabase_url="${SUPABASE_URL:-${VITE_SUPABASE_URL:-}}"
supabase_key="${SUPABASE_ANON_KEY:-${VITE_SUPABASE_ANON_KEY:-}}"
payment_link="${STRIPE_PAYMENT_LINK:-${VITE_STRIPE_PAYMENT_LINK:-}}"

json_escape() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

cat > /app/config.js <<EOF
window.__TOBY_CONFIG__ = {
  supabaseUrl: "$(json_escape "$supabase_url")",
  supabaseAnonKey: "$(json_escape "$supabase_key")",
  stripePaymentLink: "$(json_escape "$payment_link")"
};
EOF

# serve.py registers the manifest/service-worker MIME types that Alpine's
# stdlib mimetypes does not know about.
if [ -f /usr/local/bin/serve.py ]; then
  exec python3 /usr/local/bin/serve.py
fi
exec python3 -m http.server "${PORT:-3000}" --bind 0.0.0.0
