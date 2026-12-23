import Link from 'next/link'
import { notFound } from 'next/navigation'
import { AppCard } from '@/components/ui/app-card'
import { requireSystemAdmin } from '@/lib/auth/tenant'
import { resolveAccessNames, type AccessNames } from '@/lib/backup/access-names'
import { listWeeklySlots, readRestoreSlot } from '@/lib/backup/list-slots'
import type { SlotListings } from '@/lib/backup/restore-section'
import {
  readRestorePreview,
  type RestorePreviewReport,
  type TableDiff,
} from '@/lib/backup/restore-previews'
import { getServerTranslation } from '@/lib/i18n/server'
import { getUserLanguage } from '@/lib/i18n/user-language'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { relativeTime } from '../../../health/_lib/relative-time'
import { Notice } from '../../_components/notice'
import { driftList, missingUsersList, RestoreSection } from '../../_components/restore-section'

// N25 step 2: one tenant's restore preview — what restoring it from a weekly
// backup would do to live prod, as written by restore-tenant-diff.yml. Counts,
// ids and column names only; the report never holds values.

const OP = 'GET /admin/backups/preview'

interface Props {
  params: Promise<{ tenantId: string }>
}

const differs = (d: TableDiff) =>
  Boolean(d.missing_in_live || d.would_add || d.would_remove || d.would_change)

export default async function RestorePreviewPage({ params }: Props) {
  const { tenantId } = await params

  const auth = await requireSystemAdmin()
  if ('error' in auth) notFound()

  const language = await getUserLanguage()
  const t = await getServerTranslation(language, 'admin')
  const supabase = await createSupabaseServerClient()

  // N98: the slots too, so the restore section can tell whether the slot
  // still holds the archive this preview saw (its ETag).
  const [read, tenantResult, weekly, undo] = await Promise.all([
    readRestorePreview(tenantId),
    supabase.from('tenants').select('name').eq('id', tenantId).maybeSingle(),
    listWeeklySlots(OP),
    readRestoreSlot(OP),
  ])
  if (read.status === 'not-found' || read.status === 'unconfigured') notFound()
  if (tenantResult.error) throw tenantResult.error

  const liveName = tenantResult.data?.name ?? null
  const name = liveName ?? tenantId
  // Names only for a report that has the access lists (N68b and later).
  const names =
    read.status === 'ok' && read.report.access
      ? await resolveAccessNames(tenantId, ...accessIds(read.report))
      : { users: new Map(), events: new Map(), failed: false }

  return (
    <div className="mx-auto max-w-[1240px] px-4 pb-16 pt-8 md:px-10">
      <Link
        href="/admin/backups"
        className="text-sm text-ink-label underline decoration-edge-field underline-offset-4 hover:text-ink"
      >
        ← {t('backups.preview.back')}
      </Link>
      <h1 className="page-title mb-2 mt-3">{t('backups.preview.title', { name })}</h1>

      {read.status === 'error' ? (
        <p className="max-w-3xl text-sm leading-relaxed text-destructive">
          {t('backups.preview.readFailed')}
        </p>
      ) : (
        <PreviewBody
          report={read.report}
          tenantName={liveName}
          names={names}
          t={t}
          language={language}
          listings={{ weekly, undo }}
        />
      )}
    </div>
  )
}

/** Every user id and event id the access lists name, for one name lookup. */
function accessIds(report: RestorePreviewReport): [string[], string[]] {
  const a = report.access
  if (!a) return [[], []]
  const pairs = [
    ...(a.event_regain ?? []),
    ...(a.event_lose ?? []),
    ...(a.participant_event_regain ?? []),
    ...(a.participant_event_lose ?? []),
  ]
  return [
    [
      ...a.regain,
      ...a.lose,
      ...a.role_changes.map((r) => r.user_id),
      ...pairs.map((p) => p.user_id),
    ],
    pairs.map((p) => p.event_id),
  ]
}

function PreviewBody({
  report,
  tenantName,
  names,
  t,
  language,
  listings,
}: {
  report: RestorePreviewReport
  tenantName: string | null
  names: AccessNames
  t: Awaited<ReturnType<typeof getServerTranslation>>
  language: string
  listings: SlotListings
}) {
  // keep-live tables are never restored (supabase/tenant-restore-tables.txt),
  // so their differences are shown apart: they are what stays, not what changes.
  const changed = report.tables.filter((d) => differs(d) && !d.keep_live)
  const kept = report.tables.filter((d) => differs(d) && d.keep_live)
  const unchanged = report.tables.filter((d) => !differs(d))
  const drift = driftList(report)
  const missingUsers = missingUsersList(report)
  const when = relativeTime(report.generated_at, language)

  return (
    <>
      <p className="mb-6 max-w-3xl text-sm leading-relaxed text-ink-label">
        {t('backups.preview.subtitle', {
          slot: report.slot || '?',
          when: when ?? report.generated_at,
        })}
      </p>

      <div className="flex max-w-3xl flex-col gap-4">
        {!report.tenant_in_live && <Notice tone="error">{t('backups.preview.tenantGone')}</Notice>}

        <AppCard>
          <h3 className="font-display text-base font-bold tracking-tight text-ink">
            {changed.length === 0
              ? t('backups.preview.noChanges')
              : t('backups.preview.changedTitle', { count: changed.length })}
          </h3>
          {changed.length > 0 && <DiffList tables={changed} t={t} />}
          <p className="mt-3 text-xs leading-relaxed text-ink-faint">
            {t('backups.preview.legend')}
          </p>
        </AppCard>

        {report.tables_unclassified.length > 0 && (
          <Notice tone="error">
            {t('backups.preview.unclassified', { list: report.tables_unclassified.join(', ') })}
          </Notice>
        )}

        {kept.length > 0 && (
          <AppCard>
            <h3 className="font-display text-base font-bold tracking-tight text-ink">
              {t('backups.preview.keptTitle', { count: kept.length })}
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-ink-label">
              {t('backups.preview.keptNote')}
            </p>
            <DiffList tables={kept} t={t} muted />
          </AppCard>
        )}

        {missingUsers && (
          <Notice tone="warning">
            {t('backups.preview.missingUsers', { list: missingUsers })}
          </Notice>
        )}

        {report.tables_new_in_live.length > 0 && (
          <Notice tone="warning">
            {t('backups.preview.newTables', { list: report.tables_new_in_live.join(', ') })}
          </Notice>
        )}

        {drift && <Notice tone="warning">{t('backups.preview.drift', { list: drift })}</Notice>}

        {report.inbound_foreign_keys.length > 0 && (
          <Notice tone="warning">
            {t('backups.preview.inbound', { list: report.inbound_foreign_keys.join(', ') })}
          </Notice>
        )}

        <AppCard>
          <details>
            <summary className="cursor-pointer text-sm font-medium text-ink">
              {t('backups.preview.unchangedTitle', { count: unchanged.length })}
            </summary>
            <p className="mt-3 font-mono text-xs leading-relaxed text-ink-label">
              {unchanged.map((d) => d.table).join(', ')}
            </p>
          </details>
          <p className="mt-4 text-xs leading-relaxed text-ink-faint">
            {t('backups.preview.outOfScope', { list: report.tables_out_of_scope.join(', ') })}
          </p>
        </AppCard>

        <RestoreSection
          report={report}
          tenantName={tenantName}
          names={names}
          previewedWhen={when ?? report.generated_at}
          language={language}
          listings={listings}
          t={t}
        />

        <p className="text-xs leading-relaxed text-ink-faint">
          {t('backups.preview.nothingWritten')}
        </p>
      </div>
    </>
  )
}

function DiffList({
  tables,
  t,
  muted = false,
}: {
  tables: TableDiff[]
  t: Awaited<ReturnType<typeof getServerTranslation>>
  /** Kept-live tables: shown for information, so they do not read as changes. */
  muted?: boolean
}) {
  return (
    <ul className="mt-4 divide-y divide-edge-soft">
      {tables.map((d) => (
        <li key={d.table} className="py-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <p className={`font-mono text-sm font-medium ${muted ? 'text-ink-label' : 'text-ink'}`}>
              {d.table}
            </p>
            {d.missing_in_live ? (
              <p className="text-sm text-destructive">{t('backups.preview.goneFromLive')}</p>
            ) : (
              <p className={`flex gap-3 font-mono text-sm ${muted ? 'opacity-60' : ''}`}>
                <Count n={d.would_add} sign="+" label={t('backups.preview.add')} />
                <Count n={d.would_remove} sign="−" label={t('backups.preview.remove')} />
                <Count n={d.would_change} sign="~" label={t('backups.preview.change')} />
              </p>
            )}
          </div>
          {Object.keys(d.changed_columns).length > 0 && (
            <p className="mt-1 text-xs text-ink-label">
              {t('backups.preview.columns')}{' '}
              {Object.entries(d.changed_columns)
                .map(([col, n]) => `${col} (${n})`)
                .join(', ')}
            </p>
          )}
        </li>
      ))}
    </ul>
  )
}

function Count({ n, sign, label }: { n?: number; sign: string; label: string }) {
  return (
    <span title={label} className={n ? 'text-ink' : 'text-ink-faint'}>
      <span className="sr-only">{label} </span>
      {sign}
      {n ?? 0}
    </span>
  )
}
