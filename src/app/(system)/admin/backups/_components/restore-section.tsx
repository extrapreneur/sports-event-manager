import { AppCard } from '@/components/ui/app-card'
import type { AccessNames } from '@/lib/backup/access-names'
import type { RestorePreviewReport } from '@/lib/backup/restore-previews'
import {
  parseSlotLabel,
  restoreBlockers,
  type SlotListings,
  tablesToEmpty,
  workflowSlotInput,
} from '@/lib/backup/restore-section'
import type { getServerTranslation } from '@/lib/i18n/server'
import { AccessCounts, AccessList } from './access-changes'
import { Notice } from './notice'
import { PREVIEW_WORKFLOW, RESTORE_WORKFLOW } from './workflow-links'

// N68f: the bottom of a tenant's restore preview. What the restore will do
// beyond the table counts above (access, emptied tables, files), and how to
// start it: in GitHub (option C), with the values below. The app starts
// nothing. When the restore would refuse this preview, only the reason is
// shown, plus "run a new preview" unless the only reason is that the backups
// could not be listed (a new preview cannot fix that). One exception: when a
// restore's file step ran (files_restore is set), the blocked view still shows
// the Files card, so what that step did stays visible.
//
// Order: what the restore is from, the access counts (three rows, like the
// tables card's +/−/~), the warnings, the workflow inputs, and last, folded,
// the access changes by name (access-changes.tsx).

type T = Awaited<ReturnType<typeof getServerTranslation>>

const LINK =
  'text-sm font-medium text-ink underline decoration-edge-field underline-offset-4 hover:text-ink-label'

export function RestoreSection({
  report,
  tenantName,
  names,
  previewedWhen,
  language,
  listings,
  t,
}: {
  report: RestorePreviewReport
  /** The live name: the workflow checks it against the name typed in. */
  tenantName: string | null
  names: AccessNames
  previewedWhen: string
  language: string
  /** N98: the backup slots now, to tell whether the preview's archive is still there. */
  listings: SlotListings
  t: T
}) {
  const blockers = restoreBlockers(report, tenantName !== null, listings)

  if (blockers.length > 0 || tenantName === null) {
    return (
      <section className="mt-6">
        <h2 className="page-title mb-6">{t('backups.restore.title')}</h2>
        <div className="flex flex-col gap-4">
          <AppCard>
            <ul className="flex flex-col gap-2 text-sm leading-relaxed text-destructive">
              {blockers.map((b) => (
                <li key={b}>
                  {t(`backups.restore.blocked.${b}`, {
                    list: (report.blocking ?? [])
                      .map((x) => x.columns.map((c) => `${x.table}.${c}`).join(', '))
                      .join(', '),
                    source: report.source ?? '?',
                    slot: workflowSlotInput(report.source) ?? '?',
                  })}
                </li>
              ))}
            </ul>
            {blockers.some((b) => b !== 'slot-unchecked') && (
              <a
                href={PREVIEW_WORKFLOW}
                target="_blank"
                rel="noreferrer"
                className={`mt-4 inline-block ${LINK}`}
              >
                {t('backups.restore.runPreview')} ↗
              </a>
            )}
          </AppCard>
          {report.files_restore && (
            <AppCard>
              <Files report={report} t={t} />
            </AppCard>
          )}
        </div>
      </section>
    )
  }

  const emptied = tablesToEmpty(report)
  return (
    <section className="mt-6">
      <h2 className="page-title mb-2">{t('backups.restore.title')}</h2>
      <p className="mb-6 text-sm leading-relaxed text-ink-label">
        {slotSentence(report.slot, language, t)} {t('backups.restore.age', { when: previewedWhen })}
      </p>

      <div className="flex flex-col gap-4">
        <AppCard>
          <AccessCounts access={report.access ?? null} t={t} />
        </AppCard>

        {(report.claim_conflicts_returning ?? 0) > 0 && (
          <Notice tone="warning">
            {t('backups.restore.claimConflicts', {
              count: report.claim_conflicts_returning ?? 0,
            })}
          </Notice>
        )}
        {emptied.length > 0 && (
          <Notice tone="warning">
            {t('backups.restore.emptied', { list: emptied.join(', ') })}
          </Notice>
        )}

        <AppCard>
          <Files report={report} t={t} />
        </AppCard>

        <AppCard>
          <h3 className="text-sm font-medium text-ink">{t('backups.restore.inputsTitle')}</h3>
          <dl className="mt-3 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-sm">
            <Input name="slot" value={workflowSlotInput(report.source) ?? '?'} />
            <Input name="tenant_id" value={report.tenant_id} />
            <Input name="tenant_name" value={tenantName} />
          </dl>
          <p className="mt-3 text-xs leading-relaxed text-ink-label">
            {t('backups.restore.dryRunNote')}
          </p>
          <a
            href={RESTORE_WORKFLOW}
            target="_blank"
            rel="noreferrer"
            className={`mt-4 inline-block ${LINK}`}
          >
            {t('backups.restore.open')} ↗
          </a>
        </AppCard>

        {report.access && <AccessList access={report.access} names={names} t={t} />}
      </div>
    </section>
  )
}

function slotSentence(label: string, language: string, t: T): string {
  const parsed = parseSlotLabel(label)
  if (!parsed) return t('backups.restore.forSlot', { slot: label || '?' })
  // UTC, as on the Backups page: the slots and their metadata are in UTC.
  const time = new Intl.DateTimeFormat(language, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'UTC',
  }).format(parsed.capturedAt)
  return parsed.kind === 'undo'
    ? t('backups.restore.forUndo', { time })
    : t('backups.restore.forWeekly', { slot: parsed.slot, week: parsed.week ?? '?', time })
}

// Workflow input names: code identifiers, the same in every language.
function Input({ name, value }: { name: string; value: string }) {
  return (
    <>
      <dt className="font-mono text-ink-label">{name}</dt>
      <dd className="select-all break-all font-mono text-ink">{value}</dd>
    </>
  )
}

function Files({ report, t }: { report: RestorePreviewReport; t: T }) {
  const files = report.files ?? []
  const missing = files.filter((f) => f.missing_live > 0)
  const done = report.files_restore

  return (
    <section>
      <h3 className="text-sm font-medium text-ink">{t('backups.restore.filesTitle')}</h3>
      <div className="mt-2 flex flex-col gap-1 text-sm text-ink-label">
        {report.archive_has_files === false ? (
          <p>{t('backups.restore.filesNoArchive')}</p>
        ) : missing.length === 0 ? (
          <p>{t('backups.restore.filesAllLive')}</p>
        ) : (
          missing.map((f) => (
            <p key={f.bucket}>
              {t('backups.restore.filesMissing', {
                bucket: f.bucket,
                count: f.missing_live,
                referenced: f.referenced,
              })}
              {(f.missing_from_archive ?? 0) > 0 &&
                ` ${t('backups.restore.filesAbsent', { count: f.missing_from_archive ?? 0 })}`}
            </p>
          ))
        )}
        {done && (
          <p className="text-xs text-ink-faint">
            {t('backups.restore.filesLastRestore', {
              uploaded: done.uploaded,
              failed: done.failed,
              missing: done.missing_from_backup,
            })}
          </p>
        )}
      </div>
    </section>
  )
}

export function missingUsersList(report: RestorePreviewReport): string {
  return report.missing_users.map((m) => `${m.table}.${m.column} (${m.missing_users})`).join(', ')
}

export function driftList(report: RestorePreviewReport): string {
  return report.tables
    .filter((d) => d.columns_only_in_live.length > 0 || d.columns_only_in_backup.length > 0)
    .map((d) =>
      [
        ...d.columns_only_in_live.map((c) => `+${d.table}.${c}`),
        ...d.columns_only_in_backup.map((c) => `−${d.table}.${c}`),
      ].join(', ')
    )
    .join(', ')
}
