import { ArrowRight, CalendarOff, CalendarRange, CircleX, Info } from 'lucide-react'
import { useTranslation } from '@/lib/i18n/client'
import { useLanguage } from '@/components/i18n-provider'
import { LinkButton } from '@/components/ui/link-button'
import { formatDayLabel } from '@/lib/scheduling/grid-logic'
import type { DayConflictSummary } from '@/lib/scheduling/stage-conflicts'
import type { SchedulingView } from './scheduling-types'
import type {
  computeDoubleBookedDetails,
  computeOverCapacityDetails,
} from '@/lib/scheduling/grid-logic'

type OverCapacityDetail = ReturnType<typeof computeOverCapacityDetails>[number]
type DoubleBookedDetail = ReturnType<typeof computeDoubleBookedDetails>[number]

function ConflictBanner({
  tone,
  icon,
  heading,
  action,
  children,
}: {
  tone: 'warning' | 'danger'
  icon: React.ReactNode
  heading: string
  action?: React.ReactNode
  children: React.ReactNode
}) {
  // Tinted surface, but body text stays near-neutral: a full-colour list on a
  // full-colour box reads as one undifferentiated block.
  const styles =
    tone === 'warning'
      ? {
          box: 'bg-amber-50/70 border-amber-200/80',
          badge: 'bg-amber-100 text-amber-600',
          heading: 'text-amber-900',
        }
      : {
          box: 'bg-red-50/70 border-red-200/80',
          badge: 'bg-red-100 text-red-600',
          heading: 'text-red-900',
        }

  return (
    <div className={`no-print mb-3 rounded-lg border px-4 py-3.5 ${styles.box}`}>
      <div className="flex items-start gap-3">
        <span
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${styles.badge}`}
          aria-hidden
        >
          {icon}
        </span>
        <div className="min-w-0 flex-1 pt-0.5">
          <p className={`text-sm font-medium ${styles.heading}`}>{heading}</p>
          <ul className="mt-2 space-y-1.5 text-sm text-gray-700">{children}</ul>
          {action && <div className="mt-2.5 text-sm">{action}</div>}
        </div>
      </div>
    </div>
  )
}

/** One assignment made over a self-reported absence. */
export interface UnavailableDetail {
  officialName: string
  time: string
}

/**
 * Collapse the flat list to one row per official, keeping first-seen order.
 * The caller passes details sorted by start time, so each person's times come
 * out chronological without re-parsing the formatted labels.
 */
function groupByOfficial(details: UnavailableDetail[]) {
  const groups = new Map<string, string[]>()
  for (const d of details) {
    const times = groups.get(d.officialName)
    if (times) times.push(d.time)
    else groups.set(d.officialName, [d.time])
  }
  return [...groups].map(([officialName, times]) => ({ officialName, times }))
}

/**
 * Each conflict is marked in only ONE of the two grid views — over capacity in
 * By work area (the orange cell), double-booking and time off in By person (the
 * ⊗ and the corner badge). Without saying so, an admin on the other view read
 * the banner, looked at the grid and found nothing to fix. So every banner
 * names its view: a button that switches to it (and unfolds the grid if it was
 * hidden), or, when the admin is already looking at it, a plain note.
 */
const VIEW_FOR_CONFLICT = {
  overCapacity: 'by-work-area',
  doubleBooked: 'by-person',
  unavailable: 'by-person',
} as const satisfies Record<string, SchedulingView>

function ViewAction({
  target,
  view,
  gridOpen,
  onShowView,
}: {
  target: SchedulingView
  view: SchedulingView
  gridOpen: boolean
  onShowView: (view: SchedulingView) => void
}) {
  const { t } = useTranslation('admin')
  if (view === target && gridOpen) {
    return <p className="text-ink-label">{t('scheduling.conflictMarkedBelow')}</p>
  }
  return (
    <LinkButton
      size="sm"
      endContent={<ArrowRight aria-hidden="true" className="h-4 w-4" />}
      onPress={() => onShowView(target)}
    >
      {target === 'by-person'
        ? t('scheduling.conflictOpenByPerson')
        : t('scheduling.conflictOpenByWorkArea')}
    </LinkButton>
  )
}

/**
 * The view to open when going to another day: the one that marks ALL of that
 * day's conflicts, or null when they are split across both views — then the
 * day's own banners, which name their view, take it from there.
 */
export function viewForDay(d: DayConflictSummary): SchedulingView | null {
  const views = new Set<SchedulingView>()
  if (d.overCapacity > 0) views.add(VIEW_FOR_CONFLICT.overCapacity)
  if (d.doubleBooked > 0) views.add(VIEW_FOR_CONFLICT.doubleBooked)
  if (d.unavailable > 0) views.add(VIEW_FOR_CONFLICT.unavailable)
  return views.size === 1 ? [...views][0] : null
}

/**
 * N90: conflicts on the stage's other days, one line per day. The selected
 * day's banners are detailed and live; these are counts only, a pointer to
 * where else there is work, with a link that goes there.
 */
function OtherDaysBanner({
  days,
  onGoToDay,
}: {
  days: DayConflictSummary[]
  onGoToDay: (day: string, view: SchedulingView | null) => void
}) {
  const { t } = useTranslation('admin')
  const language = useLanguage()
  return (
    <ConflictBanner
      tone="warning"
      icon={<CalendarRange className="h-4 w-4" />}
      heading={t('scheduling.conflictOtherDaysHeading')}
    >
      {days.map((d) => {
        const parts = [
          d.overCapacity > 0 && t('scheduling.conflictDayOverCapacity', { count: d.overCapacity }),
          d.doubleBooked > 0 && t('scheduling.conflictDayDoubleBooked', { count: d.doubleBooked }),
          d.unavailable > 0 && t('scheduling.conflictDayUnavailable', { count: d.unavailable }),
        ].filter(Boolean)
        return (
          <li key={d.day} className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="font-medium text-gray-900">{formatDayLabel(d.day, language)}</span>
            <span>{parts.join(', ')}</span>
            <LinkButton
              size="sm"
              className="ml-auto"
              endContent={<ArrowRight aria-hidden="true" className="h-4 w-4" />}
              onPress={() => onGoToDay(d.day, viewForDay(d))}
              aria-label={t('scheduling.conflictGoToDayLabel', {
                day: formatDayLabel(d.day, language),
              })}
            >
              {t('scheduling.conflictGoToDay')}
            </LinkButton>
          </li>
        )
      })}
    </ConflictBanner>
  )
}

export function ConflictBanners({
  overCapacityCount,
  overCapacityDetails,
  doubleBookedCount,
  doubleBookedDetails,
  unavailableDetails,
  view,
  gridOpen,
  onShowView,
  otherDayConflicts = [],
  onGoToDay = () => {},
}: {
  view: SchedulingView
  gridOpen: boolean
  onShowView: (view: SchedulingView) => void
  otherDayConflicts?: DayConflictSummary[]
  onGoToDay?: (day: string, view: SchedulingView | null) => void
  overCapacityCount: number
  overCapacityDetails: OverCapacityDetail[]
  doubleBookedCount: number
  doubleBookedDetails: DoubleBookedDetail[]
  unavailableDetails: UnavailableDetail[]
}) {
  const { t } = useTranslation('admin')
  const action = (target: SchedulingView) => (
    <ViewAction target={target} view={view} gridOpen={gridOpen} onShowView={onShowView} />
  )
  return (
    <>
      {otherDayConflicts.length > 0 && (
        <OtherDaysBanner days={otherDayConflicts} onGoToDay={onGoToDay} />
      )}
      {overCapacityCount > 0 && (
        <ConflictBanner
          tone="warning"
          icon={<Info className="h-4 w-4" />}
          heading={t('scheduling.overCapacity', { count: overCapacityCount })}
          action={action(VIEW_FOR_CONFLICT.overCapacity)}
        >
          {overCapacityDetails.map((d, i) => (
            <li key={i}>
              {d.workAreaName} — {d.time} ({d.count}/{d.ceiling}): {d.officialNames.join(', ')}
            </li>
          ))}
        </ConflictBanner>
      )}
      {doubleBookedCount > 0 && (
        <ConflictBanner
          tone="danger"
          icon={<CircleX className="h-4 w-4" />}
          heading={t('scheduling.doubleBooked', { count: doubleBookedCount })}
          action={action(VIEW_FOR_CONFLICT.doubleBooked)}
        >
          {doubleBookedDetails.map((d, i) => (
            <li key={i}>
              {d.officialName} — {d.time} ({d.workAreaNames.join(', ')})
            </li>
          ))}
        </ConflictBanner>
      )}
      {/* Warning, not danger: an official's self-reported absence is softer
          data than a double-booking, which is a physical impossibility. This
          is someone saying they would rather not — the admin decides. */}
      {unavailableDetails.length > 0 && (
        <ConflictBanner
          tone="warning"
          icon={<CalendarOff className="h-4 w-4" />}
          heading={t('scheduling.unavailableAssigned', { count: unavailableDetails.length })}
          action={action(VIEW_FOR_CONFLICT.unavailable)}
        >
          {groupByOfficial(unavailableDetails).map((g) => (
            <li key={g.officialName} className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <span className="font-medium text-gray-900">{g.officialName}</span>
              <span className="flex flex-wrap gap-1.5">
                {g.times.map((time, i) => (
                  <span
                    key={i}
                    className="rounded-md border border-amber-200 bg-white px-1.5 py-0.5 text-xs font-medium tabular-nums text-amber-800"
                  >
                    {time}
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ConflictBanner>
      )}
    </>
  )
}
