-- ============================================================================
-- Migration 20261209091704: in-app feedback is Premium and up (N87)
-- ============================================================================
--
-- N87 makes N71's feedback a tier feature: Premium and Professional send
-- feedback in the app as before; a Standard tenant's users get a mailto to
-- support instead, and "cannot send in-app feedback, not even through the
-- API" (the card's done-when).
--
-- POST /api/feedback checks the tier itself, but the insert runs through the
-- caller's own RLS client, so any signed-in user could insert a row straight
-- through PostgREST, past the route. The insert policy's helper is therefore
-- where the refusal has to live. can_insert_feedback gains one condition:
-- the tenant's tier is ('premium', 'professional'), mirroring
-- TIER_FEATURES.feedback in src/lib/tiers/features.ts; a unit test in
-- features.test.ts reads this file and fails if the two disagree. A missing
-- tenant row or an unknown tier refuses (fails closed, as hasFeature does).
--
-- Applies to everyone inserting, system admins included: a system admin sends
-- from inside a tenant's admin view, and on a Standard tenant that view has
-- no feedback page.
--
-- NOT TOUCHED: reading. Rows a Standard tenant sent before this stay stored
-- and visible to system admins (Peter 2026-12-09), and the select policy
-- still lets the sender read their own; the app simply has no page that
-- shows them on Standard. After an upgrade the same rows show again. The
-- N80 retention sweep is unchanged.
--
-- Everything else in the body is identical to migration 20261127094110: same
-- signature (uuid, uuid, uuid, text, text), same boolean return, same
-- SECURITY DEFINER and search_path. CREATE OR REPLACE keeps the existing
-- grants; the revoke below is repeated as the definer guard requires.
--
-- Forward-fix: replace
--   Rollback: restore public.can_insert_feedback verbatim from migration
--             20261127094110_feedback.sql (CREATE OR REPLACE, same signature,
--             so grants and the feedback_insert_own policy survive). App code
--             keeps working against the old body: the route checks the tier
--             itself first.
--   Data:     no data loss. Touches no rows when it runs; the function only
--             answers for future inserts, now refusing in more cases, never
--             allowing in more.
--             prod snapshot 20261209091704_pre-migration_2026-12-09T09-20-58Z.tar.gz
--   Blast:    if the new body is wrong, Premium / Professional users cannot
--             send feedback (the form shows its generic error, 403); nothing
--             stored changes and the system admin triage page is unaffected.
--   Window:   compatible. Old code inserts the same columns through the same
--             policy. A Standard user on old code now gets 403 from the
--             insert, which the old form shows as its generic error — the
--             intended outcome, worded vaguely for one deploy window.
-- ============================================================================

create or replace function public.can_insert_feedback(
  p_id uuid,
  p_tenant_id uuid,
  p_event_id uuid,
  p_user_role text,
  p_image_path text
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    auth.uid() is not null
    -- N87: Premium and up. Same tiers as TIER_FEATURES.feedback.
    and exists (
      select 1 from public.tenants t
      where t.id = p_tenant_id
        and t.tier in ('premium', 'professional')
    )
    -- The role must be one the caller holds in this tenant, or system_admin
    -- for a system admin (whose user_roles row has tenant_id null).
    and (
      (p_user_role = 'system_admin' and coalesce(public.is_system_admin(), false))
      or exists (
        select 1
        from public.user_roles ur
        where ur.user_id = auth.uid()
          and ur.tenant_id = p_tenant_id
          and ur.role = p_user_role
      )
    )
    and (
      p_event_id is null
      or exists (
        select 1 from public.events e
        where e.id = p_event_id and e.tenant_id = p_tenant_id
      )
    )
    -- The image must sit in the caller's own folder for this very row, so a
    -- row cannot point at someone else's upload.
    and (
      p_image_path is null
      or (
        (storage.foldername(p_image_path))[1] = p_tenant_id::text
        and (storage.foldername(p_image_path))[2] = auth.uid()::text
        and (storage.foldername(p_image_path))[3] = p_id::text
        and array_length(storage.foldername(p_image_path), 1) = 3
      )
    );
$$;

revoke execute on function public.can_insert_feedback(uuid, uuid, uuid, text, text) from public, anon;
grant execute on function public.can_insert_feedback(uuid, uuid, uuid, text, text) to authenticated;
