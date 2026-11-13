-- Edge Functions use the service role; keep these privileged RPCs unavailable to clients.
revoke all on function public.consume_rate_limit(text, integer, integer) from public, anon, authenticated;
revoke all on function public.consume_license_key(text) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, integer, integer) to service_role;
grant execute on function public.consume_license_key(text) to service_role;
