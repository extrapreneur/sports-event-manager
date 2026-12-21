import type React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import SystemBackupsPage from './page'
import { requireSystemAdmin } from '@/lib/auth/tenant'
import { listWeeklySlots, readRestoreSlot } from '@/lib/backup/list-slots'
import { listRestorePreviews } from '@/lib/backup/restore-previews'
import { notFound } from 'next/navigation'

vi.mock('@/lib/auth/tenant', () => ({
  requireSystemAdmin: vi.fn(),
}))

vi.mock('@/lib/backup/list-slots', () => ({
  listWeeklySlots: vi.fn(),
  readRestoreSlot: vi.fn(),
}))

vi.mock('@/lib/backup/restore-previews', () => ({
  listRestorePreviews: vi.fn(),
}))

const TENANTS = [
  { id: '354fbfd8-e8ea-4853-a3cd-88ecda3aa154', name: 'Micke testar' },
  { id: '27814a31-6bc9-47a4-98b2-eee538c7a7d0', name: 'Viadal' },
]
vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: vi.fn(async () => ({
    from: () => ({
      select: () => ({ order: () => ({ range: async () => ({ data: TENANTS, error: null }) }) }),
    }),
  })),
}))

vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
}))

type Fact = { label: string; value: string; tone?: string }
type CardProps = {
  title?: string
  status?: string
  facts?: Fact[]
  note?: string
  unavailable?: string
  rows?: { tenantId: string; name: string; previewed: string | null }[]
}

// Same approach as the health page test: read the props each card was given
// from the returned element tree instead of rendering it.
function findByTitle(node: unknown, title: string): CardProps | undefined {
  if (!node || typeof node !== 'object') return undefined
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByTitle(child, title)
      if (found) return found
    }
    return undefined
  }
  const el = node as React.ReactElement<CardProps & { children?: unknown }>
  if (el.props?.title === title) return el.props
  return findByTitle(el.props?.children, title)
}

const slot = (name: string, iso: string, isoWeek: number) => ({
  name,
  capturedAt: new Date(iso),
  isoWeek,
})

beforeEach(() => {
  vi.clearAllMocks()
  // Only Date: faking timers too stalls the translation loader the page awaits.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.mocked(requireSystemAdmin).mockResolvedValue({ user: { id: 'user-1' } } as never)
  vi.mocked(listRestorePreviews).mockResolvedValue({ status: 'ok', previews: [] })
  vi.mocked(listWeeklySlots).mockResolvedValue({ status: 'ok', slots: [] })
  vi.mocked(readRestoreSlot).mockResolvedValue({ status: 'ok', slot: null })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('SystemBackupsPage', () => {
  it('calls notFound and lists nothing when the caller is not a system admin', async () => {
    vi.mocked(requireSystemAdmin).mockResolvedValue({ error: {} } as never)

    await expect(SystemBackupsPage()).rejects.toThrow('NEXT_NOT_FOUND')

    expect(notFound).toHaveBeenCalled()
    expect(listWeeklySlots).not.toHaveBeenCalled()
  })

  it('names the missing weeks in the state the 2026-11 drill found', async () => {
    vi.setSystemTime(new Date('2026-11-24T12:00:00Z'))
    vi.mocked(listWeeklySlots).mockResolvedValue({
      status: 'ok',
      slots: [
        slot('weekly-slot-0.tar.gz', '2026-11-01T10:37:35Z', 44),
        slot('weekly-slot-3.tar.gz', '2026-11-22T11:38:40Z', 47),
      ],
    })

    const card = findByTitle(await SystemBackupsPage(), 'Last four weeks')

    expect(card?.status).toBe('error')
    const weeks = card?.facts?.filter((f) => f.label.startsWith('Week '))
    expect(weeks?.map((f) => [f.label, f.tone])).toEqual([
      ['Week 47, 2026', 'default'],
      ['Week 46, 2026', 'error'],
      ['Week 45, 2026', 'error'],
      ['Week 44, 2026', 'default'],
    ])
    expect(weeks?.[0].value).toBe('slot 3 · Nov 22, 11:38')
    expect(weeks?.[1].value).toBe('Missing')
    expect(card?.note).toMatch(/^2 of the last four weeks have no backup/)
  })

  it('is complete when all four weeks have a slot', async () => {
    vi.setSystemTime(new Date('2026-12-15T09:00:00Z'))
    vi.mocked(listWeeklySlots).mockResolvedValue({
      status: 'ok',
      slots: [
        slot('weekly-slot-0.tar.gz', '2026-11-29T10:30:00Z', 48),
        slot('weekly-slot-1.tar.gz', '2026-12-06T10:30:00Z', 49),
        slot('weekly-slot-2.tar.gz', '2026-12-13T10:30:00Z', 50),
        slot('weekly-slot-3.tar.gz', '2026-11-22T11:38:40Z', 47),
      ],
    })

    const result = await SystemBackupsPage()
    const card = findByTitle(result, 'Last four weeks')

    expect(card?.status).toBe('ok')
    expect(card?.facts?.every((f) => f.tone !== 'error')).toBe(true)
    expect(findByTitle(result, 'Older than four weeks')).toBeUndefined()
  })

  it('shows a slot left from before the rotation separately', async () => {
    vi.setSystemTime(new Date('2026-11-24T12:00:00Z'))
    vi.mocked(listWeeklySlots).mockResolvedValue({
      status: 'ok',
      slots: [
        slot('weekly-slot-3.tar.gz', '2026-11-22T11:38:40Z', 47),
        slot('weekly-slot-1.tar.gz', '2026-10-11T10:00:00Z', 41),
      ],
    })

    const older = findByTitle(await SystemBackupsPage(), 'Older than four weeks')

    expect(older?.facts?.map((f) => f.label)).toEqual(['Week 41, 2026'])
  })

  it('flags the newest backup as too old once a run has been missed', async () => {
    vi.setSystemTime(new Date('2026-12-01T09:00:00Z'))
    vi.mocked(listWeeklySlots).mockResolvedValue({
      status: 'ok',
      slots: [slot('weekly-slot-3.tar.gz', '2026-11-22T11:38:40Z', 47)],
    })

    const card = findByTitle(await SystemBackupsPage(), 'Last four weeks')

    expect(card?.facts?.[0]).toMatchObject({ label: 'Newest backup', tone: 'error' })
  })

  it.each([
    ['unconfigured', /Only production has weekly backups/],
    ['error', /could not be listed/],
  ] as const)('says why nothing is listed when the listing is %s', async (status, note) => {
    vi.mocked(listWeeklySlots).mockResolvedValue({ status })

    const card = findByTitle(await SystemBackupsPage(), 'Last four weeks')

    expect(card?.status).toBe('unknown')
    expect(card?.note).toMatch(note)
  })

  describe('restore previews (N25 step 2)', () => {
    it('shows every tenant, with its newest preview where there is one', async () => {
      vi.setSystemTime(new Date('2026-11-24T16:00:00Z'))
      vi.mocked(listRestorePreviews).mockResolvedValue({
        status: 'ok',
        previews: [
          {
            tenantId: TENANTS[0].id,
            generatedAt: new Date('2026-11-24T14:00:00Z'),
            slot: '3',
            isoWeek: 47,
          },
        ],
      })

      const card = findByTitle(await SystemBackupsPage(), 'Restore previews')

      expect(card?.unavailable).toBeUndefined()
      expect(card?.rows).toEqual([
        {
          tenantId: TENANTS[0].id,
          name: 'Micke testar',
          previewed: 'Previewed 2 hours ago · slot 3, week 47',
        },
        { tenantId: TENANTS[1].id, name: 'Viadal', previewed: null },
      ])
    })

    it('says so when previews are not configured, and still lists the slots', async () => {
      vi.mocked(listRestorePreviews).mockResolvedValue({ status: 'unconfigured' })

      const result = await SystemBackupsPage()

      expect(findByTitle(result, 'Restore previews')?.unavailable).toMatch(/Only production/)
      expect(findByTitle(result, 'Last four weeks')).toBeDefined()
    })

    it('keeps the restore card when the slots cannot be listed', async () => {
      vi.mocked(listWeeklySlots).mockResolvedValue({ status: 'error' })

      expect(findByTitle(await SystemBackupsPage(), 'Restoring a tenant')).toBeDefined()
    })
  })

  describe('restore card', () => {
    it('points at the previews and says there is no undo point yet', async () => {
      const card = findByTitle(await SystemBackupsPage(), 'Restoring a tenant')

      expect(card?.note).toMatch(/^To restore a tenant, open its preview/)
      expect(card?.facts).toEqual([{ label: 'Undo point', value: 'Empty: no restore yet' }])
    })

    it('names the tenant whose restore left the undo point', async () => {
      vi.mocked(readRestoreSlot).mockResolvedValue({
        status: 'ok',
        slot: { tenantId: TENANTS[1].id, capturedAt: new Date('2026-12-21T09:30:00Z') },
      })

      const card = findByTitle(await SystemBackupsPage(), 'Restoring a tenant')

      expect(card?.facts?.[0].value).toBe('Before the restore of Viadal, Dec 21, 09:30')
    })

    it.each([
      ['has no tenant id', null],
      ['names a tenant that is not in the list', '99999999-9999-4999-8999-999999999999'],
    ])('shows a question mark when the undo point %s', async (_label, tenantId) => {
      vi.mocked(readRestoreSlot).mockResolvedValue({
        status: 'ok',
        slot: { tenantId, capturedAt: new Date('2026-12-21T09:30:00Z') },
      })

      const card = findByTitle(await SystemBackupsPage(), 'Restoring a tenant')

      expect(card?.facts?.[0].value).toBe('Before the restore of ?, Dec 21, 09:30')
    })

    it('shows no undo point where none is configured, and an error when it cannot be read', async () => {
      vi.mocked(readRestoreSlot).mockResolvedValue({ status: 'unconfigured' })
      expect(findByTitle(await SystemBackupsPage(), 'Restoring a tenant')?.facts).toBeUndefined()

      vi.mocked(readRestoreSlot).mockResolvedValue({ status: 'error' })
      expect(findByTitle(await SystemBackupsPage(), 'Restoring a tenant')?.facts?.[0]).toEqual({
        label: 'Undo point',
        value: 'Could not be read',
        tone: 'error',
      })
    })
  })
})
