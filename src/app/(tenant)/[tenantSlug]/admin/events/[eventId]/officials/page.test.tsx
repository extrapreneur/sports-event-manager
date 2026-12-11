import { describe, it, expect, vi, beforeEach } from 'vitest'
import OfficialsPage from './page'
import { listTenantAdmins } from '@/lib/auth/tenant-admins'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { getCurrentUser, getAdminTenant } from '@/lib/auth/tenant'
import { redirect } from 'next/navigation'
import OfficialsList from './_components/officials-list'
import { logger } from '@/lib/logger'
import { expectRangeCeiling, expectReadCeilingWarn } from '@/lib/db/bounded-read.test-helpers'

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

// N27: the admin set comes from the service-role helper, not from the RLS
// client this test stubs; a tenant with no admins keeps these tests about the
// roster read they were written for.
vi.mock('@/lib/auth/tenant-admins', () => ({
  listTenantAdmins: vi.fn(async () => []),
  adminPlacesUsed: (admins: { countsTowardCap: boolean }[]) =>
    admins.filter((a) => a.countsTowardCap).length,
}))

vi.mock('./_components/officials-list', () => ({
  default: vi.fn(() => null),
}))

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

function chain(result: unknown) {
  const builder: Record<string, unknown> = {}
  builder.select = vi.fn(() => builder)
  builder.eq = vi.fn(() => builder)
  builder.neq = vi.fn(() => builder)
  // N17's shift read filters out work-area-less rows before ordering.
  builder.not = vi.fn(() => builder)
  builder.order = vi.fn(() => builder)
  // The officials read now ends at range, not order (PERF-06).
  builder.range = vi.fn(() => Promise.resolve(result))
  builder.single = vi.fn(() => Promise.resolve(result))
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
const PARAMS = Promise.resolve({
  tenantSlug: 'viadal',
  eventId: '11111111-1111-4111-8111-111111111111',
})

function mockServerClient(userId: string | null, tenant: unknown, officialsResult?: unknown) {
  let officialsCalls = 0
  const fromMock = vi.fn((table: string) => {
    // The roster first, then N23's "from other events" candidates, which
    // these tests leave empty.
    if (table === 'officials') {
      return officialsCalls++ === 0 ? chain(officialsResult ?? { data: null }) : chain({ data: [] })
    }
    // N17 reads these two per official for the expanded row. They are not
    // what these tests are about — the roster's own ceiling is — so they
    // return empty rather than being asserted on here. Their own behaviour
    // is covered in official-detail.test.ts.
    if (table === 'assignments' || table === 'official_unavailability') {
      return chain({ data: [] })
    }
    return chain({ data: tenant })
  })
  vi.mocked(getCurrentUser).mockResolvedValue((userId ? { id: userId } : null) as never)
  vi.mocked(getAdminTenant).mockResolvedValue(tenant as never)
  vi.mocked(createSupabaseServerClient).mockResolvedValue({ from: fromMock } as never)
  return fromMock
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('OfficialsPage', () => {
  it('redirects to /login when there is no authenticated user', async () => {
    mockServerClient(null, null)

    await expect(OfficialsPage({ params: PARAMS })).rejects.toThrow('NEXT_REDIRECT')
    expect(redirect).toHaveBeenCalledWith('/login')
    expect(getAdminTenant).not.toHaveBeenCalled()
  })

  it('calls notFound when the tenant slug does not resolve', async () => {
    mockServerClient('user-1', null)

    await expect(OfficialsPage({ params: PARAMS })).rejects.toThrow('NEXT_NOT_FOUND')
    expect(getAdminTenant).toHaveBeenCalledWith('viadal')
  })

  it('calls notFound when the user lacks admin access to the tenant', async () => {
    mockServerClient('user-1', null)

    await expect(OfficialsPage({ params: PARAMS })).rejects.toThrow('NEXT_NOT_FOUND')
    expect(getAdminTenant).toHaveBeenCalledWith('viadal')
  })

  it('loads officials for the tenant and passes them to OfficialsList when access is granted', async () => {
    const officials = [{ id: 'off-1', name: 'Anna', invite_status: 'confirmed' }]
    const fromMock = mockServerClient(
      'user-1',
      { id: TENANT_ID, name: 'Viadal', slug: 'viadal' },
      { data: officials }
    )

    const result = await OfficialsPage({ params: PARAMS })

    expect(fromMock).toHaveBeenCalledWith('officials')
    const officialsBuilder = fromMock.mock.results.find(
      (r, i) => fromMock.mock.calls[i][0] === 'officials'
    )!.value
    expect(officialsBuilder.eq).toHaveBeenCalledWith('tenant_id', TENANT_ID)
    expect(officialsBuilder.neq).toHaveBeenCalledWith('invite_status', 'removed')

    const list = findByType(result, OfficialsList)
    expect(list).not.toBeNull()
    expect(list!.props).toEqual({
      tenantSlug: 'viadal',
      tenantId: TENANT_ID,
      eventId: '11111111-1111-4111-8111-111111111111',
      officials,
      currentUserId: 'user-1',
      candidates: [],
      // One entry per visible official, each empty because the mocked
      // assignment and unavailability reads return no rows (N17).
      details: { 'off-1': { shifts: [], timeOff: [] } },
      language: 'en',
      adminUserIds: [],
      // No tier on this fixture, so the lowest cap applies (fail-closed).
      adminCap: 1,
      adminPlacesUsed: 0,
      tier: undefined,
      iceContacts: {},
    })
  })

  it('passes the admins and whether the tier cap is used up (N27)', async () => {
    mockServerClient(
      'user-1',
      { id: TENANT_ID, name: 'Viadal', slug: 'viadal', tier: 'premium' },
      { data: [] }
    )
    vi.mocked(listTenantAdmins).mockResolvedValueOnce([
      {
        userId: 'a1',
        name: null,
        phone: null,
        createdAt: '',
        lockedOut: false,
        countsTowardCap: true,
      },
      {
        userId: 'a2',
        name: null,
        phone: null,
        createdAt: '',
        lockedOut: false,
        countsTowardCap: true,
      },
      // Locked out after a downgrade, but still a role row the RPC counts.
      {
        userId: 'a3',
        name: null,
        phone: null,
        createdAt: '',
        lockedOut: true,
        countsTowardCap: true,
      },
      // B47: support's own row. An admin, but it uses none of the places.
      {
        userId: 's1',
        name: null,
        phone: null,
        createdAt: '',
        lockedOut: false,
        countsTowardCap: false,
      },
    ])

    const result = await OfficialsPage({ params: PARAMS })

    expect(listTenantAdmins).toHaveBeenCalledWith(TENANT_ID, 'premium')
    const list = findByType(result, OfficialsList)
    expect(list!.props.adminUserIds).toEqual(['a1', 'a2', 'a3', 's1'])
    expect(list!.props.adminPlacesUsed).toBe(3)
    // Premium allows three.
    expect(list!.props.adminCap).toBe(3)
    expect(list!.props.tier).toBe('premium')
  })

  it('passes an empty officials array when the query returns no data', async () => {
    mockServerClient('user-1', { id: TENANT_ID, name: 'Viadal', slug: 'viadal' }, { data: null })

    const result = await OfficialsPage({ params: PARAMS })

    const list = findByType(result, OfficialsList)
    expect(list!.props.officials).toEqual([])
  })

  it('bounds the read, asking for one row past the ceiling (PERF-06)', async () => {
    const fromMock = mockServerClient(
      'user-1',
      { id: TENANT_ID, name: 'Viadal', slug: 'viadal' },
      { data: [] }
    )

    await OfficialsPage({ params: PARAMS })

    const officialsBuilder = fromMock.mock.results.find(
      (r, i) => fromMock.mock.calls[i][0] === 'officials'
    )!.value
    // 501 rows requested for a 500 ceiling: the extra row is what makes a
    // breach detectable instead of a silent truncation of the roster.
    expectRangeCeiling(officialsBuilder, 500)
  })

  it('warns and truncates to the ceiling when the ceiling is breached', async () => {
    const overflow = Array.from({ length: 501 }, (_, i) => ({
      id: `off-${i}`,
      name: `Official ${i}`,
      invite_status: 'confirmed',
    }))
    mockServerClient(
      'user-1',
      { id: TENANT_ID, name: 'Viadal', slug: 'viadal' },
      { data: overflow }
    )

    const result = await OfficialsPage({ params: PARAMS })

    expectReadCeilingWarn(vi.mocked(logger.warn), {
      ceiling: 500,
      page: 'admin/officials',
      context: { tenantId: TENANT_ID },
    })
    const list = findByType(result, OfficialsList)
    expect(list!.props.officials).toHaveLength(500)
  })

  it('does not warn when the roster sits exactly on the ceiling', async () => {
    const atCeiling = Array.from({ length: 500 }, (_, i) => ({
      id: `off-${i}`,
      name: `Official ${i}`,
      invite_status: 'confirmed',
    }))
    mockServerClient(
      'user-1',
      { id: TENANT_ID, name: 'Viadal', slug: 'viadal' },
      { data: atCeiling }
    )

    const result = await OfficialsPage({ params: PARAMS })

    expect(logger.warn).not.toHaveBeenCalled()
    const list = findByType(result, OfficialsList)
    expect(list!.props.officials).toHaveLength(500)
  })
})
