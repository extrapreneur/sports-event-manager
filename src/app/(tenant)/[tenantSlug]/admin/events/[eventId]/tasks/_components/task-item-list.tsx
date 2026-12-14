'use client'

import { Check, ChevronDown } from 'lucide-react'
import { useTranslation } from '@/lib/i18n/client'
import { useLanguage } from '@/components/i18n-provider'
import { dateLocaleFor } from '@/lib/i18n/date-locale'
import type { WorkAreaColor } from '@/lib/theme/work-area-colors'
import { ChecklistItemRow } from '@/app/(official)/[tenantSlug]/events/[eventId]/schedule/_components/checklist-item-row'
import { setTaskItemTicked } from '../actions'
import type { TaskItem } from '../_load-list'

// N86: a task's check-off items under the task — the admin's Tasks list
// (tick and untick) and the block below SCHED-01 (read-only for everyone).

/** "4/10": ticked out of all. */
export function TaskItemProgress({ items, className }: { items: TaskItem[]; className?: string }) {
  const { t } = useTranslation('admin')
  const ticked = items.filter((item) => item.ticked).length
  return (
    <span
      className={className}
      aria-label={t('tasks.itemProgressLabel', { ticked, total: items.length })}
    >
      {t('tasks.itemProgress', { ticked, total: items.length })}
    </span>
  )
}

/**
 * "4/10 ▾": the progress, and the button that folds the items open under the
 * task. Its click stops here, so on a clickable row it does not also open the
 * task.
 */
export function TaskItemsToggle({
  items,
  taskName,
  expanded,
  controls,
  onToggle,
}: {
  items: TaskItem[]
  taskName: string
  expanded: boolean
  /** The id of the list it shows and hides. */
  controls: string
  onToggle: () => void
}) {
  const { t } = useTranslation('admin')
  const ticked = items.filter((item) => item.ticked).length
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        onToggle()
      }}
      aria-expanded={expanded}
      aria-controls={controls}
      aria-label={`${t(expanded ? 'tasks.hideItems' : 'tasks.showItems', { name: taskName })}, ${t(
        'tasks.itemProgressLabel',
        { ticked, total: items.length }
      )}`}
      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[13px] font-medium tabular-nums text-ink-soft hover:bg-black/5 hover:text-ink"
    >
      {t('tasks.itemProgress', { ticked, total: items.length })}
      <ChevronDown
        width={14}
        height={14}
        aria-hidden="true"
        className={`transition-transform motion-reduce:transition-none ${expanded ? 'rotate-180' : ''}`}
      />
    </button>
  )
}

/** Wall-clock time, as ChecklistItemRow shows it: timestamps are stored as UTC wall clock. */
function formatTime(ts: string, language?: string): string {
  return new Date(ts).toLocaleTimeString(dateLocaleFor(language), {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  })
}

type Props = { items: TaskItem[]; id?: string; color: WorkAreaColor } & (
  | { mode: 'interactive'; tenantId: string; currentUserId: string | null }
  /** `locked`: an archived event — the boxes show greyed out, as a disabled tick would. */
  | { mode: 'readOnly'; locked?: boolean }
)

/**
 * The items in one bordered box, indented under their task. Interactive rows
 * are ChecklistItemRow, as on the official's My tasks: optimistic tick,
 * "ticked by Anna at 14:02", and a confirm before clearing someone else's
 * tick. Read-only rows show the same state with no control.
 */
export function TaskItemList(props: Props) {
  const { items, id, color } = props
  const { t } = useTranslation('admin')
  const language = useLanguage()

  const tickedBy = (item: TaskItem) =>
    t('tasks.itemTickedBy', {
      name: item.tickedByName ?? t('tasks.itemSomeone'),
      time: item.tickedAt ? formatTime(item.tickedAt, language) : '',
    })

  return (
    <ul
      id={id}
      aria-label={t('tasks.itemsHeading')}
      className="ml-6 flex flex-col gap-2.5 rounded-lg border border-edge bg-white px-3 py-2.5"
    >
      {items.map((item) =>
        props.mode === 'interactive' ? (
          <ChecklistItemRow
            key={item.id}
            todo={{ id: item.id, instruction_text: item.label, position: 0, item_type: 'checkbox' }}
            check={
              item.ticked && item.tickedAt
                ? {
                    checked_by: item.tickedBy,
                    checked_at: item.tickedAt,
                    actorName: item.tickedByName,
                  }
                : null
            }
            color={color}
            tenantSlug=""
            onToggle={(ticked) =>
              setTaskItemTicked({ tenantId: props.tenantId, itemId: item.id, ticked })
            }
            currentUserId={props.currentUserId}
            strings={{
              toggleLabel: t('tasks.itemToggle'),
              // Left with their {{name}}/{{time}} for the row to fill, as the
              // official schedule page passes them.
              checkedBy: t('tasks.itemTickedBy'),
              someone: t('tasks.itemSomeone'),
              confirmTitle: t('tasks.itemConfirmTitle'),
              confirmBody: t('tasks.itemConfirmBody'),
              confirmCancel: t('tasks.itemConfirmCancel'),
              confirmConfirm: t('tasks.itemConfirmConfirm'),
              saveFailed: t('tasks.genericSaveError'),
              saving: t('tasks.saving'),
            }}
          />
        ) : (
          <li
            key={item.id}
            className={`flex items-start gap-2.5 ${props.locked ? 'opacity-60' : ''}`}
          >
            <span
              aria-hidden="true"
              className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                item.ticked ? 'border-primary bg-primary text-white' : 'border-gray-300'
              }`}
            >
              {item.ticked ? <Check className="size-3" strokeWidth={3} /> : null}
            </span>
            <span className="min-w-0 flex-1">
              <span
                className={`block text-sm ${item.ticked ? 'text-gray-400 line-through' : 'text-gray-700'}`}
              >
                {item.label}
                {/* The box is decorative here, so the state goes in the text. */}
                {item.ticked ? <span className="sr-only">, {t('tasks.itemTicked')}</span> : null}
              </span>
              {item.ticked ? (
                <span className="mt-0.5 block text-xs text-gray-400">{tickedBy(item)}</span>
              ) : null}
            </span>
          </li>
        )
      )}
    </ul>
  )
}
