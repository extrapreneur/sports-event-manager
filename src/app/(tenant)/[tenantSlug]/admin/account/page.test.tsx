import { describe, it, expect, vi, beforeEach } from 'vitest'
import AdminAccountPage from './page'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { getCurrentUser, getAdminTenant } from '@/lib/auth/tenant'
import AccountForm from '@/app/(official)/[tenantSlug]/account/_components/account-form'

vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: vi.fn(),
}))

// getAdminTenant resolves the tenant only after the admin access check passes,
// so a null return means either "no such tenant" or "not authorized". Both are
// notFound() to the caller, which is deliberate: an unauthorized caller must not
// be able to probe for tenant existence.
// N37: the ICE read has its own module and tests; here it only has to resolve.
vi.mock('@/lib/ice-contact-read', () => ({
  fetchOwnIceContact: vi.fn().mockResolvedValue(null),
  fetchIceContactsByUserId: vi.fn().mockResolvedValue({}),
}))

vi.mock('@/lib/auth/tenant', () => ({
  getCurrentUser: vi.fn(),
  getAdminTenant: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  redirect: vi.fn(() => {
    throw new Error('NEXT_REDIRECT')
  }),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
}))

vi.mock('@/app/(official)/[tenantSlug]/account/_components/account-form', () => ({
  default: vi.fn(() => null),
}))

function chain(result: unknown) {
  const builder: Record<string, unknown> = {}
  builder.select = vi.fn(() => builder)
  builder.eq = vi.fn(() => builder)
  builder.order = vi.fn(() => builder)
  builder.limit = vi.fn(() => builder)
  builder.not = vi.fn(() => builder)
  builder.range = vi.fn(() => builder)
  builder.single = vi.fn(() => Promise.resolve(result))
  builder.maybeSingle = vi.fn(() => Promise.resolve(result))
  builder.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject)
  return builder
}

function findByType(node: unknown, target: unknown): { props: Record<string, unknown> } | null {
  if (!node || typeof node !== 'object') return null
  const el = node as { type?: unknown; props?: { children?: unknown } }
  if (el.type === target) return el as { props: Record<string, unknown> }
  const children = el.props?.children
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = findByType(child, target)
      if (found) return found
    }
  } else if (children) {
    return findByType(children, target)
  }
  return null
}

const TENANT_ID = '11111111-1111-1111-1111-111111111111'
/**
 * An ISO instant at `hhmm` today. Derived rather than written as a literal:
 * `countShifts` groups by UTC day, so a hardcoded date would start failing
 * the moment the clock passed it.
 */
function slot(hhmm: string): string {
  return `${new Date().toISOString().slice(0, 10)}T${hhmm}:00.000Z`
}

const PARAMS = Promise.resolve({ tenantSlug: 'viadal' })

// `tenant` carries both outcomes getAdminTenant can produce: a row when the
// caller is an authorized admin of it, or null for "no such tenant OR not
// authorized" — the two are deliberately indistinguishable to the caller.
//
function mockUser(
  userId: string | null,
  _userMetadata: Record<string, unknown> = {},
  fromMock: ReturnType<typeof vi.fn> = vi.fn(),
  tenant: unknown = {
    id: TENANT_ID,
    slug: 'viadal',
    color_palette: 'blue',
    is_active: true,
    tier: 'professional',
  }
) {
  vi.mocked(getCurrentUser).mockResolvedValue((userId ? { id: userId } : null) as never)
  vi.mocked(getAdminTenant).mockResolvedValue(tenant as never)
  vi.mocked(createSupabaseServerClient).mockResolvedValue({ from: fromMock } as never)
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('AdminAccountPage', () => {
  it('redirects to /login when there is no authenticated user', async () => {
    mockUser(null)

    await expect(AdminAccountPage({ params: PARAMS })).rejects.toThrow('NEXT_REDIRECT')
    expect(getAdminTenant).not.toHaveBeenCalled()
  })

  // A denied access check and a missing tenant both surface as null, so
  // they're indistinguishable from here and this is one test, not two.
  it('calls notFound when getAdminTenant denies access or the tenant is missing', async () => {
    mockUser('user-1', {}, vi.fn(), null)

    await expect(AdminAccountPage({ params: PARAMS })).rejects.toThrow('NEXT_NOT_FOUND')
    expect(getAdminTenant).toHaveBeenCalledWith('viadal')
  })

  // ACCT-01 is backed by an `officials` row. A role-only admin (a global
  // system_admin, who holds no roster row in any tenant) has nothing to edit
  // here, so the screen is absent rather than rendering a form built from
  // auth.users that showed an empty name and a '?' avatar and could not save.
  // The two nav bars omit the link on the same condition (hasAccountScreen).
  it('calls notFound when the caller has no officials row in this tenant', async () => {
    const fromMock = vi.fn()
    fromMock.mockReturnValueOnce(chain({ data: null })) // officials — none
    mockUser('user-1', { name: 'Peter' }, fromMock)

    await expect(AdminAccountPage({ params: PARAMS })).rejects.toThrow('NEXT_NOT_FOUND')
  })

  it('renders AccountForm with the official row and shift count when it exists', async () => {
    const official = { id: 'off-1', name: 'Peter', phone: '0701234567', sms_opt_out: false }
    const fromMock = vi.fn()
    fromMock
      .mockReturnValueOnce(chain({ data: official })) // officials
      // Three back-to-back hourly slots at one work area: one shift, not 3.
      // The head count this replaced reported hours.
      .mockReturnValueOnce(
        chain({
          data: [
            { timeslot_start: slot('09:00'), timeslot_end: slot('10:00'), workstation_id: 'ws-1' },
            { timeslot_start: slot('10:00'), timeslot_end: slot('11:00'), workstation_id: 'ws-1' },
            { timeslot_start: slot('11:00'), timeslot_end: slot('12:00'), workstation_id: 'ws-1' },
          ],
        })
      ) // assignment slots
    mockUser('user-1', {}, fromMock)

    const result = await AdminAccountPage({ params: PARAMS })

    const form = findByType(result, AccountForm)
    expect(form).not.toBeNull()
    expect(form!.props).toEqual({
      name: 'Peter',
      phone: '0701234567',
      smsOptOut: false,
      tenantId: TENANT_ID,
      tenantSlug: 'viadal',
      shiftCount: 1,
      i18nNamespace: 'admin',
      language: 'en',
      layout: 'desktop',
      vapidPublicKey: null,
      announcementSms: true,
      iceContact: null,
    })
  })

  // N31: an admin on the roster gets the push row too, from the same
  // request-time env var as the official account page.
  it('passes VAPID_PUBLIC_KEY through to the form', async () => {
    vi.stubEnv('VAPID_PUBLIC_KEY', 'BKey')
    const official = { id: 'off-1', name: 'Peter', phone: '0701234567', sms_opt_out: false }
    const fromMock = vi.fn()
    fromMock.mockReturnValueOnce(chain({ data: official })).mockReturnValueOnce(chain({ data: [] }))
    mockUser('user-1', { name: 'Peter' }, fromMock)

    const result = await AdminAccountPage({ params: PARAMS })

    expect(findByType(result, AccountForm)!.props.vapidPublicKey).toBe('BKey')
    vi.unstubAllEnvs()
  })

  // The system_admin-is-global rule lives in hasAdminAccessToTenant, reached
  // through getAdminTenant, which owns it for every admin surface. This page's
  // job is only to delegate — and to act on whatever tenant comes back rather
  // than trusting the slug from the URL.
  it('delegates the access decision to getAdminTenant', async () => {
    const official = { id: 'off-1', name: 'Sys', phone: '0701234567', sms_opt_out: false }
    const fromMock = vi.fn()
    fromMock.mockReturnValueOnce(chain({ data: official })).mockReturnValueOnce(chain({ data: [] }))
    mockUser('user-1', { name: 'Sys' }, fromMock)

    const result = await AdminAccountPage({ params: PARAMS })

    expect(getAdminTenant).toHaveBeenCalledWith('viadal')
    expect(findByType(result, AccountForm)).not.toBeNull()
  })
})
