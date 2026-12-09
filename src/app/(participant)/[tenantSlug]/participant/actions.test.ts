import { describe, it, expect, vi, beforeEach } from 'vitest'

const cookieSet = vi.fn()
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ set: cookieSet, get: vi.fn() })),
}))
vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: vi.fn(),
}))
vi.mock('@/lib/auth/tenant', () => ({
  getCurrentUser: vi.fn(),
  getParticipantTenant: vi.fn(),
}))
vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`)
  }),
}))
vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock('@/lib/actions/action-error', () => ({
  translateActionError: vi.fn(async (key: string) => key),
}))

import { getCurrentUser, getParticipantTenant } from '@/lib/auth/tenant'
import { setSelectedParticipantEvent } from './actions'

const TENANT_ID = '11111111-1111-4111-8111-111111111111'
const EVENT_A = '22222222-2222-4222-8222-222222222222'
const EVENT_B = '33333333-3333-4333-8333-333333333333'
const OTHER_EVENT = '66666666-6666-4666-8666-666666666666'

function tenantWith(eventIds: string[]) {
  return {
    id: TENANT_ID,
    slug: 'viadal',
    entries: eventIds.map((eventId, i) => ({ participantId: `p-${i}`, eventId })),
  } as never
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getCurrentUser).mockResolvedValue({ id: 'user-1' } as never)
  vi.mocked(getParticipantTenant).mockResolvedValue(tenantWith([EVENT_A, EVENT_B]))
})

describe('setSelectedParticipantEvent', () => {
  it('redirects to /login without a session', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(null)
    await expect(
      setSelectedParticipantEvent({ tenantSlug: 'viadal', eventId: EVENT_A })
    ).rejects.toThrow('REDIRECT:/login')
    expect(cookieSet).not.toHaveBeenCalled()
  })

  it('rejects a malformed event id before any lookup', async () => {
    const result = await setSelectedParticipantEvent({ tenantSlug: 'viadal', eventId: 'nope' })
    expect(result).toEqual({ error: 'actionErrors.invalidRequest' })
    expect(getParticipantTenant).not.toHaveBeenCalled()
    expect(cookieSet).not.toHaveBeenCalled()
  })

  it('refuses a caller with no participant access to the tenant', async () => {
    vi.mocked(getParticipantTenant).mockResolvedValue(null)
    const result = await setSelectedParticipantEvent({ tenantSlug: 'viadal', eventId: EVENT_A })
    expect(result).toEqual({ error: 'actionErrors.notAuthorized' })
    expect(cookieSet).not.toHaveBeenCalled()
  })

  it('refuses an event the caller is not entered in', async () => {
    const result = await setSelectedParticipantEvent({ tenantSlug: 'viadal', eventId: OTHER_EVENT })
    expect(result).toEqual({ error: 'actionErrors.notAuthorized' })
    expect(cookieSet).not.toHaveBeenCalled()
  })

  it('stores an event the caller is entered in, scoped to the tenant participant paths', async () => {
    const result = await setSelectedParticipantEvent({ tenantSlug: 'viadal', eventId: EVENT_B })
    expect(result).toEqual({})
    expect(cookieSet).toHaveBeenCalledWith(
      'participant_event',
      EVENT_B,
      expect.objectContaining({ path: '/viadal/participant', httpOnly: true, sameSite: 'lax' })
    )
  })
})
