-- ============================================================================
-- Migration 20261216123315: audit action tenant_restored (N68a)
-- ============================================================================
--
-- N68 lets a system admin restore one tenant from a backup. The restore writes
-- its own audit_events row (N68 decision 3, 2026-11-24): which tenant was
-- restored, and when, is in the log; who did it is found through the GitHub
-- run id the row stores in detail. actor_role already allows system_admin;
-- only the action list lacks the value.
--
-- Only widens audit_events_action_check with the new value. The list below is
-- the one from 20261209145011_audit_tenant_sms_period_changed.sql plus that
-- value.
--
-- Forward-fix: replace (widens one CHECK; no rows are written)
--   Rollback: the CHECK can only be narrowed back while no row uses the new
--             value:
--               select count(*) from public.audit_events
--               where action = 'tenant_restored';
--             If zero, re-run the action CHECK block from
--             20261209145011_audit_tenant_sms_period_changed.sql. If non-zero,
--             leave the wider CHECK in place rather than deleting audit rows.
--   Data:     prod snapshot 20261216123315_pre-migration_2026-12-22T07-31-47Z.tar.gz
--             (Azure Blob sportsevtmgrprodsnaps, container db-snapshots),
--             taken by hand before the push; restore with
--             scripts/ops/restore-prod-db.sh with that filename. No data
--             loss expected — widening a CHECK rewrites no rows.
--   Blast:    none. Nothing writes the new value until the restore write
--             (N68c/N68d) exists.
--   Window:   compatible — every value the deployed code writes is still in
--             the list.
-- ============================================================================

alter table public.audit_events
  drop constraint if exists audit_events_action_check;

alter table public.audit_events
  add constraint audit_events_action_check check (
    action = any (array[
      'role_revoked'::text,
      'tenant_created'::text,
      'tenant_activated'::text,
      'tenant_deactivated'::text,
      'tenant_tier_changed'::text,
      'official_invited'::text,
      'announcement_published'::text,
      -- N20
      'tenant_admin_granted'::text,
      'tenant_admin_revoked'::text,
      -- N28
      'system_admin_granted'::text,
      'system_admin_revoked'::text,
      -- N13
      'tenant_sms_sender_changed'::text,
      -- N74
      'participant_left_event'::text,
      -- N88
      'tenant_sms_period_changed'::text,
      -- N68
      'tenant_restored'::text
    ])
  );

-- Verify with:
--   select pg_get_constraintdef(oid) from pg_constraint
--   where conname = 'audit_events_action_check';
-- ============================================================================
