-- ============================================================================
-- Migration 20261203095727: fixed search_path on the last five functions
-- ============================================================================
--
-- SECURITY FIX (B34, security review 2026-12-02 finding M2, Supabase advisor
-- lint function_search_path_mutable). These five functions in public are the
-- only ones on local, dev and prod (checked 2026-12-03) without a fixed
-- search_path:
--
--   get_user_role(uuid)                         SECURITY DEFINER, in almost every RLS policy
--   is_system_admin()                           SECURITY DEFINER, in almost every RLS policy
--   enforce_published_event_has_race_stage()    trigger, invoker
--   sync_event_stages(uuid, uuid, jsonb)        invoker
--   import_participants(uuid, uuid, jsonb)      invoker
--
-- A function without a fixed search_path resolves unqualified names through
-- the CALLER's search_path. For the two SECURITY DEFINER helpers that means a
-- caller able to put an object earlier on the path could make them run it
-- with the owner's rights. Nobody can do that today (anon and authenticated
-- cannot create in public, and the two helpers already schema-qualify
-- public.user_roles and auth.uid()), so this closes a door that is shut
-- rather than one that is open. The three invoker functions run with the
-- caller's rights anyway; they are included so the advisor is clean and the
-- whole schema follows one rule.
--
-- `= public`, the convention in 77 earlier migrations, not `= ''`: the three
-- larger bodies use unqualified table names, and `public` resolves them
-- exactly as before. gen_random_uuid() lives in pg_catalog, which is always
-- searched.
--
-- ALTER FUNCTION ... SET changes only the function's config. Body, volatility,
-- SECURITY DEFINER and the ACL (B32's anon grants on the two helpers) are
-- untouched. The two helpers are SECURITY DEFINER, which Postgres never
-- inlines, so the SET clause does not change how RLS policies are planned.
--
-- Forward-fix: replace
--   Rollback: `alter function public.<f>(<args>) reset search_path;` for each
--             of the five, which restores the definitions as left by their
--             latest create migrations: 0002_rls_policies.sql
--             (get_user_role, is_system_admin),
--             20260910115206_sync_event_stages_distinct_sqlstate.sql
--             (enforce_published_event_has_race_stage),
--             20261013093537_event_stages_results_url.sql (sync_event_stages),
--             20261028103213_event_cap_archive_lock_rr_identity_per_event.sql
--             (import_participants). Only worth doing if a body turns out to
--             need a schema outside public.
--   Data:     snapshot 20261203095727_pre-migration_2026-12-03T10-01-40Z.tar.gz
--             (prod, taken before push). No data loss expected: no rows are
--             touched.
--   Blast:    if a body referenced an object outside public and pg_catalog
--             unqualified, that function would fail with "does not exist":
--             RLS reads everywhere (the two helpers), event publish
--             (the trigger), stage save, participant import. Checked: all
--             references are public tables, auth.uid() or pg_catalog.
--   Window:   compatible. No signature or behaviour change, so the running
--             image is unaffected.
-- ============================================================================

alter function public.get_user_role(uuid) set search_path = public;
alter function public.is_system_admin() set search_path = public;
alter function public.enforce_published_event_has_race_stage() set search_path = public;
alter function public.sync_event_stages(uuid, uuid, jsonb) set search_path = public;
alter function public.import_participants(uuid, uuid, jsonb) set search_path = public;

-- Fail the push if any function in public (not owned by an extension) still
-- has no fixed search_path, so a sixth one cannot be missed silently.
do $$
declare
  mutable text;
begin
  select string_agg(p.oid::regprocedure::text, ', ' order by 1)
  into mutable
  from pg_proc p
  where p.pronamespace = 'public'::regnamespace
    and p.prokind = 'f'
    and not exists (
      select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%'
    )
    and not exists (
      select 1 from pg_depend d
      where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'
    );

  if mutable is not null then
    raise exception 'B34: functions without a fixed search_path: %', mutable;
  end if;
end
$$;
