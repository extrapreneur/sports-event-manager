-- ============================================================================
-- Migration 20261211133703: grant_tenant_admin no longer counts system admins
-- ============================================================================
--
-- B47. Support reaches a tenant's admin pages by granting itself tenant_admin
-- there in SYS-02 (ADR 0004). Until now that self-granted row counted toward
-- the N20 per-tier admin cap like any other, so on a Standard tenant (cap 1)
-- that already had its admin, support could not get in at all. ADR 0004
-- recorded this as a known limit to revisit before Standard was sold; Peter
-- chose on 2026-12-11 to exempt system admins from the cap.
--
-- "System admin" means a user holding a system_admin row in user_roles, of
-- any tenant_id: pre-0021 rows carried a real tenant_id, and
-- is_system_admin() accepts those too (see 20261026134923). The exemption
-- follows the person, not the row: if their system_admin role is later
-- revoked, their tenant_admin row starts counting again.
--
-- The app mirrors this in listTenantAdmins (src/lib/auth/tenant-admins.ts),
-- which the login guard, SYS-02 and OFF-01 all use. The two must agree, or
-- the UI would offer a grant the RPC refuses.
--
-- Only the count changes. The body is otherwise 20261015122314's, and the
-- returned keys (granted, official_id, cap) are unchanged: grantTenantAdminRole
-- and create_tenant_with_defaults read them.
--
-- revoke_tenant_admin's last-admin guard is deliberately left counting every
-- tenant_admin row, system admins included. Out of scope for B47.
--
-- Forward-fix: replace
--   Rollback: restore grant_tenant_admin from migration
--             20261015122314_grant_revoke_tenant_admin_rpcs.sql (create or
--             replace with that body, then the revoke below).
--   Data:     snapshot 20261211133703_pre-migration_2026-12-11T13-51-14Z.tar.gz
--             (restore with scripts/ops/restore-prod-db.sh). The function
--             body is the only change; no rows are written by the migration.
--   Blast:    a bad body breaks adding admins in SYS-02 and OFF-01, and
--             creating a tenant with its first admin (create_tenant_with_
--             defaults calls this). Existing admins and sign-in are untouched.
--   Window:   compatible. Old code reads the same keys. For the few minutes
--             before the new image is live, a system admin past the cap is
--             granted by the RPC but still locked out by the old app guard,
--             which is today's behaviour.
-- ============================================================================

create or replace function public.grant_tenant_admin(
  p_tenant_id uuid,
  p_user_id   uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tier         text;
  v_cap          integer;
  v_current      integer;
  v_already      boolean;
  v_roster       jsonb;
begin
  if p_tenant_id is null or p_user_id is null then
    raise exception 'grant_tenant_admin requires both p_tenant_id and p_user_id'
      using errcode = '22023';
  end if;

  -- Lock the tenant row so concurrent grants serialise per tenant and cannot
  -- both pass the count below. See 20261015122314.
  select tier into v_tier
  from tenants
  where id = p_tenant_id
  for update;

  if not found then
    raise exception 'Tenant % does not exist', p_tenant_id
      using errcode = '23503';
  end if;

  if not exists (select 1 from auth.users where id = p_user_id) then
    raise exception 'User % does not exist', p_user_id
      using errcode = '23503';
  end if;

  -- Mirrors MAX_TENANT_ADMINS in src/lib/tiers/features.ts; an unrecognised
  -- tier falls to the lowest cap.
  v_cap := case v_tier
             when 'professional' then 10
             when 'premium'      then 3
             else 1
           end;

  select exists (
    select 1 from user_roles
    where user_id = p_user_id and tenant_id = p_tenant_id and role = 'tenant_admin'
  ) into v_already;

  if not v_already then
    -- B47: a system admin's tenant_admin row does not use one of the tenant's
    -- places, and granting one to a system admin is never refused for the cap.
    if not exists (
      select 1 from user_roles
      where user_id = p_user_id and role = 'system_admin'
    ) then
      select count(*) into v_current
      from user_roles ur
      where ur.tenant_id = p_tenant_id
        and ur.role = 'tenant_admin'
        and not exists (
          select 1 from user_roles sa
          where sa.user_id = ur.user_id and sa.role = 'system_admin'
        );

      if v_current >= v_cap then
        raise exception 'Tenant % is at its admin cap (% of %)', p_tenant_id, v_current, v_cap
          using errcode = 'P0001';
      end if;
    end if;

    -- Upsert on (user_id, tenant_id): a promoted official already has a row.
    -- created_at is not reset, so their original join time keeps ordering
    -- them in the cap.
    insert into user_roles (user_id, tenant_id, role)
    values (p_user_id, p_tenant_id, 'tenant_admin')
    on conflict (user_id, tenant_id) do update set role = 'tenant_admin';
  end if;

  v_roster := public.ensure_admin_roster_row(p_tenant_id, p_user_id);

  return jsonb_build_object(
    'granted',     not v_already,
    'official_id', v_roster ->> 'official_id',
    'cap',         v_cap
  );
end;
$$;

comment on function public.grant_tenant_admin is
  'N20: makes a user a tenant_admin of a tenant and ensures their roster row, '
  'in one transaction. Enforces the per-tier admin cap inside the transaction '
  '(tenant row locked FOR UPDATE), so concurrent grants cannot exceed it. '
  'Raises P0001 when the tenant is at its cap. B47: tenant_admin rows held by '
  'system admins do not count toward the cap, and a system admin is never '
  'refused for it. Idempotent: granting an existing admin again succeeds '
  'without inserting.';

-- create or replace keeps the old ACL; restated per the B32 rule.
revoke execute on function public.grant_tenant_admin(uuid, uuid) from public, anon;
revoke execute on function public.grant_tenant_admin(uuid, uuid) from authenticated;
grant execute on function public.grant_tenant_admin(uuid, uuid) to service_role;
