-- App.tsx uses this SECURITY DEFINER RPC only to read the signed-in user's own plan after checkout.
-- The function derives the user exclusively from auth.uid(), never from a caller-supplied ID.
grant execute on function public.get_my_quota() to authenticated;
