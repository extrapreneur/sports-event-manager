import { cache } from 'react'
import { NextResponse } from 'next/server'
import { revalidateTag } from 'next/cache'
import { z } from 'zod'
import { createSupabaseServerClient, createSupabaseServiceClient } from '@/lib/supabase/server'
import { logAuthEvent } from '@/lib/audit/log-auth-event'
import { sendAvailabilityConfirmSms } from '@/lib/sms/availability-confirm'
import { adminDashboardCacheTag, officialHomeCacheTag } from '@/lib/cache/tags'
import { logger } from '@/lib/logger'
import { checkReadCeiling } from '@/lib/db/bounded-read'
import { isAdminWithinCap } from '@/lib/auth/tenant-admins'
import type { User } from '@supabase/supabase-js'

const tenantIdSchema = z.guid()

// Same ceiling used for other admin-facing lists (admin/officials, (system)/admin) —
// a phone shouldn't have invited-rows in more tenants than the platform has, so this
// is a data-integrity trip-wire rather than a real-world limit.
const PENDING_INVITE_CEILING = 500

export type TenantRole = 'system_admin' | 'tenant_admin' | 'official' | 'participant'

export type UserRoleWithTenant = {
  role: TenantRole
  tenant_id: string | null
  tenantSlug: string
}

const ROLE_PRIORITY: Record<TenantRole, number> = {
  system_admin: 1,
  tenant_admin: 2,
  official: 3,
  participant: 4,
}

export async function getUserRoles(userId: string): Promise<UserRoleWithTenant[]> {
  const service = await createSupabaseServiceClient()
  const { data, error } = await service
    .from('user_roles')
    .select('role, tenant_id, tenants(slug)')
    .eq('user_id', userId)

  if (error || !data) return []

  return data.map((row) => ({
    role: row.role as TenantRole,
    tenant_id: row.tenant_id,
    tenantSlug: (row.tenants as { slug: string } | null)?.slug ?? '',
  }))
}

export function resolvePostLoginRedirect(roles: UserRoleWithTenant[]): string | null {
  if (roles.length === 0) return null

  const primary = [...roles].sort((a, b) => ROLE_PRIORITY[a.role] - ROLE_PRIORITY[b.role])[0]

  switch (primary.role) {
    case 'system_admin':
      return '/admin'
    case 'tenant_admin':
      return `/${primary.tenantSlug}/admin`
    case 'official':
      return `/${primary.tenantSlug}/events`
    case 'participant':
      return `/${primary.tenantSlug}/participant`
  }
}

// Read-only lookup used to decide whether to route a freshly-logged-in user
// with no user_roles row to the /confirm-invite consent interstitial, without
// confirming anything yet — confirmOfficialInvite (below) still does the
// actual confirm-with-consent write via the RPC. Kept a plain existence
// check (no lock) since nothing here mutates state; the RPC's row lock is
// still what prevents a confirm-time race.
export async function hasPendingOfficialInviteByPhone(phone: string): Promise<boolean> {
  const service = await createSupabaseServiceClient()
  const { data, error } = await service
    .from('officials')
    .select('id')
    .eq('phone', phone)
    .eq('invite_status', 'invited')
    .limit(1)
    .maybeSingle()

  if (error) {
    logger.error('Failed to check for pending phone-fallback official invite', error)
    return false
  }

  return data !== null
}

export type PendingOfficialInvite = {
  tenantId: string
  tenantName: string
  tenantSlug: string
  expired: boolean
}

// Full pending-invite list for a phone, across every tenant that currently
// has an 'invited' officials row for it. Used by /confirm-invite to decide
// between auto-selecting the one tenant (exactly one result) and rendering
// a picker (two or more) — hasPendingOfficialInviteByPhone (above) is kept
// unchanged for the root page's cheap boolean redirect-gate check: it doesn't
// need tenant names, and it also doesn't need to know about expiry, since an
// all-expired invite still routes to /confirm-invite, which renders its own
// "invite expired" state rather than confirming anything. Expired invites
// from this function are still included (not filtered out) but flagged via
// `expired: true`, computed with the same semantics as
// confirm_official_invite_by_phone (20260910145957) — null or past
// invite_token_expires_at — so the picker can disable them instead of
// letting the user pick one that will fail with 'expired' at confirm time.
export async function getPendingOfficialInvitesByPhone(
  phone: string
): Promise<PendingOfficialInvite[]> {
  const service = await createSupabaseServiceClient()
  const { data, error } = await service
    .from('officials')
    .select('tenant_id, invite_token_expires_at, tenants(name, slug)')
    .eq('phone', phone)
    .eq('invite_status', 'invited')
    .order('created_at', { ascending: true })
    .range(0, PENDING_INVITE_CEILING)

  if (error) {
    logger.error('Failed to fetch pending phone-fallback official invites', error)
    return []
  }

  const rows = checkReadCeiling(data ?? [], {
    ceiling: PENDING_INVITE_CEILING,
    page: 'confirm-invite',
    message: 'Pending phone-fallback invite list hit its read ceiling — later invites are missing',
  })

  return rows.flatMap((row) => {
    const tenant = row.tenants as { name: string; slug: string } | null
    if (!tenant) {
      logger.warn('Pending phone-fallback invite row has no matching tenant — dropping it', {
        tenantId: row.tenant_id,
      })
      return []
    }
    const expired =
      !row.invite_token_expires_at || new Date(row.invite_token_expires_at) <= new Date()
    return [{ tenantId: row.tenant_id, tenantName: tenant.name, tenantSlug: tenant.slug, expired }]
  })
}

export async function confirmOfficialInvite(
  userId: string,
  tenantId: string,
  phone: string,
  privacyAccepted: boolean
): Promise<string | null> {
  if (!tenantIdSchema.safeParse(tenantId).success) return null

  const service = await createSupabaseServiceClient()

  // SEC-04/F-SEC-11/SEC-09: confirm_official_invite_by_phone (migration 0018,
  // consent added in 0045, tenant_id required as of 20260910145957) does the
  // lookup, the atomic status-guarded update, the privacy_accepted_at write,
  // and the user_roles insert in one transaction, so concurrent logins for
  // the same invited phone can't both succeed. p_tenant_id disambiguates
  // which tenant's invite to confirm when the same phone has pending invites
  // in more than one — the phone match (p_user_phone, this user's own
  // verified phone from the session, not client-controlled) remains the real
  // security boundary; tenant_id only selects among that phone's own rows.
  const { data, error } = await service.rpc('confirm_official_invite_by_phone', {
    p_user_id: userId,
    p_tenant_id: tenantId,
    p_user_phone: phone,
    p_privacy_accepted: privacyAccepted,
  })

  if (error) return null

  // tenant_id in the response is always this same tenantId: the RPC's
  // WHERE clause requires tenant_id = p_tenant_id, so a successful call
  // cannot return a different tenant than the one passed in.
  const { role_granted: roleGranted } = data as unknown as {
    tenant_id: string
    role_granted: boolean
  }

  // PERF-06 / F-PERF-04 Phase 1: same reasoning as the token-flow confirm
  // route — this just flipped invite_status to 'confirmed', so HOME-01's
  // cached read (migration 0050) must not keep serving the stale pre-confirm
  // shape. { expire: 0 }, not profile="max", because the official who just
  // confirmed is the same user who reads this tag — it is registered on
  // (official)/[tenantSlug]/events/[eventId]/home/page.tsx keyed on their own user_id — so a
  // stale window would serve that user the pre-confirm shape of their own
  // write.
  // The only caller (actions/confirm-invite-by-phone.ts) redirects to
  // `/${tenantSlug}/home` right after this call, so this invalidation is
  // read-your-own-writes for the page the user lands on immediately.
  revalidateTag(officialHomeCacheTag(tenantId, userId), { expire: 0 })

  // PERF-06 / F-PERF-04 Phase 3: the same invite_status flip also moves one
  // official from invited to confirmed in the dashboard's officials counts
  // (migration 0054). The token-flow confirm route invalidates this tag for
  // the identical write; without it here, the phone-fallback flow left those
  // counts stale for up to the 60s revalidate window.
  // revalidateTag, not updateTag, and deliberately NOT for the Route-Handler
  // reason the token route gives: this is reached from a Server Action
  // ('use server' in actions/confirm-invite-by-phone.ts), so updateTag is
  // available here. It just buys nothing — this tag is read by a tenant
  // admin, a different user from the official confirming, so there is no
  // read-your-own-writes requirement to satisfy. { expire: 0 } so the next
  // dashboard load rebuilds rather than serving one more stale window.
  revalidateTag(adminDashboardCacheTag(tenantId), { expire: 0 })

  // SEC-07: only log when the RPC actually inserted a user_roles row.
  // confirm_official_invite_by_phone's insert is `on conflict do nothing`,
  // so a successful call does not always mean a grant happened (migration
  // 0043).
  // Fire-and-forget, not awaited: logAuthEvent is already fail-safe
  // internally (try/catch, logs via logger.error), so there is nothing
  // useful to await here — awaiting it would couple this login redirect's
  // latency to auth_events' write latency and let a hypothetical future
  // throw inside logAuthEvent break post-login routing entirely.
  if (roleGranted) {
    void logAuthEvent({
      phone,
      event: 'role_granted_via_invite_confirmation',
      actorUserId: userId,
      tenantId,
      detail: { role: 'official' },
    })
  }

  const { data: tenant, error: tenantError } = await service
    .from('tenants')
    .select('slug')
    .eq('id', tenantId)
    .maybeSingle()

  if (tenantError) return null

  // N16: the phone-fallback flow is where this SMS is unambiguously useful —
  // this official never saw an invite link, so a link into the app is new
  // information rather than a pointer at the page they are already on.
  //
  // Awaited, not fire-and-forget: the only caller redirects immediately after
  // this returns and Next's redirect() throws, so a send started here would
  // otherwise race the redirect. sendAvailabilityConfirmSms swallows its own
  // failures, so awaiting cannot turn a committed confirmation into an error.
  await sendAvailabilityConfirmSms({
    service,
    tenantId,
    tenantSlug: tenant?.slug,
    phone,
    op: 'confirmOfficialInvite',
  })

  return tenant?.slug ?? null
}

type AuthSuccess = { user: User; role: TenantRole }
type AuthFailure = { error: NextResponse }

type RoleRow = { role: TenantRole; tenant_id: string | null }

type AccessContext = { roleRows: RoleRow[]; tenantIsActive: boolean; tenantTier: string | null }

// Loads everything an authorization decision for a single tenant needs: every
// role row the caller holds (across all tenants, so the global system_admin
// bypass can be evaluated) and whether the target tenant is active. Keep both
// queries on `.eq()` — supabase-js encodes those values, so a crafted tenantId
// has no filter text to inject into. `.or()` takes a raw filter string and
// would reopen that hole.
async function fetchAccessContext(userId: string, tenantId: string): Promise<AccessContext | null> {
  const service = createSupabaseServiceClient()

  const [roleResult, tenantResult] = await Promise.all([
    service.from('user_roles').select('role, tenant_id').eq('user_id', userId),
    service.from('tenants').select('is_active, tier').eq('id', tenantId).maybeSingle(),
  ])

  if (roleResult.error) {
    logger.error('Failed to fetch user roles', roleResult.error)
    return null
  }

  if (tenantResult.error) {
    logger.error('Failed to fetch tenant status', tenantResult.error)
    return null
  }

  return {
    roleRows: (roleResult.data ?? []) as RoleRow[],
    tenantIsActive: tenantResult.data?.is_active ?? false,
    tenantTier: tenantResult.data?.tier ?? null,
  }
}

function isGlobalSystemAdmin(roleRows: RoleRow[]): boolean {
  return roleRows.some((row) => row.role === 'system_admin')
}

function hasTenantScopedRole(
  roleRows: RoleRow[],
  tenantId: string,
  allowedRoles: readonly TenantRole[]
): boolean {
  return roleRows.some((row) => row.tenant_id === tenantId && allowedRoles.includes(row.role))
}

// N33: a tenant's admin pages need a tenant_admin row in THAT tenant — a
// global system_admin gets no exception here (decided by Peter on N29, see
// docs/adr/0004-system-admin-tenant-access.md). Support goes through SYS-02:
// the system admin grants themselves tenant_admin in the one tenant, which is
// audited and visible in the customer's admin list, and removes it after.
// A suspended (is_active = false) tenant is closed to every admin; it is
// reactivated from SYS-02, which does not go through this check.
export async function hasAdminAccessToTenant(userId: string, tenantId: string): Promise<boolean> {
  if (!tenantIdSchema.safeParse(tenantId).success) return false

  const context = await fetchAccessContext(userId, tenantId)
  if (!context) return false

  if (!context.tenantIsActive) return false

  if (!hasTenantScopedRole(context.roleRows, tenantId, ['tenant_admin'])) return false

  // N20: the per-tier admin cap. A tenant_admin row past the tenant's cap —
  // which only happens after a tier downgrade — keeps existing but stops
  // granting access, so the tenant is brought within its tier without anyone
  // having to pick who to delete.
  //
  // Checked last, after the cheap in-memory checks, because it costs two more
  // queries. Since B47 a system admin's self-granted tenant_admin row is
  // exempt from the cap (ADR 0004), so support can enter a full Standard
  // tenant; listTenantAdmins applies the exemption.
  //
  // A tenant whose tier could not be read (tenantTier null, meaning the row
  // vanished between the two queries) fails closed here rather than falling
  // back to the lowest cap: a missing tenant is not a standard-tier tenant.
  if (!context.tenantTier) return false

  return isAdminWithinCap(userId, tenantId, context.tenantTier)
}

// Result of the official-surface access check, carrying the confirmed
// official row's id alongside the verdict so a caller that already needs it
// (resolveTenantForOfficial) does not have to re-run the same query with a
// second, RLS-scoped client. `officialId` is null for an admin of either kind
// who has no roster row in this tenant — allowed, with no row-backed schedule
// to show — and carries their row's id when they do have one.
type OfficialSurfaceAccess = { allowed: boolean; officialId: string | null }

// Official surfaces — the mobile screens under (official)/[tenantSlug] — are
// visible to officials, tenant admins and system admins. Named for the surface
// rather than the role because three roles pass; "isOfficial" would read as a
// role check and invite the wrong call site.
// system_admin access is global — no per-tenant row required, same as
// hasAdminAccessToTenant, including the is_active exemption.
// Per docs/flows/officials-management-registration.md, an official only gains
// sign-in and access to these screens once Confirmed — Invited is SMS-link-only.
//
// An admin's ACCESS does not depend on an officials row, but their officialId
// does: per Peter's decision of 2026-06-24 an admin is schedulable and carries
// a roster row (F-MNT-20), so assignments made to them must show up on
// MYSCH-01. Both admin branches therefore fall through to the same lookup
// rather than returning early with a null id.
//
// This bites hardest for a user who holds an admin role AND a confirmed
// officials row in the same tenant, which is the normal shape in dev: the
// early return matched on the admin role first, so their own schedule
// rendered empty without a single query — while a colleague holding only
// `official` in that same tenant saw their shifts fine. The system_admin
// branch made it look tenant-independent, because a global role short-
// circuits every tenant.
//
// Admins keep `allowed: true` when no row is found, so a tenant where they
// have no roster row degrades to an empty schedule instead of a lockout.
async function resolveOfficialSurfaceAccess(
  userId: string,
  tenantId: string
): Promise<OfficialSurfaceAccess> {
  const deny: OfficialSurfaceAccess = { allowed: false, officialId: null }

  if (!tenantIdSchema.safeParse(tenantId).success) return deny

  const context = await fetchAccessContext(userId, tenantId)
  if (!context) return deny

  // Role-based access, resolved before the roster lookup. A system_admin
  // passes globally and is exempt from the is_active check; a tenant_admin
  // passes for their own active tenant. N33 deliberately left this
  // system_admin exception in place: Peter's decision covers the admin pages,
  // not the official surfaces (ADR 0004). Neither verdict depends on an
  // officials row — but both still need one looked up, because it carries the
  // officialId their own schedule is keyed on.
  const isSystemAdmin = isGlobalSystemAdmin(context.roleRows)

  if (!isSystemAdmin && !context.tenantIsActive) return deny

  const isTenantAdmin = hasTenantScopedRole(context.roleRows, tenantId, ['tenant_admin'])
  const allowedByRole = isSystemAdmin || isTenantAdmin

  if (!allowedByRole && !hasTenantScopedRole(context.roleRows, tenantId, ['official'])) return deny

  // Ask for a confirmed row and take the first, rather than asking for "the" row:
  // removal is a soft delete, so a re-invited official has both a 'removed' row and a
  // 'confirmed' row for this (user_id, tenant_id). maybeSingle() alone treats that
  // second row as an error, and this guard reads any error as deny — locking a
  // legitimately confirmed official out of every official surface. limit(1) makes the
  // two-row shape unrepresentable instead of relying on it never occurring, so the
  // guard cannot fail closed on a data shape 0020 permits by design.
  const service = createSupabaseServiceClient()
  const { data: official, error } = await service
    .from('officials')
    .select('id')
    .eq('user_id', userId)
    .eq('tenant_id', tenantId)
    .eq('invite_status', 'confirmed')
    .limit(1)
    .maybeSingle()

  if (error) {
    logger.error('Failed to fetch official invite status', error)
    // An admin's access does not depend on this row, so a failed lookup must
    // not lock them out of surfaces they reach by role. They lose the row-
    // backed screens (an empty MYSCH-01) but keep the rest, where an official
    // has nothing to fall back on and still fails closed.
    return allowedByRole ? { allowed: true, officialId: null } : deny
  }

  // official.id is a non-null uuid primary key in practice, but this guard
  // decides access — treat a falsy id (e.g. an empty string) as absent
  // rather than trusting the shape, so `allowed: true` can never pair with
  // an officialId that would silently fail a caller's `if (officialId)`
  // check downstream.
  if (!official?.id) return allowedByRole ? { allowed: true, officialId: null } : deny

  return { allowed: true, officialId: official.id }
}

export async function canViewOfficialSurfaces(userId: string, tenantId: string): Promise<boolean> {
  return (await resolveOfficialSurfaceAccess(userId, tenantId)).allowed
}

export async function requireSystemAdmin(): Promise<{ user: User } | AuthFailure> {
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  }

  const service = createSupabaseServiceClient()
  // user_roles is unique per (user_id, tenant_id), not per role, so a
  // system_admin can legally hold a row in more than one tenant. Fetch the
  // full set rather than a single row so that case authorizes instead of
  // erroring out via maybeSingle().
  const { data: roleRows, error } = await service
    .from('user_roles')
    .select('role')
    .eq('user_id', user.id)
    .eq('role', 'system_admin')

  if (error) {
    logger.error('Failed to fetch user role', error)
    return { error: NextResponse.json({ error: 'Internal error' }, { status: 500 }) }
  }

  if (!roleRows || roleRows.length === 0) {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }

  return { user }
}

// Defense-in-depth: RLS protects the database, but this also catches
// application-level logic errors where the wrong tenant_id is passed.
export async function requireTenantAdmin(tenantId: string): Promise<AuthSuccess | AuthFailure> {
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  }

  if (!tenantIdSchema.safeParse(tenantId).success) {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }

  // Use service client to look up role — bypasses RLS, which is fine
  // because we're using user.id from the verified session, not from input.
  // N33: same rule as hasAdminAccessToTenant — a system_admin needs a
  // tenant_admin row in this tenant like anyone else.
  const service = createSupabaseServiceClient()
  const [roleResult, tenantResult] = await Promise.all([
    service.from('user_roles').select('role, tenant_id').eq('user_id', user.id),
    service.from('tenants').select('is_active, tier').eq('id', tenantId).maybeSingle(),
  ])

  if (roleResult.error) {
    logger.error('Failed to fetch user role', roleResult.error)
    return { error: NextResponse.json({ error: 'Internal error' }, { status: 500 }) }
  }

  if (tenantResult.error) {
    logger.error('Failed to fetch tenant status', tenantResult.error)
    return { error: NextResponse.json({ error: 'Internal error' }, { status: 500 }) }
  }

  const roleRows = (roleResult.data ?? []) as RoleRow[]

  const tenantScopedAdminRow = roleRows.find(
    (r) => r.tenant_id === tenantId && r.role === 'tenant_admin'
  )

  if (!tenantResult.data?.is_active || !tenantScopedAdminRow) {
    // No admin role in this active tenant — could be a
    // malicious cross-tenant attempt, a suspended tenant, or a stale UI.
    // Either way, 403 is correct.
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }

  // N20: the same per-tier admin cap hasAdminAccessToTenant applies. Enforced
  // here too rather than only on the page routes: this helper is what the 13
  // API route handlers gate on, so without it a locked-out admin would keep
  // full write access through the API while the UI refused them. Same 403 as
  // any other failed admin check — the caller is a tenant_admin whose row the
  // cap no longer admits, which is not a distinction worth leaking.
  const tier = tenantResult.data?.tier
  if (!tier || !(await isAdminWithinCap(user.id, tenantId, tier))) {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }

  return { user, role: tenantScopedAdminRow.role }
}

export type ResolvedTenant = {
  id: string
  slug: string
  color_palette: string
  // Governs which tier-gated features this tenant may use (see
  // `@/lib/tiers/features`). Carried on the resolved tenant rather than
  // resolved away here, so a caller needing more than a yes/no — a limit, a
  // tier label to display — has it without a second query.
  tier: string
  is_active: boolean
}

// Official-surface counterpart of ResolvedTenant, carrying the confirmed
// official row's id alongside the tenant so pages don't have to re-query
// `officials` themselves. null for tenant_admin/system_admin, who pass
// canViewOfficialSurfaces without an officials row.
export type ResolvedOfficialTenant = ResolvedTenant & { officialId: string | null }

async function resolveTenantBySlug(tenantSlug: string): Promise<ResolvedTenant | null> {
  const service = createSupabaseServiceClient()
  const { data, error } = await service
    .from('tenants')
    .select('id, slug, color_palette, tier, is_active')
    .eq('slug', tenantSlug)
    .maybeSingle()

  if (error) {
    logger.error('Failed to resolve tenant by slug', error)
    return null
  }

  return data
}

// Resolves a tenant slug to its row only once the caller has passed the admin
// access check for that tenant, so a page cannot read the tenant without also
// being gated by it. Returns null on a missing tenant or a failed check —
// callers should treat that as notFound().
export async function resolveTenantForAdmin(
  tenantSlug: string,
  userId: string
): Promise<ResolvedTenant | null> {
  const tenant = await resolveTenantBySlug(tenantSlug)
  if (!tenant) return null

  if (!(await hasAdminAccessToTenant(userId, tenant.id))) return null

  return tenant
}

// Same guarded-resolve pattern as resolveTenantForAdmin, gated by
// resolveOfficialSurfaceAccess instead. Returns the confirmed official's id
// alongside the tenant (see ResolvedOfficialTenant) so pages that need it —
// MYSCH-01's schedule page — can skip a second, RLS-scoped `officials` query
// for data the access check already fetched under the service client.
export async function resolveTenantForOfficial(
  tenantSlug: string,
  userId: string
): Promise<ResolvedOfficialTenant | null> {
  const tenant = await resolveTenantBySlug(tenantSlug)
  if (!tenant) return null

  const access = await resolveOfficialSurfaceAccess(userId, tenant.id)
  if (!access.allowed) return null

  return { ...tenant, officialId: access.officialId }
}

// N43: one linked participant record — the caller's entry in one event.
export type ParticipantEntry = { participantId: string; eventId: string }

// Participant-surface counterpart of ResolvedOfficialTenant. `entries` is
// never empty: a caller with no linked participant record has nothing to see
// on these screens and is denied instead.
export type ResolvedParticipantTenant = ResolvedTenant & { entries: ParticipantEntry[] }

// Participant surfaces — the mobile screens under (participant)/[tenantSlug]/
// participant — are open to whoever is linked to at least one participant
// record in an active tenant, and to no one else.
//
// Keyed on the participants rows, NOT on user_roles. user_roles holds one row
// per (user, tenant), so an official who claims a record keeps their
// 'official' row (claim_participant returns role_granted: false) and has no
// 'participant' role to find. The link itself is what makes someone a
// participant. Admins get no exception: without a record there is no bib, no
// stage and no event to show them.
//
// Not gated on isParticipantSideOpen. ACCT-01 must stay reachable while every
// one of the caller's events is closed (PB3, PB10); the pages that close
// (PAR-01's cards, INFO-01) ask that question themselves, per event.
//
// The service client and the explicit user_id filter mirror the official
// guard (ADR-0001 category 1, bootstrap lookup): the answer decides access,
// so it must not depend on the request's own session reading itself.
export async function resolveTenantForParticipant(
  tenantSlug: string,
  userId: string
): Promise<ResolvedParticipantTenant | null> {
  const tenant = await resolveTenantBySlug(tenantSlug)
  if (!tenant || !tenant.is_active) return null

  const service = createSupabaseServiceClient()
  const { data, error } = await service
    .from('participants')
    .select('id, event_id')
    .eq('user_id', userId)
    .eq('tenant_id', tenant.id)
    .order('created_at', { ascending: true })

  if (error) {
    logger.error('Failed to fetch participant records', error)
    return null
  }

  if (!data || data.length === 0) return null

  return {
    ...tenant,
    entries: data.map((row) => ({ participantId: row.id, eventId: row.event_id })),
  }
}

// ---------------------------------------------------------------------------
// Request-scoped memoisation (F-PERF-07)
// ---------------------------------------------------------------------------
//
// Every admin page render used to resolve the caller three times: once in the
// proxy, once in the tenant layout, and once in the page itself. Each
// auth.getUser() is a network round trip to GoTrue that validates the JWT
// against the database, and the layout/page pair additionally repeated the
// whole tenant lookup plus authorization check — 6 of 10 operations per render
// were duplicated work.
//
// Measured 2026-08-27 (npm run perf:measure, 20 concurrent sessions): GoTrue
// /user answered at p50 313 ms and p95 1748 ms, against a page p95 of
// 704-804 ms. A single p95 auth call therefore exceeded the whole page's p95,
// which is why all four PERF-01 read paths failed the 300% ceiling at a 0%
// error rate. The queries were never the bottleneck.
//
// React's cache() memoises for the duration of one render pass, which is
// exactly the scope needed: the layout and the pages beneath it share one
// resolution, and nothing leaks between requests. This is the Data Access Layer
// pattern the installed Next.js docs recommend for authorization
// (node_modules/next/dist/docs/01-app/02-guides/authentication.md).
//
// The proxy's own auth call is deliberately NOT covered here. Proxy is a
// separate execution context — the same docs are explicit that it must not rely
// on shared modules — and @supabase/ssr needs that call to refresh the session
// cookie. It can be made cheaper, never deduplicated. Making it cheaper is
// exactly what the getClaims() switch did (PERF-01): the call still happens on
// every request, it just verifies locally instead of round-tripping to GoTrue.
//
// Safety note: fetchAccessContext uses the service client, not the session
// client (ADR-0001, category 1 bootstrap lookup), so these queries do not
// depend on the request JWT. Memoising them per render cannot leak one user's
// access context into another user's request.

// Zero arguments on purpose. Reading the cookies internally means every caller
// in a render pass produces the same cache key, so the memoisation cannot be
// defeated by two callers passing subtly different arguments.
export const getCurrentUser = cache(async (): Promise<User | null> => {
  const supabase = await createSupabaseServerClient()
  return resolveUserFromClaims(supabase)
})

/**
 * Establishes the caller's identity from their access token, verifying the JWT
 * signature rather than asking GoTrue who they are.
 *
 * This is not a weaker check than `getUser()`. `getClaims()` verifies the
 * token's signature against the project's published signing keys — for our
 * projects that is ES256, confirmed on dev, prod and perf — using WebCrypto,
 * locally and usually without a network call. Supabase's own guidance treats it
 * as the equivalent of `getUser()` for establishing identity, and both reject a
 * forged or tampered token. The difference is where the verification happens,
 * not whether it happens.
 *
 * Why it matters here: PERF-01 measured GoTrue `/user` at 130 ms p50 under the
 * derived load, against 3 ms for a local verify — and the read paths pay this
 * twice per request (proxy plus this helper). It was the single largest term in
 * the serial auth prologue.
 *
 * Two properties this relies on, both documented on `getClaims()`:
 *   - If the token is near expiry the session is refreshed first, so the cookie
 *     rotation `@supabase/ssr` needs is preserved.
 *   - If a project ever falls back to a symmetric signing secret, or WebCrypto
 *     is unavailable, `getClaims()` transparently makes the same server call
 *     `getUser()` would. Correctness does not depend on the fast path existing;
 *     only the speed does.
 *
 * Returns a User-shaped object built from the claims. Only fields the callers
 * actually read are populated — `id` is the one that matters, and it is the
 * `sub` claim, exactly what `getUser()` returns as the id.
 */
async function resolveUserFromClaims(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>
): Promise<User | null> {
  // getClaims() can throw instead of returning { error } — a token whose
  // segments are valid base64url but decode to non-JSON makes JSON.parse
  // throw a plain Error, which isAuthError() doesn't recognise. Every caller
  // here already has an `if (!user) redirect('/login')` guard; an unparseable
  // cookie must reach that guard as null, not crash the server component.
  //
  // Still fail closed on any other thrown error (e.g. a network failure on
  // getClaims()'s fallback path) — but log it, so an auth-service outage
  // shows up as an error rate instead of looking identical to expired
  // sessions.
  const { data, error } = await supabase.auth.getClaims().catch((thrown: unknown) => {
    logger.error('getClaims() threw', thrown)
    return { data: null, error: null }
  })

  if (error || !data?.claims?.sub) return null

  const claims = data.claims

  return {
    id: claims.sub,
    aud: typeof claims.aud === 'string' ? claims.aud : 'authenticated',
    role: typeof claims.role === 'string' ? claims.role : undefined,
    email: typeof claims.email === 'string' ? claims.email : undefined,
    phone: typeof claims.phone === 'string' ? claims.phone : undefined,
    app_metadata: (claims.app_metadata ?? {}) as User['app_metadata'],
    user_metadata: (claims.user_metadata ?? {}) as User['user_metadata'],
    created_at: '',
  } as User
}

// One argument, not two: userId is derived internally rather than passed in,
// for the same cache-key reason. tenantSlug stays because it is genuinely part
// of the question's identity — a render may legitimately ask about more than
// one tenant.
//
// This does not weaken the layout-as-gate property. The layout and the page
// both still call it and both still act on the result; the authorization check
// is memoised, not skipped.
export const getAdminTenant = cache(async (tenantSlug: string): Promise<ResolvedTenant | null> => {
  const user = await getCurrentUser()
  if (!user) return null
  return resolveTenantForAdmin(tenantSlug, user.id)
})

// Official-surface counterpart. The official pages already went through
// resolveTenantForOfficial, so this only adds the memoisation.
export const getOfficialTenant = cache(
  async (tenantSlug: string): Promise<ResolvedOfficialTenant | null> => {
    const user = await getCurrentUser()
    if (!user) return null
    return resolveTenantForOfficial(tenantSlug, user.id)
  }
)

// ACCT-01 is the one screen that is backed by an `officials` row rather than
// by a role: it edits that row's name, avatar and SMS opt-out. A caller who
// reaches a tenant by role alone — a global system_admin, who deliberately
// holds no roster row anywhere — has no such row to edit there, so the screen
// has nothing to show them and both nav bars should omit the link.
//
// Keyed on the row, not on the role. That is the condition the screen actually
// depends on, and it is already computed by the official-surface access check,
// so this adds no query. A tenant_admin missing their row (none on dev or prod
// since the F-MNT-20 backfill) is covered by the same answer rather than
// falling through to a half-populated form.
export const hasAccountScreen = cache(async (tenantSlug: string): Promise<boolean> => {
  // Goes through getOfficialTenant rather than resolveOfficialSurfaceAccess
  // directly: the latter's own dependencies are not memoised, so calling it
  // here would re-run the tenant lookup and the access-context queries that
  // the layout above has already paid for (F-PERF-07). The admin layout calls
  // this too, so on admin screens it is the one official-surface resolution of
  // the render; on official screens it reuses the layout's.
  return (await getOfficialTenant(tenantSlug))?.officialId != null
})

// Whether to offer this caller the admin surface from an official screen.
// An admin who is also on the roster sees both surfaces for the same tenant
// and currently has no way to cross between them except editing the URL.
//
// Keyed on admin access, not on a roster row — the mirror image of
// hasAccountScreen above. Goes through getAdminTenant for the same
// memoisation reason: on admin screens the layout has already resolved it, so
// this is free there, and on official screens it costs the one admin-access
// check that answering the question requires at all.
export const hasAdminScreens = cache(async (tenantSlug: string): Promise<boolean> => {
  return (await getAdminTenant(tenantSlug)) != null
})

// N43: participant-surface counterpart of getOfficialTenant, memoised the
// same way so the layout and the page share one lookup.
export const getParticipantTenant = cache(
  async (tenantSlug: string): Promise<ResolvedParticipantTenant | null> => {
    const user = await getCurrentUser()
    if (!user) return null
    return resolveTenantForParticipant(tenantSlug, user.id)
  }
)

// N43: whether to offer an official the link to their participant pages, and
// a participant the link back to their shifts. A user who is both lands on the
// official surface after sign-in (ROLE_PRIORITY), so without these links the
// other surface is reachable only by editing the URL.
export const hasParticipantScreens = cache(async (tenantSlug: string): Promise<boolean> => {
  return (await getParticipantTenant(tenantSlug)) != null
})

export const hasOfficialScreens = cache(async (tenantSlug: string): Promise<boolean> => {
  return (await getOfficialTenant(tenantSlug)) != null
})

// B19: one tenant the current user holds a role in themselves, with the
// surfaces those roles open. Built for the system admin layout, which until
// now had no way into a tenant: a user who is system_admin AND tenant_admin or
// official somewhere lands on /admin (ROLE_PRIORITY), and an app on the home
// screen has no address bar to type the tenant's URL into.
export type OwnTenantSurfaces = {
  slug: string
  name: string
  admin: boolean
  official: boolean
}

// Keyed on the user's OWN tenant-scoped rows, never on system_admin. ADR-0004:
// a system admin as such does not see or reach tenants, so a system admin with
// no tenant_admin or official row gets an empty list. That rules out
// hasOfficialScreens for the official answer: resolveOfficialSurfaceAccess
// lets any system_admin through every tenant (the exception N33 left on the
// official surfaces). The official link instead needs the user's own confirmed
// officials row (officialId) in an active tenant — the same two conditions a
// plain official is held to. The admin answer goes through hasAdminScreens,
// which already needs a tenant_admin row there since N33, plus is_active and
// the tier cap.
//
// Chrome only: no route's access depends on this list, every target page runs
// its own guard. A failed tenants read therefore logs and offers no links,
// rather than failing the system admin pages around it.
export const getOwnTenantSurfaces = cache(async (): Promise<OwnTenantSurfaces[]> => {
  const user = await getCurrentUser()
  if (!user) return []

  const roles = await getUserRoles(user.id)
  const slugs = [
    ...new Set(
      roles
        .filter((r) => r.tenant_id !== null && (r.role === 'tenant_admin' || r.role === 'official'))
        .map((r) => r.tenantSlug)
        .filter((slug) => slug !== '')
    ),
  ]
  if (slugs.length === 0) return []

  const service = createSupabaseServiceClient()
  const { data, error } = await service.from('tenants').select('slug, name').in('slug', slugs)
  if (error) {
    logger.error('Failed to read tenant names for the surface links', error)
    return []
  }

  const surfaces = await Promise.all(
    (data ?? []).map(async (tenant) => {
      const [admin, official] = await Promise.all([
        hasAdminScreens(tenant.slug),
        getOfficialTenant(tenant.slug),
      ])
      return {
        slug: tenant.slug,
        name: tenant.name,
        admin,
        official: official != null && official.is_active && official.officialId != null,
      }
    })
  )

  return surfaces.filter((s) => s.admin || s.official).sort((a, b) => a.name.localeCompare(b.name))
})

// B19: whether to offer the way back to /admin from a tenant's admin pages.
// Same question requireSystemAdmin asks (a system_admin row, whatever its
// tenant_id), answered as a boolean for chrome.
export const hasSystemAdminScreens = cache(async (): Promise<boolean> => {
  const user = await getCurrentUser()
  if (!user) return false
  return (await getUserRoles(user.id)).some((r) => r.role === 'system_admin')
})
