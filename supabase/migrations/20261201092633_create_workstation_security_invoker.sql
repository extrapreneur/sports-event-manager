-- ============================================================================
-- Migration 20261201092633: create_workstation back to SECURITY INVOKER, no anon
-- ============================================================================
--
-- SECURITY REGRESSION FIX. create_workstation was SECURITY INVOKER from its
-- first version (0031: "Runs as SECURITY INVOKER (default) so the caller's RLS
-- context applies") through 20260930085253. Its write protection IS RLS:
-- tenant_admin_manage_workstations / _workstation_op_windows /
-- _workstation_todos decide who may insert. The function itself has no role
-- check.
--
-- 20260930141000_workstation_rpcs_color.sql (WS-02 colour, PR #213) dropped
-- and re-created the function to add p_color, and the new definition says
-- `security definer`. Nothing in that commit is about privileges; it reads as
-- unintended. Two things followed from it:
--
--   1. SECURITY DEFINER runs as the owner, so RLS no longer applies. Any caller
--      who can execute the function can insert work areas into any event whose
--      tenant_id/event_id pair they know (the SEC-01 tenant-consistency checks
--      still hold, so the pair must be real). An official in the same tenant
--      sees the eventId in every URL.
--   2. DROP + CREATE resets the ACL to PostgreSQL's default (EXECUTE to
--      PUBLIC) plus Supabase's default grants to anon/authenticated. The
--      comment at the end of 20260930141000 says the old grants "remain
--      valid"; that is wrong after a drop.
--
-- Verified on prod 2026-12-01 (read-only pg_proc query): prosecdef = true,
-- proacl = {=X/postgres,...,anon=X/postgres,authenticated=X/postgres,...},
-- has_function_privilege('anon', ..., 'execute') = true. So anyone with the
-- public anon key could call it via PostgREST /rpc/create_workstation.
-- Integrity exposure, not a read leak: the function returns only the new id.
--
-- THIS MIGRATION restores INVOKER and removes EXECUTE from PUBLIC and anon.
-- REVOKE FROM PUBLIC alone is not enough here, because Supabase grants anon
-- directly. The body is untouched (ALTER FUNCTION, not create or replace), so
-- the return shape and the WSTN1 errors are unchanged. The only caller,
-- createWorkstation in admin/events/[eventId]/workstations/actions.ts, uses
-- the user's own session client (createSupabaseServerClient), which is exactly
-- the INVOKER path every version before 20260930141000 ran on.
--
-- update_workstation was re-created by the same migration but kept `security
-- invoker`, so RLS still guards it. Its anon EXECUTE grant is harmless and is
-- left for the general fix (F-SEC-14: no default privilege strips EXECUTE from
-- anon on new functions).
--
-- Forward-fix: replace
--   Rollback: restore the definition from migration
--             20260930141000_workstation_rpcs_color.sql (`alter function
--             public.create_workstation(uuid, uuid, uuid, text, text, integer,
--             boolean, jsonb, jsonb, text) security definer;` plus `grant
--             execute ... to anon`). Rolling back re-opens the hole, so only do
--             it if INVOKER breaks work-area creation for tenant admins.
--   Data:     prod snapshot 20261201092633_pre-migration_2026-12-01T09-31-32Z.tar.gz
--             (Azure Blob sportsevtmgrprodsnaps, container db-snapshots),
--             taken by hand before the push; restore with
--             scripts/ops/restore-prod-db.sh <that file>. The migration itself
--             changes only the function's security mode and ACL; no rows are
--             read or rewritten.
--   Blast:    if a tenant admin's RLS context somehow could not insert, "Add
--             work area" would fail with an RLS error. That is the behaviour
--             every version before 2026-09-30 had, and the integration tests
--             cover the tenant admin path.
--   Window:   compatible. The deployed code calls the RPC as an authenticated
--             tenant admin, which INVOKER + RLS allows.
-- ============================================================================

alter function public.create_workstation(
  uuid, uuid, uuid, text, text, integer, boolean, jsonb, jsonb, text
) security invoker;

revoke execute on function public.create_workstation(
  uuid, uuid, uuid, text, text, integer, boolean, jsonb, jsonb, text
) from public, anon;

grant execute on function public.create_workstation(
  uuid, uuid, uuid, text, text, integer, boolean, jsonb, jsonb, text
) to authenticated, service_role;
