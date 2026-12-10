-- ============================================================================
-- Migration 20261209145011: audit action tenant_sms_period_changed (N88)
-- ============================================================================
--
-- N88 lets the system admin set tenants.sms_period_start (migration
-- 20261209142928) in SYS-02 — the date a tenant's SMS subscription year starts
-- from. Moving it moves which SMS count against the allowance, so the change
-- is audited like a tier change (tenant_tier_changed) or a sender-name change
-- (tenant_sms_sender_changed).
--
-- Only widens audit_events_action_check with the new value. The list below is
-- the one from 20261126144947_participant_leave_event.sql plus that value.
--
-- Forward-fix: replace (widens one CHECK; no rows are written)
--   Rollback: the CHECK can only be narrowed back while no row uses the new
--             value:
--               select count(*) from public.audit_events
--               where action = 'tenant_sms_period_changed';
--             If zero, re-run the action CHECK block from
--             20261126144947_participant_leave_event.sql. If non-zero, leave
--             the wider CHECK in place rather than deleting audit rows.
--   Data:     prod snapshot 20261209145011_pre-migration_2026-12-09T14-55-59Z.tar.gz
--             (Azure Blob sportsevtmgrprodsnaps, container db-snapshots),
--             taken by hand before the push; restore with
--             scripts/ops/restore-prod-db.sh with that filename. No data
--             loss expected — widening a CHECK rewrites no rows.
--   Blast:    none. Before the new image, nothing writes the new value; if
--             the image lands first, the date is still saved and only its
--             audit row is rejected (logAuditEvent logs and swallows).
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
      'tenant_sms_period_changed'::text
    ])
  );

-- Verify with:
--   select pg_get_constraintdef(oid) from pg_constraint
--   where conname = 'audit_events_action_check';
-- ============================================================================
