import { z } from 'zod'

import { logger } from '@/lib/logger'

// N25 step 2: the tenant restore previews that .github/workflows/
// restore-tenant-diff.yml writes, read for the system admin's Backups page.
//
// WHERE THEY LIVE. One blob per tenant, `preview-<tenant-id>.json`, in the
// private `restore-previews` container of the prod snapshot storage account,
// overwritten by the next run for that tenant. Not in GitHub: the repo is
// public, so a run summary or artifact there is readable by anyone.
//
// CREDENTIAL. RESTORE_PREVIEW_READ_URL is that container's URL with a SAS
// token carrying read + list on THAT container only. It cannot reach
// db-snapshots, where the full dumps are. The reports themselves hold counts
// and ids, never values (scripts/ops/diff-tenant.sh). The one exception:
// role_changes names the roles (e.g. tenant_admin).

const OP = 'GET /admin/backups'

const csvWords = z
  .string()
  .default('')
  .transform((s) => s.split(/[\s,]+/).filter(Boolean))

const TableDiff = z
  .object({
    table: z.string(),
    // Never restored, by supabase/tenant-restore-tables.txt. Reports written
    // before that file existed (2026-11-24) call it log_or_queue.
    keep_live: z.boolean().optional(),
    log_or_queue: z.boolean().optional(),
    missing_in_live: z.boolean().optional(),
    no_primary_key: z.boolean().optional(),
    backup_rows: z.number(),
    live_rows: z.number().optional(),
    would_add: z.number().optional(),
    would_remove: z.number().optional(),
    would_change: z.number().optional(),
    changed_columns: z.record(z.string(), z.number()).default({}),
    columns_only_in_backup: csvWords,
    columns_only_in_live: csvWords,
    // N68b, restore tables only: md5 of the tenant's live rows
    // (scripts/ops/tenant-fingerprint.sql). The write refuses when live no
    // longer matches it.
    live_fingerprint: z.string().optional(),
  })
  .transform(({ log_or_queue, keep_live, ...rest }) => ({
    ...rest,
    keep_live: keep_live ?? log_or_queue ?? false,
  }))

// The fields below marked N68b were added for the restore (the write). They
// are optional so reports stored before them still parse; such a report is
// shown as before, and the restore needs a new preview (needsNewPreview).
const EventAccess = z.object({ user_id: z.guid(), event_id: z.guid() })

const AccessChanges = z.object({
  // User ids; the page resolves names from live when it shows them.
  regain: z.array(z.guid()),
  lose: z.array(z.guid()),
  role_changes: z.array(
    z.object({
      user_id: z.guid(),
      backup_roles: z.array(z.string()),
      live_roles: z.array(z.string()),
    })
  ),
  // N68b: the (user, event) pairs from official_events, which is how an
  // official reads an event since N23. null when official_events/officials
  // was not compared.
  event_regain: z.array(EventAccess).nullable().optional(),
  event_lose: z.array(EventAccess).nullable().optional(),
  // N68d: the (user, event) pairs from participants.user_id, which is how a
  // participant reads an event. Apart from event_regain / event_lose because
  // the page words them differently. null when participants was not compared.
  participant_event_regain: z.array(EventAccess).nullable().optional(),
  participant_event_lose: z.array(EventAccess).nullable().optional(),
})

const FileCheck = z.object({
  bucket: z.string(),
  referenced: z.number(),
  missing_live: z.number(),
  // null: the archive carries no Storage files (archive_has_files false).
  missing_from_archive: z.number().nullable(),
})

// N68e: what the file step did after a restore, written into the report that
// is stored afterwards. Counts only: the path list stays in the private
// restore-errors container.
const FilesRestore = z.object({
  uploaded: z.number(),
  already_live: z.number(),
  skipped_gdpr: z.number(),
  missing_from_backup: z.number(),
  failed: z.number(),
})

const runId = z.union([z.string(), z.number()]).transform(String)
const DIGITS = /^[0-9]+$/

export const RestorePreviewReport = z.object({
  tenant_id: z.guid(),
  tenant_in_live: z.boolean(),
  generated_at: z.string(),
  slot: z.string().default(''),
  // N68b: the archive's blob name, e.g. weekly-slot-2.tar.gz or pre-restore.tar.gz.
  source: z.string().optional(),
  // N68b: the source blob's ETag when the preview was made, quotes stripped.
  // The restore refuses when the blob's ETag has changed since (N68d).
  source_etag: z.string().optional(),
  archive_has_files: z.boolean().optional(),
  tables_new_in_live: csvWords,
  // N68c: one entry per RESTORE table live has and the backup lacks (keep-live
  // ones are skipped): exactly the tables the write empties for the tenant.
  new_in_live_fingerprints: z.record(z.string(), z.string()).default({}),
  tables_unclassified: csvWords,
  tables_out_of_scope: csvWords,
  inbound_foreign_keys: z
    .string()
    .default('')
    .transform((s) => s.split(', ').filter(Boolean)),
  tables: z.array(TableDiff),
  missing_users: z.array(
    z.object({ table: z.string(), column: z.string(), missing_users: z.number() })
  ),
  // N68b. access is null when user_roles was not compared;
  // claim_conflicts_returning is null when participant_claim_conflicts was not.
  access: AccessChanges.nullable().optional(),
  claim_conflicts_returning: z.number().nullable().optional(),
  // Live columns the write cannot fill: NOT NULL, no default, not in the backup.
  blocking: z.array(z.object({ table: z.string(), columns: csvWords })).optional(),
  files: z.array(FileCheck).optional(),
  // N68e. null in a preview and in a report from before N68e, or when no files
  // step ran (an undo, an archive without Storage files). Not a reason for a
  // new preview, so needsNewPreview does not look at it.
  files_restore: FilesRestore.nullable().default(null),
  // N95: the preview run that saved the removed-access list. The restore copies
  // that list by these ids, so a report without them needs a new preview.
  // Written as text; a number is accepted the way the workflow's jq gate does.
  preview_run_id: runId.optional(),
  preview_run_attempt: runId.optional(),
  // N95: true on the report the restore's re-diff stores. A second restore from
  // it needs a new preview (restoreBlockers: after-restore).
  made_by_restore: z.boolean().default(false),
})

export type RestorePreviewReport = z.infer<typeof RestorePreviewReport>
export type TableDiff = z.infer<typeof TableDiff>

/**
 * True for a report stored before N68d (before the current report shape): it
 * lacks what the restore needs, so a new preview must be run before restoring
 * from it. Checked: source,
 * source_etag, access (and its event_regain / event_lose and, since N68d,
 * participant_event_regain / participant_event_lose),
 * claim_conflicts_returning, blocking and files; since N95 also preview_run_id
 * and preview_run_attempt, digits only, as restore-tenant.yml's jq gate requires.
 */
export function needsNewPreview(report: RestorePreviewReport): boolean {
  return (
    !report.source ||
    !report.source_etag ||
    report.access === undefined ||
    (report.access !== null &&
      (report.access.event_regain === undefined ||
        report.access.event_lose === undefined ||
        report.access.participant_event_regain === undefined ||
        report.access.participant_event_lose === undefined)) ||
    report.claim_conflicts_returning === undefined ||
    report.blocking === undefined ||
    report.files === undefined ||
    !DIGITS.test(report.preview_run_id ?? '') ||
    !DIGITS.test(report.preview_run_attempt ?? '')
  )
}

export interface PreviewSummary {
  tenantId: string
  generatedAt: Date | null
  slot: string | null
  isoWeek: number | null
}

export type PreviewListing =
  | { status: 'ok'; previews: PreviewSummary[] }
  | { status: 'error' }
  | { status: 'unconfigured' }

const BLOB_NAME = /^preview-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/

function tag(block: string, name: string): string | null {
  const match = block.match(new RegExp(`<${name}>([^<]*)</${name}>`))
  return match ? match[1].trim() : null
}

/** Same hand-read of Azure's List Blobs XML as weekly-slots.ts parseBlobList. */
export function parsePreviewList(xml: string): PreviewSummary[] {
  const previews: PreviewSummary[] = []
  for (const [, block] of xml.matchAll(/<Blob>([\s\S]*?)<\/Blob>/g)) {
    const match = tag(block, 'Name')?.match(BLOB_NAME)
    if (!match) continue
    const generated = tag(block, 'generatedat') ?? tag(block, 'Last-Modified')
    const generatedAt = generated ? new Date(generated) : null
    previews.push({
      tenantId: match[1],
      generatedAt: generatedAt && !Number.isNaN(generatedAt.getTime()) ? generatedAt : null,
      slot: tag(block, 'slot'),
      isoWeek: /^\d+$/.test(tag(block, 'isoweek') ?? '') ? Number(tag(block, 'isoweek')) : null,
    })
  }
  return previews.sort((a, b) => (b.generatedAt?.getTime() ?? 0) - (a.generatedAt?.getTime() ?? 0))
}

function containerUrl(): URL | null {
  const base = process.env.RESTORE_PREVIEW_READ_URL
  return base ? new URL(base) : null
}

export async function listRestorePreviews(): Promise<PreviewListing> {
  const url = containerUrl()
  if (!url) return { status: 'unconfigured' }
  try {
    url.searchParams.set('restype', 'container')
    url.searchParams.set('comp', 'list')
    url.searchParams.set('prefix', 'preview-')
    url.searchParams.set('include', 'metadata')
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
    if (!response.ok) {
      // Never log the URL: it carries the SAS signature.
      logger.error('Listing the restore previews failed', undefined, {
        op: OP,
        status: response.status,
      })
      return { status: 'error' }
    }
    return { status: 'ok', previews: parsePreviewList(await response.text()) }
  } catch (err) {
    logger.error('Listing the restore previews failed', err, { op: OP })
    return { status: 'error' }
  }
}

export type PreviewRead =
  | { status: 'ok'; report: RestorePreviewReport }
  | { status: 'not-found' }
  | { status: 'error' }
  | { status: 'unconfigured' }

export async function readRestorePreview(tenantId: string): Promise<PreviewRead> {
  const url = containerUrl()
  if (!url) return { status: 'unconfigured' }
  // The id becomes part of a URL path; only a uuid may.
  if (!z.guid().safeParse(tenantId).success) return { status: 'not-found' }
  try {
    url.pathname = `${url.pathname.replace(/\/$/, '')}/preview-${tenantId}.json`
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
    if (response.status === 404) return { status: 'not-found' }
    if (!response.ok) {
      logger.error('Reading a restore preview failed', undefined, {
        op: OP,
        status: response.status,
      })
      return { status: 'error' }
    }
    const parsed = RestorePreviewReport.safeParse(await response.json())
    if (!parsed.success || parsed.data.tenant_id !== tenantId) {
      logger.error('A restore preview did not match the expected shape', undefined, {
        op: OP,
        issues: parsed.success ? 'tenant_id mismatch' : parsed.error.issues.slice(0, 5),
      })
      return { status: 'error' }
    }
    return { status: 'ok', report: parsed.data }
  } catch (err) {
    logger.error('Reading a restore preview failed', err, { op: OP })
    return { status: 'error' }
  }
}
