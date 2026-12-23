import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

import {
  listRestorePreviews,
  needsNewPreview,
  parsePreviewList,
  readRestorePreview,
} from './restore-previews'

vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), info: vi.fn() } }))

const TENANT = '354fbfd8-e8ea-4853-a3cd-88ecda3aa154'
const BASE = 'https://acct.blob.core.windows.net/restore-previews?sv=2024&sp=rl&sig=SECRET'

function blob(name: string, meta: Record<string, string> = {}) {
  const m = Object.entries(meta)
    .map(([k, v]) => `<${k}>${v}</${k}>`)
    .join('')
  return `<Blob><Name>${name}</Name><Properties><Last-Modified>Tue, 24 Nov 2026 13:58:00 GMT</Last-Modified></Properties><Metadata>${m}</Metadata></Blob>`
}
const listXml = (...blobs: string[]) =>
  `<?xml version="1.0"?><EnumerationResults><Blobs>${blobs.join('')}</Blobs></EnumerationResults>`

function report(overrides: Record<string, unknown> = {}) {
  return {
    tenant_id: TENANT,
    tenant_in_live: true,
    generated_at: '2026-11-24T13:57:12Z',
    slot: '3 (ISO week 47, captured 2026-11-22T11:38:32Z)',
    tables_new_in_live: 'admin_guide_dismissals',
    tables_out_of_scope: 'push_subscriptions rate_limit_hits',
    inbound_foreign_keys: '',
    tables: [
      {
        table: 'announcements',
        keep_live: false,
        backup_rows: 1,
        live_rows: 2,
        would_add: 0,
        would_remove: 1,
        would_change: 0,
        changed_columns: {},
        sample_add: [],
        sample_remove: ['a1'],
        sample_change: [],
        columns_only_in_backup: '',
        columns_only_in_live: 'new_col',
      },
    ],
    missing_users: [],
    ...overrides,
  }
}

const FINGERPRINT = '0123456789abcdef0123456789abcdef'
const USER_REGAIN = '11111111-1111-4111-8111-111111111111'
const USER_LOSE = '22222222-2222-4222-8222-222222222222'
const USER_ROLE = '33333333-3333-4333-8333-333333333333'
const EVENT_ID = '44444444-4444-4444-8444-444444444444'

/** A report as diff-tenant.sh writes it since N68b. */
function n68bReport(overrides: Record<string, unknown> = {}) {
  const base = report()
  return {
    ...base,
    slot: 'pre-restore (captured 2026-12-17T10:00:00Z)',
    source: 'pre-restore.tar.gz',
    source_etag: '0x8DE1A2B3C4D5E6F',
    archive_has_files: true,
    tables: [{ ...base.tables[0], live_fingerprint: FINGERPRINT }],
    access: {
      regain: [USER_REGAIN],
      lose: [USER_LOSE],
      role_changes: [
        { user_id: USER_ROLE, backup_roles: ['tenant_admin'], live_roles: ['official'] },
      ],
      event_regain: [{ user_id: USER_REGAIN, event_id: EVENT_ID }],
      event_lose: [{ user_id: USER_LOSE, event_id: EVENT_ID }],
      // Swapped users, so a mix-up with event_regain / event_lose shows.
      participant_event_regain: [{ user_id: USER_LOSE, event_id: EVENT_ID }],
      participant_event_lose: [{ user_id: USER_REGAIN, event_id: EVENT_ID }],
    },
    claim_conflicts_returning: 2,
    blocking: [{ table: 'events', columns: 'needed_a needed_b' }],
    files: [{ bucket: 'avatars', referenced: 3, missing_live: 1, missing_from_archive: 0 }],
    preview_run_id: '12345678901',
    preview_run_attempt: '1',
    ...overrides,
  }
}

beforeEach(() => {
  vi.stubEnv('RESTORE_PREVIEW_READ_URL', BASE)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('parsePreviewList', () => {
  it('reads tenant, slot, week and time from each preview blob, newest first', () => {
    const other = '27814a31-6bc9-47a4-98b2-eee538c7a7d0'
    const previews = parsePreviewList(
      listXml(
        blob(`preview-${other}.json`, {
          slot: '0',
          isoweek: '44',
          generatedat: '2026-11-02T10:00:00Z',
        }),
        blob(`preview-${TENANT}.json`, {
          slot: '3',
          isoweek: '47',
          generatedat: '2026-11-24T13:58:00Z',
        })
      )
    )

    expect(previews).toEqual([
      { tenantId: TENANT, slot: '3', isoWeek: 47, generatedAt: new Date('2026-11-24T13:58:00Z') },
      { tenantId: other, slot: '0', isoWeek: 44, generatedAt: new Date('2026-11-02T10:00:00Z') },
    ])
  })

  it('ignores blobs that are not previews', () => {
    expect(parsePreviewList(listXml(blob('notes.txt'), blob('preview-not-a-uuid.json')))).toEqual(
      []
    )
  })
})

describe('listRestorePreviews', () => {
  it('lists the container with metadata, keeping the SAS query', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(listXml()))
    vi.stubGlobal('fetch', fetchMock)

    expect(await listRestorePreviews()).toEqual({ status: 'ok', previews: [] })
    const url = new URL(fetchMock.mock.calls[0][0])
    expect(url.searchParams.get('sig')).toBe('SECRET')
    expect(url.searchParams.get('comp')).toBe('list')
    expect(url.searchParams.get('include')).toBe('metadata')
  })

  it('is unconfigured without the URL', async () => {
    vi.stubEnv('RESTORE_PREVIEW_READ_URL', '')
    expect(await listRestorePreviews()).toEqual({ status: 'unconfigured' })
  })

  it('reports a rejected token as an error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 403 })))
    expect(await listRestorePreviews()).toEqual({ status: 'error' })
  })
})

describe('readRestorePreview', () => {
  it("reads the tenant's blob from the container, keeping the SAS query", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(report()))
    vi.stubGlobal('fetch', fetchMock)

    const result = await readRestorePreview(TENANT)

    const url = new URL(fetchMock.mock.calls[0][0])
    expect(url.pathname).toBe(`/restore-previews/preview-${TENANT}.json`)
    expect(url.searchParams.get('sig')).toBe('SECRET')
    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.report.tables_new_in_live).toEqual(['admin_guide_dismissals'])
    expect(result.report.tables[0]).toMatchObject({
      table: 'announcements',
      would_remove: 1,
      columns_only_in_live: ['new_col'],
      columns_only_in_backup: [],
    })
    expect(result.report.inbound_foreign_keys).toEqual([])
    expect(result.report.tables_unclassified).toEqual([])
  })

  it('reads keep_live, and log_or_queue from reports written before the classification file', async () => {
    const tables = [
      { table: 'sms_queue', log_or_queue: true, backup_rows: 0 },
      { table: 'auth_events', keep_live: true, backup_rows: 0 },
      { table: 'events', backup_rows: 1 },
    ]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(report({ tables }))))

    const result = await readRestorePreview(TENANT)

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.report.tables.map((t) => [t.table, t.keep_live])).toEqual([
      ['sms_queue', true],
      ['auth_events', true],
      ['events', false],
    ])
  })

  it('parses a report written before N68b, and says it needs a new preview', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(report())))

    const result = await readRestorePreview(TENANT)

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.report.source).toBeUndefined()
    expect(result.report.access).toBeUndefined()
    expect(result.report.tables[0].live_fingerprint).toBeUndefined()
    expect(needsNewPreview(result.report)).toBe(true)
  })

  it('parses the N68b fields: source, fingerprints, access, claim conflicts, blocking, files', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(n68bReport())))

    const result = await readRestorePreview(TENANT)

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    const r = result.report
    expect(r.source).toBe('pre-restore.tar.gz')
    expect(r.archive_has_files).toBe(true)
    expect(r.tables[0].live_fingerprint).toBe(FINGERPRINT)
    expect(r.access).toEqual({
      regain: [USER_REGAIN],
      lose: [USER_LOSE],
      role_changes: [
        { user_id: USER_ROLE, backup_roles: ['tenant_admin'], live_roles: ['official'] },
      ],
      event_regain: [{ user_id: USER_REGAIN, event_id: EVENT_ID }],
      event_lose: [{ user_id: USER_LOSE, event_id: EVENT_ID }],
      participant_event_regain: [{ user_id: USER_LOSE, event_id: EVENT_ID }],
      participant_event_lose: [{ user_id: USER_REGAIN, event_id: EVENT_ID }],
    })
    expect(r.source_etag).toBe('0x8DE1A2B3C4D5E6F')
    expect(r.claim_conflicts_returning).toBe(2)
    expect(r.blocking).toEqual([{ table: 'events', columns: ['needed_a', 'needed_b'] }])
    expect(r.files).toEqual([
      { bucket: 'avatars', referenced: 3, missing_live: 1, missing_from_archive: 0 },
    ])
    expect(needsNewPreview(r)).toBe(false)
  })

  it('reads the optional files_restore counts (N68e), null when absent', async () => {
    const counts = {
      uploaded: 4,
      already_live: 2,
      skipped_gdpr: 1,
      missing_from_backup: 0,
      failed: 0,
    }
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json(n68bReport({ files_restore: counts })))
    )
    const withCounts = await readRestorePreview(TENANT)
    expect(withCounts.status).toBe('ok')
    if (withCounts.status !== 'ok') return
    expect(withCounts.report.files_restore).toEqual(counts)

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(n68bReport())))
    const without = await readRestorePreview(TENANT)
    expect(without.status).toBe('ok')
    if (without.status !== 'ok') return
    expect(without.report.files_restore).toBeNull()
    // A report without the block is still a usable preview.
    expect(needsNewPreview(without.report)).toBe(false)
  })

  it.each([
    'source',
    'access',
    'claim_conflicts_returning',
    'blocking',
    'files',
    'source_etag',
    'preview_run_id',
    'preview_run_attempt',
  ])('needs a new preview when %s is missing', async (field) => {
    const { [field]: _removed, ...without } = n68bReport() as Record<string, unknown>
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(without)))

    const result = await readRestorePreview(TENANT)

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(needsNewPreview(result.report)).toBe(true)
  })

  it.each(['event_regain', 'event_lose', 'participant_event_regain', 'participant_event_lose'])(
    'needs a new preview when access.%s is missing',
    async (field) => {
      const full = n68bReport()
      const fullAccess: Record<string, unknown> = full.access
      const { [field]: _removed, ...access } = fullAccess
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ...full, access })))

      const result = await readRestorePreview(TENANT)

      expect(result.status).toBe('ok')
      if (result.status !== 'ok') return
      expect(needsNewPreview(result.report)).toBe(true)
    }
  )

  it.each(['source', 'source_etag'])('needs a new preview when %s is empty', async (field) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(n68bReport({ [field]: '' }))))

    const result = await readRestorePreview(TENANT)

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(needsNewPreview(result.report)).toBe(true)
  })

  it.each([
    ['preview_run_id', ''],
    ['preview_run_id', '123abc'],
    ['preview_run_attempt', '1; rm'],
  ])('needs a new preview when %s is %j (N95: not digits)', async (field, value) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(n68bReport({ [field]: value }))))

    const result = await readRestorePreview(TENANT)

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(needsNewPreview(result.report)).toBe(true)
  })

  it('reads the preview run ids as text, also when stored as numbers (N95)', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json(n68bReport({ preview_run_id: 12345678901, preview_run_attempt: 2 }))
        )
    )

    const result = await readRestorePreview(TENANT)

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.report.preview_run_id).toBe('12345678901')
    expect(result.report.preview_run_attempt).toBe('2')
    expect(needsNewPreview(result.report)).toBe(false)
  })

  it('reads made_by_restore, false when absent (N95)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json(n68bReport({ made_by_restore: true })))
    )
    const marked = await readRestorePreview(TENANT)
    expect(marked.status).toBe('ok')
    if (marked.status !== 'ok') return
    expect(marked.report.made_by_restore).toBe(true)

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(n68bReport())))
    const plain = await readRestorePreview(TENANT)
    expect(plain.status).toBe('ok')
    if (plain.status !== 'ok') return
    expect(plain.report.made_by_restore).toBe(false)
  })

  it('keeps null event and participant access lists and does not need a new preview', async () => {
    const full = n68bReport()
    const nulls = n68bReport({
      access: {
        ...full.access,
        event_regain: null,
        event_lose: null,
        participant_event_regain: null,
        participant_event_lose: null,
      },
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(nulls)))

    const result = await readRestorePreview(TENANT)

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.report.access?.event_regain).toBeNull()
    expect(result.report.access?.event_lose).toBeNull()
    expect(result.report.access?.participant_event_regain).toBeNull()
    expect(result.report.access?.participant_event_lose).toBeNull()
    expect(needsNewPreview(result.report)).toBe(false)
  })

  it('accepts null access, claim conflicts and archive check', async () => {
    const nulls = n68bReport({
      archive_has_files: false,
      access: null,
      claim_conflicts_returning: null,
      files: [{ bucket: 'logos', referenced: 1, missing_live: 0, missing_from_archive: null }],
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(nulls)))

    const result = await readRestorePreview(TENANT)

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.report.access).toBeNull()
    expect(result.report.claim_conflicts_returning).toBeNull()
    expect(result.report.files?.[0].missing_from_archive).toBeNull()
    expect(needsNewPreview(result.report)).toBe(false)
  })

  it('never builds a URL from something that is not a uuid', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    expect(await readRestorePreview('../db-snapshots/weekly-slot-0.tar.gz')).toEqual({
      status: 'not-found',
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('is not-found when the tenant has no preview', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 404 })))
    expect(await readRestorePreview(TENANT)).toEqual({ status: 'not-found' })
  })

  it('rejects a report for another tenant', async () => {
    const other = report({ tenant_id: '27814a31-6bc9-47a4-98b2-eee538c7a7d0' })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(other)))
    expect(await readRestorePreview(TENANT)).toEqual({ status: 'error' })
  })

  it('rejects a report of the wrong shape', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ tenant_id: TENANT })))
    expect(await readRestorePreview(TENANT)).toEqual({ status: 'error' })
  })
})
