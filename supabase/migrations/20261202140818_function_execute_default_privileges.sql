-- ============================================================================
-- Migration 20261202140818: functions are no longer API-executable by default
-- ============================================================================
--
-- SECURITY FIX (B32, root cause of B30). Every function a migration creates in
-- public has been executable by anon and authenticated from the moment it
-- exists, through two separate grants:
--
--   1. Supabase's default ACL for role postgres in schema public grants
--      EXECUTE on new functions to anon, authenticated and service_role
--      DIRECTLY (pg_default_acl: {anon=X, authenticated=X, service_role=X}).
--   2. Postgres itself grants EXECUTE on every new function to PUBLIC, which
--      anon and authenticated are members of. This is a global default, so a
--      schema-scoped `alter default privileges ... in schema public` cannot
--      remove it: per-schema defaults only add to the global ones.
--
-- `revoke ... from public` in a migration only undoes (2), so a SECURITY
-- DEFINER function stayed callable through /rest/v1/rpc by anyone holding the
-- public anon key. That is how get_user_id_by_phone and
-- confirm_official_invite ended up open (fixed in 20261202133514), and
-- create_workstation before them (20261201092633).
--
-- This migration does three things:
--
--   A. Future functions. Removes both defaults for role postgres (the role
--      `supabase db push` runs as, same as 0036 for tables). A new function
--      is then executable only by its owner and service_role. A migration
--      that adds an RPC for signed-in users must say so with
--      `grant execute on function public.f(...) to authenticated;`.
--
--   B. Existing functions. Revokes EXECUTE from public and anon on every
--      function in public that anon could call, and also from authenticated
--      on trigger functions (Postgres does not check EXECUTE when a trigger
--      fires, only at CREATE TRIGGER, and calling one directly always errors).
--      Where authenticated, service_role or cache_rpc_reader could call a
--      function before, an explicit grant is added so nothing they relied on
--      through PUBLIC is lost, and the loop fails the migration if one of
--      them still ends up without it. cache_rpc_reader matters here: it owns
--      the PERF-06 *_cached RPCs, which call scheduling_warning_counts as
--      that role. Dropping its PUBLIC route broke the admin dashboard in the
--      first local run of this migration.
--
--      Five RLS helpers keep EXECUTE for anon on purpose: get_user_role,
--      is_system_admin, is_on_workstation_shift, is_own_official_row and
--      shares_shift_with_caller. Policies run as the querying role, anon has
--      SELECT on the tables whose policies call them, and a missing EXECUTE
--      makes a logged-out read fail with 42501 instead of returning no rows.
--      All five only answer questions about auth.uid(), which is NULL for
--      anon, so they return false/NULL and expose nothing.
--
--   C. Self-test. Fails the migration if any function outside that list is
--      still anon-executable, or if a function created after (A) is
--      executable by anon or authenticated, or not by service_role.
--
-- Verified 2026-12-02 on a local `supabase db reset` (read-only pg_proc
-- query): 10 SECURITY DEFINER functions anon-executable (the five helpers
-- plus is_event_member, add_official_to_sole_event, enforce_event_cap,
-- validate_checklist_row_tenant, validate_official_unavailability_tenant),
-- and 11 invoker functions. All of them are covered by (B).
--
-- Forward-fix: replace
--   Rollback: a new migration that restores the previous defaults:
--             `alter default privileges for role postgres grant execute on
--             functions to public;` and `alter default privileges for role
--             postgres in schema public grant execute on functions to anon,
--             authenticated;`. For a single function that turns out to need
--             anon or authenticated, grant it to that function instead:
--             `grant execute on function public.f(...) to authenticated;`.
--   Data:     no data loss: privileges only, no row is read or written and
--             no function body changes
--   Blast:    an RPC called without a session (anon) gets "permission denied
--             for function". The app has none: every anon-side call
--             (check_rate_limit, release_rate_limit, confirm_*, claim_*) goes
--             through the service client, and those functions were already
--             closed to anon. Signed-in users keep EXECUTE on everything they
--             had except trigger functions, which cannot be called directly.
--             A future migration that adds an RPC for signed-in users and
--             forgets the grant gets the same error, loudly, on first use;
--             so does a new function that a *_cached RPC calls, until it is
--             granted to cache_rpc_reader.
--   Window:   compatible. Deployed code never calls an RPC as anon, and the
--             grants authenticated and service_role use are kept.
-- ============================================================================

-- A. Future functions ------------------------------------------------------

alter default privileges for role postgres
  revoke execute on functions from public;

alter default privileges for role postgres in schema public
  revoke execute on functions from anon, authenticated;

-- B. Existing functions ----------------------------------------------------

do $$
declare
  keep_anon constant text[] := array[
    'get_user_role',
    'is_system_admin',
    'is_on_workstation_shift',
    'is_own_official_row',
    'shares_shift_with_caller'
  ];
  -- Roles that may have reached a function only through PUBLIC and must keep
  -- it. cache_rpc_reader owns the PERF-06 *_cached RPCs (0050 onward), which
  -- run as that role and call invoker functions such as
  -- scheduling_warning_counts.
  keep_roles constant text[] := array['service_role', 'cache_rpc_reader'];
  f record;
  r text;
begin
  for f in
    select
      p.oid,
      p.oid::regprocedure as sig,
      p.prorettype = 'trigger'::regtype as is_trigger,
      has_function_privilege('authenticated', p.oid, 'execute') as authenticated_had,
      array(
        select k from unnest(keep_roles) k
        where exists (select 1 from pg_roles where rolname = k)
          and has_function_privilege(k, p.oid, 'execute')
      ) as keep_had
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.prokind = 'f'
      and p.proname <> all (keep_anon)
      -- Functions an extension installed belong to the extension.
      and not exists (
        select 1 from pg_depend d
        where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'
      )
      and (
        has_function_privilege('anon', p.oid, 'execute')
        or (
          p.prorettype = 'trigger'::regtype
          and has_function_privilege('authenticated', p.oid, 'execute')
        )
      )
  loop
    execute format('revoke execute on function %s from public, anon', f.sig);

    if f.is_trigger then
      execute format('revoke execute on function %s from authenticated', f.sig);
    elsif f.authenticated_had then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;

    foreach r in array f.keep_had loop
      execute format('grant execute on function %s to %I', f.sig, r);
      if not has_function_privilege(r, f.oid, 'execute') then
        raise exception 'B32: % lost EXECUTE on %', r, f.sig;
      end if;
    end loop;

    if not f.is_trigger and f.authenticated_had
       and not has_function_privilege('authenticated', f.oid, 'execute') then
      raise exception 'B32: authenticated lost EXECUTE on %', f.sig;
    end if;
  end loop;
end
$$;

-- C. Self-test -------------------------------------------------------------

do $$
declare
  still_open text;
  probe_acl aclitem[];
begin
  select string_agg(p.oid::regprocedure::text, ', ')
  into still_open
  from pg_proc p
  where p.pronamespace = 'public'::regnamespace
    and p.prokind = 'f'
    and p.proname <> all (array[
      'get_user_role',
      'is_system_admin',
      'is_on_workstation_shift',
      'is_own_official_row',
      'shares_shift_with_caller'
    ])
    and not exists (
      select 1 from pg_depend d
      where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'
    )
    and has_function_privilege('anon', p.oid, 'execute');

  if still_open is not null then
    raise exception 'B32: still executable by anon: %', still_open;
  end if;

  create function public.b32_default_privileges_probe() returns int
    language sql as 'select 1';

  if has_function_privilege('anon', 'public.b32_default_privileges_probe()', 'execute')
     or has_function_privilege('authenticated', 'public.b32_default_privileges_probe()', 'execute')
     or not has_function_privilege('service_role', 'public.b32_default_privileges_probe()', 'execute')
  then
    select proacl into probe_acl from pg_proc
    where oid = 'public.b32_default_privileges_probe()'::regprocedure;
    raise exception 'B32: a new function got the wrong ACL: %', probe_acl;
  end if;

  drop function public.b32_default_privileges_probe();
end
$$;

-- Verify (expect only the five helpers above, and their policies still work):
--   select p.oid::regprocedure, p.prosecdef
--   from pg_proc p
--   where p.pronamespace = 'public'::regnamespace
--     and has_function_privilege('anon', p.oid, 'execute');
