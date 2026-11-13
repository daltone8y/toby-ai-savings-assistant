/*
# Create api_secrets table for storing third-party API keys

1. New Tables
- `api_secrets`
  - `id` (uuid, primary key)
  - `service` (text, unique — identifies which service the key is for, e.g. "tavily")
  - `api_key` (text, not null — the secret key value)
  - `created_at` (timestamptz, default now())
  - `updated_at` (timestamptz, default now())

2. Security
- Enable RLS on `api_secrets`.
- NO policies are created — this means the anon key and authenticated users
  CANNOT read or write this table. Only the service role (used by edge functions)
  can access it, because the service role bypasses RLS entirely.
- This keeps API keys invisible to the browser/client and only accessible
  server-side from edge functions.

3. Purpose
- Stores third-party API keys (like the Tavily search API key) so that
  edge functions can retrieve them at runtime without needing environment
  variables set in the Supabase dashboard.
*/

CREATE TABLE IF NOT EXISTS api_secrets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service text UNIQUE NOT NULL,
  api_key text NOT NULL,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

ALTER TABLE api_secrets ENABLE ROW LEVEL SECURITY;
