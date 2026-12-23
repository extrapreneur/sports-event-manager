import type React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import SystemBackupsPage from './page'
import { requireSystemAdmin } from '@/lib/auth/tenant'
import { listWeeklySlots, readRestoreSlot } from '@/lib/backup/list-slots'
import {
  listRestorePreviews,
  readRestorePreview,
  RestorePreviewReport,
} from '@/lib/backup/restore-previews'
import { notFound } from 'next/navigation'

vi.mock('@/lib/auth/tenant', () => ({
  requireSystemAdmin: vi.fn(),
}))

vi.mock('@/lib/backup/list-slots', () => ({
  listWeeklySlots: vi.fn(),
  readRestoreSlot: vi.fn(),
}))

// Partial: isReadyToRestore needs the real needsNewPreview and schema.
vi.mock('@/lib/backup/restore-previews', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/backup/restore-previews')>()),
  listRestorePreviews: vi.fn(),
  readRestorePreview: vi.fn(),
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
  rows?: { tenantId: string; name: string; previewed: string | null; ready: boolean }[]
}

/** A report the restore accepts, as in restore-section.test.ts. */
function report(tenantId: string, overrides: Record<string, unknown> = {}) {
  return RestorePreviewReport.parse({
    tenant_id: tenantId,
    tenant_in_live: true,
    generated_at: '2026-11-24T14:00:00Z',
    slot: '3 (ISO week 47, captured 2026-11-23T09:12:00Z)',
    source: 'weekly-slot-3.tar.gz',
    source_etag: '0x8DE1A2B3C4D5E6F',
    preview_run_id: '12345678901',
    preview_run_attempt: '1',
    tables_new_in_live: '',
    tables: [],
    missing_users: [],
    access: {
      regain: [],
      lose: [],
      role_changes: [],
      event_regain: [],
      event_lose: [],
      participant_event_regain: [],
      participant_event_lose: [],
    },
    claim_conflicts_returning: 0,
    blocking: [],
    files: [],
    ...overrides,
  })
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
  etag: null,
})

beforeEach(() => {
  vi.clearAllMocks()
  // Only Date: faking timers too stalls the translation loader the page awaits.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.mocked(requireSystemAdmin).mockResolvedValue({ user: { id: 'user-1' } } as never)
  vi.mocked(listRestorePreviews).mockResolvedValue({ status: 'ok', previews: [] })
  vi.mocked(readRestorePreview).mockResolvedValue({ status: 'not-found' })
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
          ready: false,
        },
        { tenantId: TENANTS[1].id, name: 'Viadal', previewed: null, ready: false },
      ])
    })

    describe('ready to restore (N98)', () => {
      const previewFor = (tenantId: string) => ({
        tenantId,
        generatedAt: new Date('2026-11-24T14:00:00Z'),
        slot: '3',
        isoWeek: 47,
      })

      // Slot 3 still holds the archive report() saw.
      beforeEach(() => {
        vi.mocked(listWeeklySlots).mockResolvedValue({
          status: 'ok',
          slots: [
            {
              ...slot('weekly-slot-3.tar.gz', '2026-11-23T09:12:00Z', 47),
              etag: '0x8DE1A2B3C4D5E6F',
            },
          ],
        })
      })

      it('marks a tenant whose preview the restore would accept', async () => {
        vi.mocked(listRestorePreviews).mockResolvedValue({
          status: 'ok',
          previews: [previewFor(TENANTS[0].id)],
        })
        vi.mocked(readRestorePreview).mockResolvedValue({
          status: 'ok',
          report: report(TENANTS[0].id),
        })

        const card = findByTitle(await SystemBackupsPage(), 'Restore previews')

        expect(card?.rows?.map((r) => r.ready)).toEqual([true, false])
      })

      it('does not mark a blocked, old-format or unreadable preview', async () => {
        vi.mocked(listRestorePreviews).mockResolvedValue({
          status: 'ok',
          previews: [previewFor(TENANTS[0].id), previewFor(TENANTS[1].id)],
        })
        vi.mocked(readRestorePreview).mockImplementation(async (tenantId) =>
          tenantId === TENANTS[0].id
            ? {
                status: 'ok',
                report: report(tenantId, { blocking: [{ table: 'events', columns: 'needed_a' }] }),
              }
            : { status: 'error' }
        )

        const card = findByTitle(await SystemBackupsPage(), 'Restore previews')
        expect(card?.rows?.map((r) => r.ready)).toEqual([false, false])

        vi.mocked(readRestorePreview).mockResolvedValue({
          status: 'ok',
          report: report(TENANTS[0].id, { source_etag: undefined }),
        })
        const again = findByTitle(await SystemBackupsPage(), 'Restore previews')
        expect(again?.rows?.[0].ready).toBe(false)
      })

      it('does not mark a preview whose slot has changed or cannot be checked', async () => {
        vi.mocked(listRestorePreviews).mockResolvedValue({
          status: 'ok',
          previews: [previewFor(TENANTS[0].id)],
        })
        vi.mocked(readRestorePreview).mockResolvedValue({
          status: 'ok',
          report: report(TENANTS[0].id),
        })

        vi.mocked(listWeeklySlots).mockResolvedValue({
          status: 'ok',
          slots: [
            {
              ...slot('weekly-slot-3.tar.gz', '2026-11-30T09:12:00Z', 48),
              etag: '0x8DE99999999999',
            },
          ],
        })
        const changed = findByTitle(await SystemBackupsPage(), 'Restore previews')
        expect(changed?.rows?.[0].ready).toBe(false)

        vi.mocked(listWeeklySlots).mockResolvedValue({ status: 'error' })
        const unchecked = findByTitle(await SystemBackupsPage(), 'Restore previews')
        expect(unchecked?.rows?.[0].ready).toBe(false)
      })

      it('reads only the tenants that have a preview', async () => {
        vi.mocked(listRestorePreviews).mockResolvedValue({
          status: 'ok',
          previews: [previewFor(TENANTS[0].id)],
        })

        await SystemBackupsPage()

        expect(readRestorePreview).toHaveBeenCalledTimes(1)
        expect(readRestorePreview).toHaveBeenCalledWith(TENANTS[0].id)
      })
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
        slot: {
          tenantId: TENANTS[1].id,
          capturedAt: new Date('2026-12-21T09:30:00Z'),
          etag: null,
        },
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
        slot: { tenantId, capturedAt: new Date('2026-12-21T09:30:00Z'), etag: null },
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
