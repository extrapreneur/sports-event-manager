import { needsNewPreview, type PreviewRead, type RestorePreviewReport } from './restore-previews'

// N68f: what the preview page's "Restore this tenant" section needs to know
// about a stored preview. The rules mirror what the restore itself refuses
// (.github/workflows/restore-tenant.yml, scripts/ops/restore-tenant.sh), so
// the page does not send anyone to a run that is bound to fail.

/** The workflow's `source` input for a preview's archive, or null if it offers none. */
export function workflowSourceInput(source: string | undefined): string | null {
  if (source === 'pre-restore.tar.gz') return 'pre-restore'
  const match = source?.match(/^weekly-slot-([0-3])\.tar\.gz$/)
  return match ? match[1] : null
}

export type RestoreBlocker =
  | 'old-format'
  | 'tenant-gone'
  | 'blocking'
  | 'unclassified'
  | 'unknown-source'

/** Why the restore would refuse this preview, in display order. Empty when it would run. */
export function restoreBlockers(
  report: RestorePreviewReport,
  liveTenantExists: boolean
): RestoreBlocker[] {
  // An old report lacks the fields the others are read from: say only that.
  if (needsNewPreview(report)) return ['old-format']
  const blockers: RestoreBlocker[] = []
  if (!report.tenant_in_live || !liveTenantExists) blockers.push('tenant-gone')
  if ((report.blocking ?? []).length > 0) blockers.push('blocking')
  // restore-tenant.sh refuses any table supabase/tenant-restore-tables.txt does not classify.
  if (report.tables_unclassified.length > 0) blockers.push('unclassified')
  if (workflowSourceInput(report.source) === null) blockers.push('unknown-source')
  return blockers
}

/** N98: the Backups list says "Ready to restore" when the preview page would offer the restore. */
export function isReadyToRestore(read: PreviewRead, liveTenantExists: boolean): boolean {
  return read.status === 'ok' && restoreBlockers(read.report, liveTenantExists).length === 0
}

/** Restore tables the backup lacks: the restore empties them for the tenant (N68 decision 5). */
export function tablesToEmpty(report: RestorePreviewReport): string[] {
  return Object.keys(report.new_in_live_fingerprints).sort()
}

export type SlotLabel =
  | { kind: 'weekly'; slot: string; week: string | null; capturedAt: Date }
  | { kind: 'undo'; capturedAt: Date }

/**
 * The report's slot label, as restore-tenant-diff.yml writes it:
 * "2 (ISO week 50, captured 2026-12-13T09:12:00Z)" or
 * "pre-restore (captured 2026-12-21T08:30:00Z)". Null when it does not read
 * as either, so the page shows the label as written.
 */
export function parseSlotLabel(label: string): SlotLabel | null {
  const match = label.match(/^(\d|pre-restore) \((?:ISO week ([^,]*), )?captured ([^)]*)\)$/)
  if (!match) return null
  const capturedAt = new Date(match[3])
  if (Number.isNaN(capturedAt.getTime())) return null
  if (match[1] === 'pre-restore') return { kind: 'undo', capturedAt }
  const week = /^\d+$/.test(match[2] ?? '') ? match[2] : null
  return { kind: 'weekly', slot: match[1], week, capturedAt }
}
