-- The trial initializer is intended to run only as an auth.users trigger.
revoke all on function public.initialize_toby_trial() from public, anon, authenticated;
