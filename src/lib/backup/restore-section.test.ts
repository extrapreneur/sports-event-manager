import { describe, it, expect } from 'vitest'

import { RestorePreviewReport } from './restore-previews'
import {
  isReadyToRestore,
  parseSlotLabel,
  restoreBlockers,
  tablesToEmpty,
  workflowSourceInput,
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

describe('workflowSourceInput', () => {
  it('maps a weekly slot blob to its slot number', () => {
    expect(workflowSourceInput('weekly-slot-0.tar.gz')).toBe('0')
    expect(workflowSourceInput('weekly-slot-3.tar.gz')).toBe('3')
  })

  it('maps the undo point to pre-restore', () => {
    expect(workflowSourceInput('pre-restore.tar.gz')).toBe('pre-restore')
  })

  it('returns null for anything the workflow does not offer', () => {
    expect(workflowSourceInput(undefined)).toBeNull()
    expect(workflowSourceInput('weekly-slot-4.tar.gz')).toBeNull()
    expect(workflowSourceInput('pre-restore-pending.tar.gz')).toBeNull()
    expect(workflowSourceInput('20261216123315_pre-migration_2026-12-16.tar.gz')).toBeNull()
  })
})

describe('restoreBlockers', () => {
  it('finds nothing in a report the restore accepts', () => {
    expect(restoreBlockers(ready(), true)).toEqual([])
  })

  it('flags a report from before the current shape', () => {
    expect(restoreBlockers(ready({ source_etag: undefined }), true)).toEqual(['old-format'])
  })

  it('flags a tenant that no longer exists live', () => {
    expect(restoreBlockers(ready({ tenant_in_live: false }), true)).toEqual(['tenant-gone'])
  })

  it('flags a tenant the page could not find live, once', () => {
    expect(restoreBlockers(ready(), false)).toEqual(['tenant-gone'])
    expect(restoreBlockers(ready({ tenant_in_live: false }), false)).toEqual(['tenant-gone'])
  })

  it('flags tables the restore does not classify', () => {
    expect(restoreBlockers(ready({ tables_unclassified: 'new_table' }), true)).toEqual([
      'unclassified',
    ])
  })

  it('flags live columns the backup cannot fill', () => {
    expect(
      restoreBlockers(ready({ blocking: [{ table: 'events', columns: 'needed_a' }] }), true)
    ).toEqual(['blocking'])
  })

  it('flags a source the workflow cannot take', () => {
    expect(restoreBlockers(ready({ source: 'pre-restore-pending.tar.gz' }), true)).toEqual([
      'unknown-source',
    ])
  })

  it('lists every reason at once', () => {
    expect(
      restoreBlockers(
        ready({ tenant_in_live: false, blocking: [{ table: 'events', columns: 'needed_a' }] }),
        true
      )
    ).toEqual(['tenant-gone', 'blocking'])
  })
})

describe('isReadyToRestore', () => {
  it('is ready when the preview reads and nothing blocks', () => {
    expect(isReadyToRestore({ status: 'ok', report: ready() }, true)).toBe(true)
  })

  it('is not ready when there is no preview or it cannot be read', () => {
    expect(isReadyToRestore({ status: 'not-found' }, true)).toBe(false)
    expect(isReadyToRestore({ status: 'error' }, true)).toBe(false)
    expect(isReadyToRestore({ status: 'unconfigured' }, true)).toBe(false)
  })

  it('is not ready when the preview is in the old format', () => {
    expect(
      isReadyToRestore({ status: 'ok', report: ready({ source_etag: undefined }) }, true)
    ).toBe(false)
  })

  it('is not ready when something in the preview blocks the restore', () => {
    expect(
      isReadyToRestore(
        { status: 'ok', report: ready({ blocking: [{ table: 'events', columns: 'needed_a' }] }) },
        true
      )
    ).toBe(false)
  })

  it('is not ready when the live tenant is gone', () => {
    expect(isReadyToRestore({ status: 'ok', report: ready() }, false)).toBe(false)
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
