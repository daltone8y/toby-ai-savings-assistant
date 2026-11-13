-- The browser does not use this RPC; quota reads are handled by the authenticated search Edge Function.
-- Keep the SECURITY DEFINER helper unavailable to client roles.
revoke all on function public.get_my_quota() from public, anon, authenticated;
