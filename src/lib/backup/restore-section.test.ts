import { describe, it, expect } from 'vitest'

import { RestorePreviewReport } from './restore-previews'
import {
  isReadyToRestore,
  parseSlotLabel,
  restoreBlockers,
  type SlotListings,
  tablesToEmpty,
  workflowSlotInput,
} from './restore-section'

const TENANT = '354fbfd8-e8ea-4853-a3cd-88ecda3aa154'

/** A report the restore accepts: every field the write needs, nothing blocking. */
function ready(overrides: Record<string, unknown> = {}) {
  return RestorePreviewReport.parse({
    tenant_id: TENANT,
    tenant_in_live: true,
    generated_at: '2026-12-21T09:00:00Z',
    slot: '2 (ISO week 50, captured 2026-12-13T09:12:00Z)',
    source: 'weekly-slot-2.tar.gz',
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

/** The weekly slot ready() was previewed from, by default with the ETag it saw. */
function listings({ etag = '0x8DE1A2B3C4D5E6F' }: { etag?: string | null } = {}): SlotListings {
  return {
    weekly: {
      status: 'ok',
      slots: [
        {
          name: 'weekly-slot-2.tar.gz',
          capturedAt: new Date('2026-12-13T09:12:00Z'),
          isoWeek: 50,
          etag,
        },
      ],
    },
    undo: { status: 'ok', slot: null },
  }
}

const LISTINGS = listings()

describe('workflowSlotInput', () => {
  it('maps a weekly slot blob to its slot number', () => {
    expect(workflowSlotInput('weekly-slot-0.tar.gz')).toBe('0')
    expect(workflowSlotInput('weekly-slot-3.tar.gz')).toBe('3')
  })

  it('maps the undo point to pre-restore', () => {
    expect(workflowSlotInput('pre-restore.tar.gz')).toBe('pre-restore')
  })

  it('returns null for anything the workflow does not offer', () => {
    expect(workflowSlotInput(undefined)).toBeNull()
    expect(workflowSlotInput('weekly-slot-4.tar.gz')).toBeNull()
    expect(workflowSlotInput('pre-restore-pending.tar.gz')).toBeNull()
    expect(workflowSlotInput('20261216123315_pre-migration_2026-12-16.tar.gz')).toBeNull()
  })
})

describe('restoreBlockers', () => {
  it('finds nothing in a report the restore accepts', () => {
    expect(restoreBlockers(ready(), true, LISTINGS)).toEqual([])
  })

  it('flags a report from before the current shape', () => {
    expect(restoreBlockers(ready({ source_etag: undefined }), true, LISTINGS)).toEqual([
      'old-format',
    ])
  })

  it('needs a new preview when the preview run is missing (N95)', () => {
    expect(restoreBlockers(ready({ preview_run_id: undefined }), true, LISTINGS)).toEqual([
      'old-format',
    ])
  })

  it('says only that a restore was made from a re-diff report (N95)', () => {
    // As the restore's re-diff stores it: no preview run, made_by_restore set.
    const after = ready({
      preview_run_id: undefined,
      preview_run_attempt: undefined,
      made_by_restore: true,
      tenant_in_live: false,
    })
    expect(restoreBlockers(after, true, LISTINGS)).toEqual(['after-restore'])
    expect(isReadyToRestore({ status: 'ok', report: after }, true, LISTINGS)).toBe(false)
  })

  it('flags a tenant that no longer exists live', () => {
    expect(restoreBlockers(ready({ tenant_in_live: false }), true, LISTINGS)).toEqual([
      'tenant-gone',
    ])
  })

  it('flags a tenant the page could not find live, once', () => {
    expect(restoreBlockers(ready(), false, LISTINGS)).toEqual(['tenant-gone'])
    expect(restoreBlockers(ready({ tenant_in_live: false }), false, LISTINGS)).toEqual([
      'tenant-gone',
    ])
  })

  it('flags tables the restore does not classify', () => {
    expect(restoreBlockers(ready({ tables_unclassified: 'new_table' }), true, LISTINGS)).toEqual([
      'unclassified',
    ])
  })

  it('flags live columns the backup cannot fill', () => {
    expect(
      restoreBlockers(
        ready({ blocking: [{ table: 'events', columns: 'needed_a' }] }),
        true,
        LISTINGS
      )
    ).toEqual(['blocking'])
  })

  it('flags a source the workflow cannot take', () => {
    expect(
      restoreBlockers(ready({ source: 'pre-restore-pending.tar.gz' }), true, LISTINGS)
    ).toEqual(['unknown-source'])
  })

  it('lists every reason at once', () => {
    expect(
      restoreBlockers(
        ready({ tenant_in_live: false, blocking: [{ table: 'events', columns: 'needed_a' }] }),
        true,
        LISTINGS
      )
    ).toEqual(['tenant-gone', 'blocking'])
  })
  // N98: the restore refuses when the slot's archive changed since the preview.
  describe('slot ETag', () => {
    it('flags a slot the weekly backup has replaced since the preview', () => {
      expect(restoreBlockers(ready(), true, listings({ etag: '0x8DE99999999999' }))).toEqual([
        'slot-changed',
      ])
    })

    it('flags a slot that is gone or has no ETag', () => {
      expect(restoreBlockers(ready(), true, listings({ etag: null }))).toEqual(['slot-changed'])
      expect(
        restoreBlockers(ready(), true, { ...LISTINGS, weekly: { status: 'ok', slots: [] } })
      ).toEqual(['slot-changed'])
    })

    it('flags a slot it could not check when the listing fails or is not set up', () => {
      for (const status of ['error', 'unconfigured'] as const) {
        expect(restoreBlockers(ready(), true, { ...LISTINGS, weekly: { status } })).toEqual([
          'slot-unchecked',
        ])
      }
    })

    it('does not let a failed undo listing affect a weekly source', () => {
      expect(restoreBlockers(ready(), true, { ...LISTINGS, undo: { status: 'error' } })).toEqual([])
    })

    it('checks the undo point against the pre-restore listing', () => {
      const report = ready({ source: 'pre-restore.tar.gz', source_etag: '0x8DE21AAAAAAAAAA' })
      const undo = (etag: string | null) => ({
        ...LISTINGS,
        undo: {
          status: 'ok' as const,
          slot: { tenantId: TENANT, capturedAt: new Date('2026-12-21T09:30:00Z'), etag },
        },
      })
      expect(restoreBlockers(report, true, undo('0x8DE21AAAAAAAAAA'))).toEqual([])
      expect(restoreBlockers(report, true, undo('0x8DE21BBBBBBBBBB'))).toEqual(['slot-changed'])
      expect(
        restoreBlockers(report, true, { ...LISTINGS, undo: { status: 'ok', slot: null } })
      ).toEqual(['slot-changed'])
      expect(restoreBlockers(report, true, { ...LISTINGS, undo: { status: 'error' } })).toEqual([
        'slot-unchecked',
      ])
      expect(
        restoreBlockers(report, true, { ...undo('0x8DE21AAAAAAAAAA'), weekly: { status: 'error' } })
      ).toEqual([])
    })

    it('does not check a source the workflow cannot take', () => {
      expect(
        restoreBlockers(ready({ source: 'pre-restore-pending.tar.gz' }), true, {
          weekly: { status: 'error' },
          undo: { status: 'error' },
        })
      ).toEqual(['unknown-source'])
    })
  })
})

describe('isReadyToRestore', () => {
  it('is ready when the preview reads and nothing blocks', () => {
    expect(isReadyToRestore({ status: 'ok', report: ready() }, true, LISTINGS)).toBe(true)
  })

  it('is not ready when there is no preview or it cannot be read', () => {
    expect(isReadyToRestore({ status: 'not-found' }, true, LISTINGS)).toBe(false)
    expect(isReadyToRestore({ status: 'error' }, true, LISTINGS)).toBe(false)
    expect(isReadyToRestore({ status: 'unconfigured' }, true, LISTINGS)).toBe(false)
  })

  it('is not ready when the preview is in the old format', () => {
    expect(
      isReadyToRestore({ status: 'ok', report: ready({ source_etag: undefined }) }, true, LISTINGS)
    ).toBe(false)
  })

  it('is not ready when something in the preview blocks the restore', () => {
    expect(
      isReadyToRestore(
        { status: 'ok', report: ready({ blocking: [{ table: 'events', columns: 'needed_a' }] }) },
        true,
        LISTINGS
      )
    ).toBe(false)
  })

  it('is not ready when the slot has changed since the preview', () => {
    expect(
      isReadyToRestore(
        { status: 'ok', report: ready() },
        true,
        listings({ etag: '0x8DE99999999999' })
      )
    ).toBe(false)
  })

  it('is not ready when the live tenant is gone', () => {
    expect(isReadyToRestore({ status: 'ok', report: ready() }, false, LISTINGS)).toBe(false)
  })
})

describe('tablesToEmpty', () => {
  it('lists the restore tables the backup lacks, sorted', () => {
    const report = ready({
      tables_new_in_live: 'task_items admin_guide_dismissals task_item_ticks',
      // diff-tenant.sh fingerprints only restore tables: keep-live ones are skipped.
      new_in_live_fingerprints: { task_items: 'aa', task_item_ticks: 'bb' },
    })
    expect(tablesToEmpty(report)).toEqual(['task_item_ticks', 'task_items'])
  })

  it('is empty when every restore table exists in the backup', () => {
    expect(tablesToEmpty(ready({ tables_new_in_live: 'admin_guide_dismissals' }))).toEqual([])
  })
})

describe('parseSlotLabel', () => {
  it('reads slot, week and capture time from a weekly slot label', () => {
    expect(parseSlotLabel('2 (ISO week 50, captured 2026-12-13T09:12:00Z)')).toEqual({
      kind: 'weekly',
      slot: '2',
      week: '50',
      capturedAt: new Date('2026-12-13T09:12:00Z'),
    })
  })

  it('reads the capture time of the undo point', () => {
    expect(parseSlotLabel('pre-restore (captured 2026-12-21T08:30:00Z)')).toEqual({
      kind: 'undo',
      capturedAt: new Date('2026-12-21T08:30:00Z'),
    })
  })

  it('keeps an unknown week as null', () => {
    expect(parseSlotLabel('1 (ISO week ?, captured 2026-12-13T09:12:00Z)')).toMatchObject({
      kind: 'weekly',
      week: null,
    })
  })

  it('returns null for a label it cannot read, so the page shows it as written', () => {
    expect(parseSlotLabel('')).toBeNull()
    expect(parseSlotLabel('2 (ISO week 50, captured ?)')).toBeNull()
    expect(parseSlotLabel('something else')).toBeNull()
  })
})
