-- ============================================================================
-- Migration 20261207145717: allow 'admin_granted' as an sms_usage kind (N84)
-- ============================================================================
--
-- The SMS a person gets when they are made tenant admin is a sixth sender.
-- sms_usage.kind is a CHECK rather than an enum so this is a one-line change
-- (see 20261019093632_sms_usage_accounting.sql), but the constraint still has
-- to be dropped and recreated to widen it — the same move as
-- 20261022140743_sms_usage_availability_confirm_kind.sql.
--
-- Not gated by the N24 cost cap, deliberately (Frida 2026-12-07, same as
-- N16): a role grant that goes unannounced because the month's budget is
-- spent is worse than one more segment. It is still measured here like every
-- other send.
--
-- Forward-fix: replace
--   Rollback: restore the constraint definition from migration
--             20261022140743_sms_usage_availability_confirm_kind.sql — i.e.
--             drop this constraint and recreate it without 'admin_granted'.
--             That fails while any such row exists; delete those rows first
--             (they are accounting history, not application state).
--   Data:     no data loss — widening a CHECK rewrites no rows.
--   Blast:    nothing, until code writes the new kind. Deployed before the
--             image that uses it, a stale image simply never writes it.
--   Window:   compatible. The currently deployed code writes only the five
--             existing kinds, and a widened CHECK accepts every one of them.
--             The reverse order (image before migration) is also harmless:
--             the SMS still goes out, and recordSmsUsage logs and swallows
--             the rejected insert.
-- ============================================================================

alter table public.sms_usage
  drop constraint if exists sms_usage_kind_check;

alter table public.sms_usage
  add constraint sms_usage_kind_check
  check (kind in (
    'invite',
    'invite_resend',
    'announcement',
    'gdpr_warning',
    'availability_confirm',
    'admin_granted'
  ));
