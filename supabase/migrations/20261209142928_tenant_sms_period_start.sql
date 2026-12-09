-- ============================================================================
-- Migration 20261209142928: tenants.sms_period_start (N88)
-- ============================================================================
--
-- N88 (Peter 2026-12-09) replaces N24's SEK-per-calendar-month SMS cap with a
-- NUMBER of SMS per tier per SUBSCRIPTION YEAR. A subscription year needs a
-- start, and there is no subscription yet — payment arrives with release 3.0.
-- Until then the start is this date, one per tenant.
--
-- The period is the year beginning on the most recent anniversary of this
-- date (src/lib/sms/period.ts). Usage is counted from sms_usage rows since
-- that anniversary, so nothing is ever reset by a job: a new period simply
-- starts counting from zero. Unused SMS are not carried over (P8).
--
-- WHY A DATE AND NOT A LIMIT
-- N24's rule stays: the NUMBER follows the tier and is never set per tenant
-- (it lives in src/lib/tiers/features.ts). Only when the year starts is per
-- tenant, because tenants sign up on different days. It is meant to be set
-- by the system admin (e.g. to line it up with an agreement); until SYS-02
-- has a field for it, that is a one-row UPDATE.
--
-- EXISTING TENANTS START AT ZERO
-- `add column ... default current_date` fills every existing row with the
-- date this migration runs, so the first period of every existing tenant
-- begins today and the SMS already sent this year do not count against the
-- new allowance (the card's open question 6, proposed as "does not count").
-- New tenants get the date they are created, via the same default — the
-- create_tenant RPCs omit the column and need no change.
--
-- sms_cap_warnings.month (N32) is reused for the period start rather than
-- renamed: a rename breaks the image still serving traffic during the deploy
-- window. The comment below says what the column now holds.
--
-- Forward-fix: additive
--   Rollback: alter table public.tenants drop column if exists sms_period_start;
--   Data:     no data loss. The column only holds when each tenant's period
--             starts; dropping it loses dates a system admin may have edited,
--             which are visible in SYS-02 and can be re-entered.
--   Blast:    none to sending. The cap code fails open when it cannot read
--             usage, and the old image never selects this column.
--   Window:   compatible — a new mandatory column WITH a default. The old
--             image's inserts into tenants omit it and get the default.
-- ============================================================================

alter table public.tenants
  add column if not exists sms_period_start date not null default current_date;

comment on column public.tenants.sms_period_start is
  'Start of the tenant''s SMS subscription year (N88). The SMS allowance '
  '(per tier, in src/lib/tiers/features.ts) is counted from the most recent '
  'anniversary of this date. Set by the system admin; defaults to the day '
  'the tenant was created.';

comment on column public.sms_cap_warnings.month is
  'Since N88: the first day of the tenant''s SMS period (the most recent '
  'anniversary of tenants.sms_period_start), not a calendar month. Kept under '
  'its old name so the column was not renamed under a running image.';
