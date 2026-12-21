import { AppCard } from '@/components/ui/app-card'
import type { AccessNames } from '@/lib/backup/access-names'
import type { RestorePreviewReport } from '@/lib/backup/restore-previews'
import type { getServerTranslation } from '@/lib/i18n/server'

// N68f: who would gain or lose access if the tenant were restored (N68
// decision 5), as the restore section shows it. Two parts:
// - AccessCounts: three rows of +/−/~ counts, like the tables card's
//   "+1 −0 ~0". Always three lines, however many people are affected.
// - AccessList: one readable row per change, by name, folded at the end of
//   the section. Names come from live (access-names.ts).

type T = Awaited<ReturnType<typeof getServerTranslation>>
type Access = NonNullable<RestorePreviewReport['access']>
type EventPair = { user_id: string; event_id: string }

export function AccessCounts({ access, t }: { access: Access | null; t: T }) {
  return (
    <section>
      <h3 className="font-display text-base font-bold tracking-tight text-ink">
        {!access
          ? t('backups.restore.accessCounts.title')
          : accessChangeCount(access) === 0
            ? t('backups.restore.accessCounts.none')
            : t('backups.restore.accessCounts.changed', { count: accessChangeCount(access) })}
      </h3>
      {!access ? (
        <p className="mt-2 text-sm text-ink-label">
          {t('backups.restore.accessCounts.notCompared')}
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-edge-soft">
          <CountRow
            label={t('backups.restore.accessCounts.tenant')}
            gain={access.regain.length}
            lose={access.lose.length}
            change={access.role_changes.length}
            t={t}
          />
          <CountRow
            label={t('backups.restore.accessCounts.officials')}
            gain={access.event_regain?.length ?? null}
            lose={access.event_lose?.length ?? null}
            t={t}
          />
          <CountRow
            label={t('backups.restore.accessCounts.participants')}
            gain={access.participant_event_regain?.length ?? null}
            lose={access.participant_event_lose?.length ?? null}
            t={t}
          />
        </ul>
      )}
    </section>
  )
}

function CountRow({
  label,
  gain,
  lose,
  change,
  t,
}: {
  label: string
  /** null: not compared in this preview. */
  gain: number | null
  lose: number | null
  /** Only tenant access has role changes. */
  change?: number
  t: T
}) {
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
      <p className="text-sm text-ink">{label}</p>
      {gain === null && lose === null ? (
        <p className="text-sm text-ink-faint">
          {t('backups.restore.accessCounts.notComparedShort')}
        </p>
      ) : (
        <p className="flex gap-3 font-mono text-sm">
          <Count n={gain} sign="+" label={t('backups.restore.accessCounts.gain')} t={t} />
          <Count n={lose} sign="−" label={t('backups.restore.accessCounts.lose')} t={t} />
          {change !== undefined && (
            <Count n={change} sign="~" label={t('backups.restore.accessCounts.change')} t={t} />
          )}
        </p>
      )}
    </li>
  )
}

// Same look as the tables card's counts (preview page Count).
function Count({ n, sign, label, t }: { n: number | null; sign: string; label: string; t: T }) {
  if (n === null) {
    return (
      <span className="text-ink-faint" title={t('backups.restore.accessCounts.notComparedShort')}>
        {sign}?
      </span>
    )
  }
  return (
    <span title={label} className={n ? 'text-ink' : 'text-ink-faint'}>
      <span className="sr-only">{label} </span>
      {sign}
      {n}
    </span>
  )
}

/** How many changes the access list shows: one per row of accessRows. */
function accessChangeCount(access: Access): number {
  return (
    access.regain.length +
    access.lose.length +
    access.role_changes.length +
    (access.event_regain?.length ?? 0) +
    (access.event_lose?.length ?? 0) +
    (access.participant_event_regain?.length ?? 0) +
    (access.participant_event_lose?.length ?? 0)
  )
}

/** One readable row per change. */
function accessRows(
  access: Access,
  names: AccessNames,
  t: T
): { person: string; change: string }[] {
  const person = (id: string) =>
    names.users.get(id) ?? t('backups.access.unknownPerson', { id: id.slice(0, 8) })
  const event = (id: string) =>
    names.events.get(id) ?? t('backups.access.unknownEvent', { id: id.slice(0, 8) })
  const eventRows = (list: EventPair[] | null | undefined, key: string) =>
    (list ?? []).map((p) => ({
      person: person(p.user_id),
      change: t(`backups.access.${key}`, { event: event(p.event_id) }),
    }))

  return [
    ...access.regain.map((id) => ({ person: person(id), change: t('backups.access.regain') })),
    ...access.lose.map((id) => ({ person: person(id), change: t('backups.access.lose') })),
    ...access.role_changes.map((r) => ({
      person: person(r.user_id),
      change: t('backups.access.role', {
        from: r.live_roles.join(', ') || '—',
        to: r.backup_roles.join(', ') || '—',
      }),
    })),
    ...eventRows(access.event_regain, 'eventRegain'),
    ...eventRows(access.event_lose, 'eventLose'),
    ...eventRows(access.participant_event_regain, 'participantEventRegain'),
    ...eventRows(access.participant_event_lose, 'participantEventLose'),
  ]
}

/** The folded list at the end of the restore section. Nothing when no one is affected. */
export function AccessList({ access, names, t }: { access: Access; names: AccessNames; t: T }) {
  const rows = accessRows(access, names, t)
  if (rows.length === 0) return null

  return (
    <AppCard>
      <details>
        <summary className="cursor-pointer text-sm font-medium text-ink">
          {t('backups.restore.accessList', { count: rows.length })}
          <span className="mt-1 block text-xs font-normal leading-relaxed text-ink-label">
            {t('backups.access.howToUse')}
          </span>
        </summary>
        <ul className="mt-3 divide-y divide-edge-soft">
          {rows.map((row, i) => (
            <li
              key={i}
              className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2"
            >
              <p className="text-sm font-medium text-ink">{row.person}</p>
              <p className="text-sm text-ink-label">{row.change}</p>
            </li>
          ))}
        </ul>
        {names.failed && (
          <p className="mt-3 text-xs leading-relaxed text-ink-faint">
            {t('backups.access.namesFailed')}
          </p>
        )}
      </details>
    </AppCard>
  )
}
