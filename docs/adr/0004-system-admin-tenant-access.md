# ADR-0004: System admins reach a tenant's admin pages only as tenant admin there (N33)

- **Status:** Accepted
- **Date:** 2026-10-30
- **Driver:** N29 (question to Peter), decided by Peter 2026-10-29; built as N33.
  Section 3 revised by B47, decided by Peter 2026-12-11.
- **Input:** `src/lib/auth/tenant.ts`, `src/lib/auth/tenant-admins.ts`,
  the RLS convention from migration 0004 (`.claude/CLAUDE.md`)

## Context

Until N33, `system_admin` was a global exception in the app's access checks.
`hasAdminAccessToTenant` and `requireTenantAdmin` returned early for any user
holding a `system_admin` row, before the tenant's `is_active` check and before
the N20 per-tier admin cap. A system admin could therefore open every
tenant's `/<tenantSlug>/admin/...` pages, and call every tenant-admin API
route, by typing the address. Suspended tenants were included, and no role in
the tenant was needed.

Nothing in the specification asked for this. The system admin flow in the
screen documentation ends at SYS-01 → SYS-02. The access came from the code,
as a support convenience, and it was invisible to the customer.

## Decision

A system admin reaches a tenant's admin pages and tenant-admin API routes
**only when they hold a `tenant_admin` row in that tenant**, exactly like any
other admin. The customer is not notified; appearing in their admin list is
enough (Peter, 2026-10-29).

**Support path.** In SYS-02 the system admin grants themselves `tenant_admin`
in the one tenant, does the work, and removes the role afterwards. The grant
is audited as `tenant_admin_granted` and the revoke as `tenant_admin_revoked`.
Post-login routing is unchanged: a user holding both roles still lands on
`/admin` (`ROLE_PRIORITY` puts `system_admin` first) and navigates to the
tenant from there.

The three questions left open on the N33 card were settled as follows.

### 1. App guards only; RLS keeps `is_system_admin()`

Only `hasAdminAccessToTenant` (and through it `resolveTenantForAdmin` and
`getAdminTenant`, which guard every tenant admin page) and
`requireTenantAdmin` (which guards the tenant-admin API routes) change. The
`is_system_admin()` OR clause in tenant-scoped RLS policies stays mandatory.

The SYS screens depend on it. `src/app/(system)/admin/actions.ts` writes
`tier`, `is_active` and `sms_sender_id` through the RLS client as a system
admin, and the SYS-02 tenant detail reads across tenants. Removing the clause
would break those screens, require a migration touching every tenant-scoped
policy, and protect against nothing the app guard does not already stop: a
system admin with direct database access (Frida, Peter) can read the data
regardless.

So this decision protects against mistakes and casual access in the app, not
against the people who run the platform.

### 2. A suspended tenant is closed to every admin

The early return also skipped the `is_active` check, so that a suspended
tenant "stays administrable by a global system_admin so it can be
reactivated". Reactivation never needed the tenant's admin pages: it is done
in SYS-02 (`setTenantActive`), which is gated by `requireSystemAdmin` and is
unaffected. A system admin who has granted themselves `tenant_admin` in a
suspended tenant is now locked out like every other admin. Support
reactivates first, which is itself audited (`tenant_activated`).

### 3. A self-granted system admin does not count toward the tier's admin cap

_Revised 2026-12-11 (B47). Originally decided the other way; see below._

The N20 cap (`MAX_TENANT_ADMINS`: standard 1, premium 3, professional 10)
counts the tenant's `tenant_admin` rows in order of creation, and the grant
RPC refuses a grant past the cap. **A row held by a system admin is not
counted**, and granting one to a system admin is never refused for the cap.
It is never locked out after a tier downgrade either. "System admin" means
the person holds a `system_admin` row, so the exemption follows them: if
their system role is revoked, their tenant admin row starts counting again,
and on a full tenant the newest counted admin is then locked out.

Enforced in `grant_tenant_admin` (migration `20261211133703`) and mirrored in
`listTenantAdmins`, which drives the login guard (`isAdminWithinCap`), the
SYS-02 admin list (where support's row carries a "Support" badge and is left
out of "N of M used") and OFF-01's promote flow. The two must agree, or the
UI would offer a grant the RPC refuses.

**Why it changed.** As first decided, the self-granted row counted like any
other. On a Standard tenant that already had its one admin, support could not
get in until the customer's admin was removed. The ADR named that as a known
limit, to revisit with Peter when a tenant first moved to Standard. N88 and
the launch pricing made Standard a tier that is actually sold, so B47 put
three options to Peter: keep the limit and support through SYS-02 only,
exempt system admins from the cap, or time-limited support access to one
tenant. Peter chose the exemption on 2026-12-11.

**What it costs.** It brings back a narrow version of the exception this ADR
removed: a system admin is treated differently from other admins. The
narrowing that remains is what matters. Access still needs a deliberate,
audited grant in one tenant, still shows in the customer's admin list, and is
still closed on a suspended tenant. Only the place in the cap is exempt.

`revoke_tenant_admin`'s last-admin guard still counts every `tenant_admin`
row, support's included. Removing the customer's only admin while support
holds a row therefore succeeds and leaves the tenant with support as its only
admin. That was already possible on every tier before B47 and is not changed
here.

## Out of scope: official surfaces

`resolveOfficialSurfaceAccess` (behind `canViewOfficialSurfaces` and the
MYSCH-01 / official screens) keeps its own `system_admin` exception, including
the `is_active` bypass. Peter's decision covers the admin pages. Whether a
system admin should see a tenant's official-facing screens without a role
there is a separate question and has not been asked.

## Consequences

- Typing `/<tenantSlug>/admin/...` as a bare system admin is a 404, and a
  tenant-admin API call is a 403. The e2e access-control spec asserts the 404
  for every admin screen.
- Access becomes a deliberate act, one tenant at a time, recorded in the audit
  log and visible to the customer in their admin list.
- Audit rows written by a system admin acting inside a tenant now carry
  `actor_role = 'tenant_admin'`, because that is the role they act under. The
  preceding `tenant_admin_granted` row ties the person to the support visit.
- Local development: Frida is a global `system_admin` in dev. Testing tenant
  admin pages locally now needs a `tenant_admin` row in the test tenant, or
  signing in as the seeded tenant admin.

## Alternatives considered

From N29, rejected by Peter:

- **A.** Keep today's access with no link from the system admin view.
- **C.** Keep the access, add a link with a "you are in <customer> as system
  admin" banner and an audit entry per visit.
- **D.** Keep the access and add a plain link.

**A standing support role** with access to every tenant and every view was
raised on 2026-10-30. As a permanent role it is the global exception this ADR
removes, under a new name. If the self-grant path turns out too slow in
practice, the shape to consider is time-limited access to one tenant (offered
to Peter in B47 and not chosen then): support
requests it, it expires by itself after a few hours, and it is audited and
shown in the customer's admin list. That would be a new decision for Peter,
not an extension of this one.
