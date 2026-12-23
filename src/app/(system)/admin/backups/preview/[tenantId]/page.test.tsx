import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import RestorePreviewPage from './page'
import { requireSystemAdmin } from '@/lib/auth/tenant'
import { readRestorePreview, RestorePreviewReport } from '@/lib/backup/restore-previews'
import { notFound } from 'next/navigation'
import { resolveAccessNames } from '@/lib/backup/access-names'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { listWeeklySlots, readRestoreSlot } from '@/lib/backup/list-slots'

const TENANT = '354fbfd8-e8ea-4853-a3cd-88ecda3aa154'

vi.mock('@/lib/auth/tenant', () => ({ requireSystemAdmin: vi.fn() }))

const USER_NAMED = '11111111-1111-4111-8111-111111111111'
const USER_GONE = '22222222-2222-4222-8222-222222222222'
const EVENT = '44444444-4444-4444-8444-444444444444'

vi.mock('@/lib/backup/access-names', () => ({
  resolveAccessNames: vi.fn(async () => ({
    users: new Map([['11111111-1111-4111-8111-111111111111', 'Anna Andersson']]),
    events: new Map([['44444444-4444-4444-8444-444444444444', 'Viadal 2027']]),
    failed: false,
  })),
}))

vi.mock('@/lib/backup/restore-previews', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/backup/restore-previews')>()),
  readRestorePreview: vi.fn(),
}))

vi.mock('@/lib/backup/list-slots', () => ({
  listWeeklySlots: vi.fn(),
  readRestoreSlot: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: vi.fn(async () => ({
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: { name: 'Micke testar' } }) }),
      }),
    }),
  })),
}))

vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
}))

// The shape diff-tenant.sh writes, from the first real run (micke-testar, slot 3).
const report = RestorePreviewReport.parse({
  tenant_id: TENANT,
  tenant_in_live: true,
  generated_at: '2026-11-24T13:57:12Z',
  slot: '3 (ISO week 47, captured 2026-11-22T11:38:32Z)',
  tables_new_in_live: 'admin_guide_dismissals',
  tables_out_of_scope: 'push_subscriptions rate_limit_hits user_ice_contacts user_preferences',
  inbound_foreign_keys: '',
  tables: [
    {
      table: 'announcements',
      backup_rows: 1,
      live_rows: 2,
      would_add: 0,
      would_remove: 1,
      would_change: 0,
    },
    {
      table: 'assignments',
      backup_rows: 36,
      live_rows: 35,
      would_add: 1,
      would_remove: 0,
      would_change: 0,
    },
    {
      table: 'officials',
      backup_rows: 3,
      live_rows: 3,
      would_add: 0,
      would_remove: 0,
      would_change: 1,
      changed_columns: { name: 1 },
    },
    {
      table: 'sms_queue',
      log_or_queue: true,
      backup_rows: 0,
      live_rows: 2,
      would_add: 0,
      would_remove: 2,
      would_change: 0,
    },
    {
      table: 'events',
      backup_rows: 1,
      live_rows: 1,
      would_add: 0,
      would_remove: 0,
      would_change: 0,
    },
  ],
  missing_users: [],
})

const params = Promise.resolve({ tenantId: TENANT })

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(requireSystemAdmin).mockResolvedValue({ user: { id: 'user-1' } } as never)
  vi.mocked(readRestorePreview).mockResolvedValue({ status: 'ok', report })
  // N98: slot 2 still holds the archive the ready report below saw.
  vi.mocked(listWeeklySlots).mockResolvedValue({
    status: 'ok',
    slots: [
      {
        name: 'weekly-slot-2.tar.gz',
        capturedAt: new Date('2026-12-13T09:12:00Z'),
        isoWeek: 50,
        etag: '0x8DE1A2B3C4D5E6F',
      },
    ],
  })
  vi.mocked(readRestoreSlot).mockResolvedValue({ status: 'ok', slot: null })
})

describe('RestorePreviewPage', () => {
  it('calls notFound and reads nothing when the caller is not a system admin', async () => {
    vi.mocked(requireSystemAdmin).mockResolvedValue({ error: {} } as never)

    await expect(RestorePreviewPage({ params })).rejects.toThrow('NEXT_NOT_FOUND')
    expect(readRestorePreview).not.toHaveBeenCalled()
  })

  it('is notFound when the tenant has no preview', async () => {
    vi.mocked(readRestorePreview).mockResolvedValue({ status: 'not-found' })

    await expect(RestorePreviewPage({ params })).rejects.toThrow('NEXT_NOT_FOUND')
    expect(notFound).toHaveBeenCalled()
  })

  it('lists the tables a restore would change, with their counts and columns', async () => {
    render(await RestorePreviewPage({ params }))

    expect(screen.getByRole('heading', { name: 'Restore preview: Micke testar' })).toBeTruthy()
    const changedCard = screen.getByRole('heading', {
      name: '3 tables would change',
    }).parentElement!
    const items = within(changedCard)
      .getAllByRole('listitem')
      .map((li) => li.textContent)
    expect(items).toHaveLength(3)
    expect(items[0]).toContain('announcements')
    expect(items[0]).toContain('−1')
    expect(items.find((i) => i?.startsWith('officials'))).toContain('name (1)')
    expect(items.some((i) => i?.startsWith('sms_queue'))).toBe(false)
    expect(screen.getByText('1 table unchanged')).toBeTruthy()
  })

  it('shows keep-live tables apart, as kept rather than changed', async () => {
    render(await RestorePreviewPage({ params }))

    // sms_queue is marked the pre-2026-11-24 way (log_or_queue), as in the
    // report already stored in prod.
    const keptCard = screen.getByRole('heading', { name: '1 table kept as in live' }).parentElement!
    expect(within(keptCard).getByText('sms_queue')).toBeTruthy()
    expect(within(keptCard).getByText(/never restored/)).toBeTruthy()
  })

  it('warns about tables created since the backup and unclassified ones', async () => {
    vi.mocked(readRestorePreview).mockResolvedValue({
      status: 'ok',
      report: { ...report, tables_unclassified: ['new_event_log'] },
    })

    render(await RestorePreviewPage({ params }))

    expect(screen.getByText(/Tables created since the backup.*admin_guide_dismissals/)).toBeTruthy()
    expect(screen.getByText(/Not classified for restore: new_event_log/)).toBeTruthy()
  })

  it('says so when the tenant was deleted after the backup', async () => {
    vi.mocked(readRestorePreview).mockResolvedValue({
      status: 'ok',
      report: { ...report, tenant_in_live: false },
    })

    render(await RestorePreviewPage({ params }))

    expect(screen.getByText(/no longer exists in live prod/)).toBeTruthy()
  })

  it('shows an error instead of a report it could not read', async () => {
    vi.mocked(readRestorePreview).mockResolvedValue({ status: 'error' })

    render(await RestorePreviewPage({ params }))

    expect(screen.getByText(/could not be read/)).toBeTruthy()
  })

  describe('restore section', () => {
    /** The current report shape: what the restore workflow accepts. */
    const ready = {
      ...report,
      slot: '2 (ISO week 50, captured 2026-12-13T09:12:00Z)',
      source: 'weekly-slot-2.tar.gz',
      source_etag: '0x8DE1A2B3C4D5E6F',
      preview_run_id: '12345678901',
      preview_run_attempt: '1',
      tables_new_in_live: ['admin_guide_dismissals', 'task_items'],
      new_in_live_fingerprints: { task_items: 'aa' },
      access: {
        regain: [USER_NAMED, USER_GONE],
        lose: [],
        role_changes: [],
        event_regain: [{ user_id: USER_NAMED, event_id: EVENT }],
        event_lose: [],
        participant_event_regain: null,
        participant_event_lose: [],
      },
      claim_conflicts_returning: 2,
      blocking: [],
      files: [{ bucket: 'avatars', referenced: 3, missing_live: 1, missing_from_archive: 0 }],
      archive_has_files: true,
    }

    it('only asks for a new preview when the stored one is from an older version', async () => {
      render(await RestorePreviewPage({ params }))

      expect(screen.getByText(/from an older version/)).toBeTruthy()
      expect(screen.getByRole('link', { name: /Run a new preview/ })).toBeTruthy()
      expect(screen.queryByRole('link', { name: /Open the restore workflow/ })).toBeNull()
    })

    it('refuses when live has columns the backup cannot fill', async () => {
      vi.mocked(readRestorePreview).mockResolvedValue({
        status: 'ok',
        report: { ...ready, blocking: [{ table: 'events', columns: ['needed_a'] }] },
      })

      render(await RestorePreviewPage({ params }))

      expect(screen.getByText(/cannot fill: events\.needed_a/)).toBeTruthy()
      expect(screen.queryByRole('link', { name: /Open the restore workflow/ })).toBeNull()
    })

    // N98: the restore refuses a slot replaced since the preview; so does the page.
    it('asks for a new preview when the slot has changed since', async () => {
      vi.mocked(readRestorePreview).mockResolvedValue({ status: 'ok', report: ready })
      vi.mocked(listWeeklySlots).mockResolvedValue({
        status: 'ok',
        slots: [
          {
            name: 'weekly-slot-2.tar.gz',
            capturedAt: new Date('2026-12-20T09:12:00Z'),
            isoWeek: 51,
            etag: '0x8DE99999999999',
          },
        ],
      })

      render(await RestorePreviewPage({ params }))

      expect(screen.getByText(/backup in slot 2 has changed since this preview/)).toBeTruthy()
      expect(screen.getByRole('link', { name: /Run a new preview/ })).toBeTruthy()
      expect(screen.queryByRole('link', { name: /Open the restore workflow/ })).toBeNull()
    })

    it('after a restore, gives the reason and still shows what the file step did', async () => {
      vi.mocked(readRestorePreview).mockResolvedValue({
        status: 'ok',
        report: {
          ...ready,
          made_by_restore: true,
          files_restore: {
            uploaded: 5,
            already_live: 2,
            skipped_gdpr: 0,
            missing_from_backup: 1,
            failed: 0,
          },
        },
      })

      render(await RestorePreviewPage({ params }))

      expect(screen.getByText(/A restore was made from this preview/)).toBeTruthy()
      expect(
        screen.getByText('Last restore: 5 files uploaded, 0 failed, 1 not in the backup.')
      ).toBeTruthy()
      expect(screen.queryByRole('link', { name: /Open the restore workflow/ })).toBeNull()
    })

    it('does not offer the restore when the slots cannot be listed', async () => {
      vi.mocked(readRestorePreview).mockResolvedValue({ status: 'ok', report: ready })
      vi.mocked(listWeeklySlots).mockResolvedValue({ status: 'error' })

      render(await RestorePreviewPage({ params }))

      expect(
        screen.getByText(/The backups could not be listed, so this page cannot check/)
      ).toBeTruthy()
      expect(screen.queryByRole('link', { name: /Run a new preview/ })).toBeNull()
      expect(screen.queryByRole('link', { name: /Open the restore workflow/ })).toBeNull()
    })

    it('still links to a new preview when another reason comes with the unreadable list', async () => {
      vi.mocked(readRestorePreview).mockResolvedValue({
        status: 'ok',
        report: { ...ready, tenant_in_live: false },
      })
      vi.mocked(listWeeklySlots).mockResolvedValue({ status: 'error' })

      render(await RestorePreviewPage({ params }))

      expect(
        screen.getByText(/The backups could not be listed, so this page cannot check/)
      ).toBeTruthy()
      expect(screen.getByText(/The restore only writes back a tenant/)).toBeTruthy()
      expect(screen.getByRole('link', { name: /Run a new preview/ })).toBeTruthy()
      expect(screen.queryByRole('link', { name: /Open the restore workflow/ })).toBeNull()
    })

    it('gives the workflow inputs and links to the restore workflow', async () => {
      vi.mocked(readRestorePreview).mockResolvedValue({ status: 'ok', report: ready })

      render(await RestorePreviewPage({ params }))

      expect(screen.getByText(/for slot 2, week 50, taken Dec 13, 09:12 UTC/)).toBeTruthy()
      expect(screen.getByText('slot').nextSibling?.textContent).toBe('2')
      expect(screen.getByText('tenant_id').nextSibling?.textContent).toBe(TENANT)
      expect(screen.getByText('tenant_name').nextSibling?.textContent).toBe('Micke testar')
      expect(
        screen.getByRole('link', { name: /Open the restore workflow/ }).getAttribute('href')
      ).toMatch(/actions\/workflows\/restore-tenant\.yml$/)
    })

    it('counts access changes in three rows, like the tables card', async () => {
      vi.mocked(readRestorePreview).mockResolvedValue({ status: 'ok', report: ready })

      render(await RestorePreviewPage({ params }))

      const rows = within(screen.getByRole('heading', { name: '3 access changes' }).parentElement!)
        .getAllByRole('listitem')
        .map((li) => li.textContent)
      expect(rows).toEqual([
        'tenant accesspeople who get access back +2people who lose access −0people whose role changes ~0',
        'event access (officials)people who get access back +1people who lose access −0',
        'event access (participants)+?people who lose access −0',
      ])
    })

    it('titles the access card with the number of changes, like the tables card', async () => {
      const none = {
        ...ready,
        access: {
          ...ready.access!,
          regain: [],
          lose: [],
          role_changes: [],
          event_regain: [],
          event_lose: [],
          participant_event_regain: [],
          participant_event_lose: [],
        },
      }
      vi.mocked(readRestorePreview).mockResolvedValue({ status: 'ok', report: none })

      render(await RestorePreviewPage({ params }))

      expect(screen.getByRole('heading', { name: 'No access changes' })).toBeTruthy()
      expect(screen.queryByText(/Who gains or loses access/)).toBeNull()
    })

    it('lists the changes by name, folded, at the end of the restore section', async () => {
      vi.mocked(readRestorePreview).mockResolvedValue({ status: 'ok', report: ready })

      render(await RestorePreviewPage({ params }))

      const summary = screen.getByText('Who gains or loses access (3)')
      const details = summary.closest('details')!
      expect(details.open).toBe(false)
      expect(summary.textContent).toContain('Use this list after the restore: add back anyone')
      expect(
        within(details)
          .getAllByRole('listitem')
          .map((li) => li.textContent)
      ).toEqual([
        'Anna Anderssongets access back',
        'No name in live (id 22222222)gets access back',
        'Anna Anderssongets Viadal 2027 back',
      ])
      const link = screen.getByRole('link', { name: /Open the restore workflow/ })
      expect(link.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it('leaves the preview part above the restore section unchanged', async () => {
      vi.mocked(readRestorePreview).mockResolvedValue({ status: 'ok', report: ready })

      render(await RestorePreviewPage({ params }))

      const tables = screen.getByRole('heading', { name: '3 tables would change' })
      const access = screen.getByRole('heading', { name: '3 access changes' })
      const restore = screen.getByRole('heading', { name: 'Restore this tenant' })
      expect(
        tables.compareDocumentPosition(restore) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      expect(tables.parentElement!.contains(access)).toBe(false)
      expect(restore.parentElement!.contains(access)).toBe(true)
    })

    it('blocks the restore when the tenant is gone from live, even if the report says otherwise', async () => {
      vi.mocked(readRestorePreview).mockResolvedValue({ status: 'ok', report: ready })
      vi.mocked(createSupabaseServerClient).mockResolvedValueOnce({
        from: () => ({
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
          }),
        }),
      } as never)

      render(await RestorePreviewPage({ params }))

      expect(screen.getByText(/The tenant no longer exists in live prod/)).toBeTruthy()
      expect(screen.queryByRole('link', { name: /Open the restore workflow/ })).toBeNull()
    })

    it('looks up names for every id the access lists hold, in a fixed order', async () => {
      const U = (n: number) => `aaaaaaaa-0000-4000-8000-00000000000${n}`
      const E = (n: number) => `bbbbbbbb-0000-4000-8000-00000000000${n}`
      vi.mocked(readRestorePreview).mockResolvedValue({
        status: 'ok',
        report: {
          ...ready,
          access: {
            regain: [U(1), U(2)],
            lose: [U(3)],
            role_changes: [{ user_id: U(4), backup_roles: ['official'], live_roles: [] }],
            event_regain: [{ user_id: U(5), event_id: E(1) }],
            event_lose: [{ user_id: U(6), event_id: E(2) }],
            participant_event_regain: [{ user_id: U(7), event_id: E(3) }],
            participant_event_lose: [{ user_id: U(8), event_id: E(4) }],
          },
        },
      })

      render(await RestorePreviewPage({ params }))

      // accessIds does not dedupe: ids come out in list order.
      expect(resolveAccessNames).toHaveBeenCalledWith(
        TENANT,
        [U(1), U(2), U(3), U(4), U(5), U(6), U(7), U(8)],
        [E(1), E(2), E(3), E(4)]
      )
    })

    it('says which tables will be emptied, leaving keep-live tables out', async () => {
      vi.mocked(readRestorePreview).mockResolvedValue({ status: 'ok', report: ready })

      render(await RestorePreviewPage({ params }))

      expect(screen.getByText(/will be emptied for this tenant: task_items\.$/)).toBeTruthy()
      expect(screen.getByText('2 claim conflicts come back as pending.')).toBeTruthy()
      expect(screen.getByText('avatars: 1 of 3 files is missing live.')).toBeTruthy()
    })
  })
})
