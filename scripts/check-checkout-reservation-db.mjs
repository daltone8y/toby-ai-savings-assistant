/**
 * Isolated-PostgreSQL test for the checkout-reservation migration
 * (20261224010000_checkout_reservations.sql): claim, cross-interval block,
 * expired-lease takeover, invalid interval, RLS + service-role-only grants.
 *
 * Runs inside one transaction that is rolled back, so it leaves no rows,
 * tables, or roles behind. Point it at a throwaway database only:
 *
 *   TOBY_TEST_DATABASE_URL=postgres://... npm run check:checkout-reservation-db
 *   # or standard PG* env vars (PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE)
 *
 * In GitHub Actions the workflow already provides a postgres:17 service
 * (toby_test on localhost:5432); the workflow file cannot be edited from
 * the current GitHub App permissions, so this script is chained from
 * `check:stripe`, which CI already runs. In CI it defaults to that service
 * and reads the CI-only throwaway password from the workflow file (the
 * same value already committed there; never a real credential). Outside
 * CI with no database configured it skips loudly instead of failing, so
 * local `check:checkout-reservation` stays usable without Postgres.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  new URL('../supabase/migrations/20261224010000_checkout_reservations.sql', import.meta.url),
  'utf8',
);

function ciServicePassword() {
  try {
    const workflow = readFileSync(
      new URL('../.github/workflows/toby-ci.yml', import.meta.url),
      'utf8',
    );
    return workflow.match(/POSTGRES_PASSWORD:\s*(\S+)/)?.[1] ?? null;
  } catch {
    return null;
  }
}

const env = { ...process.env };
let configured = Boolean(env.TOBY_TEST_DATABASE_URL || env.PGHOST || env.PGDATABASE);
if (!configured && env.CI === 'true') {
  env.PGHOST = '127.0.0.1';
  env.PGPORT = '5432';
  env.PGUSER = 'postgres';
  env.PGDATABASE = 'toby_test';
  env.PGPASSWORD = env.PGPASSWORD || ciServicePassword() || '';
  configured = true;
}
if (!configured) {
  console.log(
    'SKIP checkout-reservation DB checks: no TOBY_TEST_DATABASE_URL/PG* configured ' +
    '(CI runs them against its isolated postgres service).',
  );
  process.exit(0);
}

const sql = `
begin;
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key, email text);
insert into auth.users (id) values ('00000000-0000-4000-8000-0000000000cc')
  on conflict (id) do nothing;

${migration}

do $$
declare
  v_user uuid := '00000000-0000-4000-8000-0000000000cc';
  first_claim record;
  blocked_claim record;
  takeover record;
begin
  select * into first_claim from public.claim_checkout_reservation(v_user, 'month', 2100);
  if not first_claim.claimed then raise exception 'first monthly claim must win'; end if;

  select * into blocked_claim from public.claim_checkout_reservation(v_user, 'year', 2100);
  if blocked_claim.claimed then raise exception 'concurrent annual claim must be blocked'; end if;
  if blocked_claim.reservation_id <> first_claim.reservation_id then
    raise exception 'blocked claim must report the winning reservation';
  end if;

  update public.checkout_reservations
     set expires_at = now() - interval '1 minute'
   where user_id = v_user;
  select * into takeover from public.claim_checkout_reservation(v_user, 'year', 2100);
  if not takeover.claimed then raise exception 'expired lease must be takeable'; end if;
  if takeover.reservation_id = first_claim.reservation_id then
    raise exception 'takeover must mint a new reservation id';
  end if;
  if takeover.billing_interval <> 'year' then
    raise exception 'takeover must record the new interval';
  end if;

  begin
    perform public.claim_checkout_reservation(v_user, 'week', 2100);
    raise exception 'invalid interval must be rejected';
  exception when raise_exception then
    if sqlerrm <> 'invalid billing interval' then raise; end if;
  end;

  if not (select relrowsecurity from pg_class
           where oid = 'public.checkout_reservations'::regclass) then
    raise exception 'checkout_reservations must have RLS enabled';
  end if;
  if has_table_privilege('anon', 'public.checkout_reservations', 'select')
     or has_table_privilege('authenticated', 'public.checkout_reservations', 'select')
     or has_table_privilege('authenticated', 'public.checkout_reservations', 'insert') then
    raise exception 'browser roles must have no access to checkout_reservations';
  end if;
  if not has_table_privilege('service_role', 'public.checkout_reservations', 'select') then
    raise exception 'service_role must be able to read checkout_reservations';
  end if;
  if has_function_privilege('anon',
       'public.claim_checkout_reservation(uuid,text,integer)', 'execute')
     or has_function_privilege('authenticated',
       'public.claim_checkout_reservation(uuid,text,integer)', 'execute') then
    raise exception 'browser roles must not execute claim_checkout_reservation';
  end if;
  if not has_function_privilege('service_role',
       'public.claim_checkout_reservation(uuid,text,integer)', 'execute') then
    raise exception 'service_role must execute claim_checkout_reservation';
  end if;
end $$;
rollback;
`;

const args = ['-v', 'ON_ERROR_STOP=1', '-q'];
if (env.TOBY_TEST_DATABASE_URL) args.push(env.TOBY_TEST_DATABASE_URL);
const result = spawnSync('psql', args, { input: sql, env, encoding: 'utf8' });
if (result.error?.code === 'ENOENT') {
  console.error('FAIL checkout-reservation DB checks: psql not found on PATH');
  process.exit(1);
}
if (result.status !== 0) {
  console.error('FAIL checkout-reservation DB checks');
  console.error(result.stdout);
  console.error(result.stderr);
  process.exit(1);
}
console.log('checkout-reservation migration DB checks passed (rolled back)');
