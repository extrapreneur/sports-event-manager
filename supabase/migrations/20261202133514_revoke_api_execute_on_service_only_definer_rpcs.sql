-- ============================================================================
-- Migration 20261202133514: no API execute on two service-only DEFINER RPCs
-- ============================================================================
--
-- SECURITY FIX. Two SECURITY DEFINER functions that the app only ever calls
-- through the service client are executable by anon and authenticated, so
-- anyone holding the public anon key can call them through PostgREST
-- (/rest/v1/rpc/...) without signing in:
--
--   1. get_user_id_by_phone(text) returns auth.users.id for a phone number.
--      Anyone can test whether a number has an account and learn its user
--      id: enumeration of personal data. Callers: POST /api/officials and
--      src/lib/auth/tenant-admins.ts, both via the service client.
--
--   2. confirm_official_invite(uuid, uuid, text, text, boolean) checks only
--      the invite token and its expiry, then sets officials.user_id =
--      p_user_id and grants 'official' to that id. p_user_id is whatever the
--      caller sends. Anyone with an invite link (a forwarded SMS) can bind the
--      invite to any account without signing in. Caller: POST
--      /api/officials/confirm, via the service client, after verifying the
--      session and passing the session's own user id.
--
-- Why the earlier migrations did not close this: 0017, 0022 and 0028 did
-- `revoke all ... from public` + `grant execute ... to service_role`. Supabase
-- also grants EXECUTE on new functions in public to anon and authenticated
-- directly, through default privileges, and revoking from PUBLIC does not
-- touch direct grants. confirm_official_invite_by_phone was fixed the right way
-- in 20260910145957; this token variant was missed. Same class as
-- 20261201092633 (create_workstation).
--
-- Verified 2026-12-02 (read-only pg_proc query) on both dev and prod: both
-- functions have prosecdef = true and proacl =
-- {postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,
--  service_role=X/postgres}.
--
-- No function body changes. No RLS policy calls either function, so
-- revoking from authenticated cannot break a policy.
--
-- Forward-fix: replace
--   Rollback: a new migration that re-grants the previous ACL:
--             `grant execute on function public.get_user_id_by_phone(text)
--             to anon, authenticated;` and the same for
--             `public.confirm_official_invite(uuid, uuid, text, text,
--             boolean)`. Only do that if a caller outside the service client
--             turns out to exist; the right fix then is to move that caller.
--   Data:     no data loss — privileges only, no row is read or written and
--             no function body changes
--   Blast:    a caller that used the anon or authenticated role for either
--             RPC gets "permission denied for function". The app has none
--             (grep: both are called only through createSupabaseServiceClient).
--   Window:   compatible. Deployed code calls both through service_role,
--             which keeps EXECUTE.
-- ============================================================================

revoke execute on function public.get_user_id_by_phone(text) from public, anon, authenticated;
grant execute on function public.get_user_id_by_phone(text) to service_role;

revoke execute on function public.confirm_official_invite(uuid, uuid, text, text, boolean)
  from public, anon, authenticated;
grant execute on function public.confirm_official_invite(uuid, uuid, text, text, boolean)
  to service_role;

-- Verify (expect false, false, true for both):
--   select p.oid::regprocedure,
--          has_function_privilege('anon', p.oid, 'execute'),
--          has_function_privilege('authenticated', p.oid, 'execute'),
--          has_function_privilege('service_role', p.oid, 'execute')
--   from pg_proc p
--   where p.oid in ('public.get_user_id_by_phone(text)'::regprocedure,
--                   'public.confirm_official_invite(uuid, uuid, text, text, boolean)'::regprocedure);
