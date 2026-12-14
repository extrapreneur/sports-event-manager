'use client'

import type { CSSProperties } from 'react'
import { AppCard } from '@/components/ui/app-card'
import { useLanguage } from '@/components/i18n-provider'
import {
  WORK_AREA_COLORS,
  workAreaColorMap,
  type WorkAreaColor,
} from '@/lib/theme/work-area-colors'
import { formatTaskWhen, isOverdue } from '@/lib/tasks/time'
import { dateLocaleFor } from '@/lib/i18n/date-locale'
import { ChecklistItemRow, type ChecklistCheck, type ChecklistStrings } from './checklist-item-row'
import { setMyTaskItemTicked, toggleMyTaskDone } from '../actions'

export interface MyTask {
  id: string
  name: string
  description: string | null
  color: string | null
  stageName: string
  starts_at: string | null
  deadline: string
  /** The task's done tick, in the same shape as a shift checklist item's. */
  doneCheck: ChecklistCheck | null
  /** The other officials on the task, by name. */
  coAssignees: string[]
  /** N86: check-off items in order, each tick in a shift checklist item's shape. */
  items: { id: string; label: string; check: ChecklistCheck | null }[]
}

export interface MyTasksStrings {
  title: string
  overdue: string
  /** Carries `{{names}}`. */
  withYou: string
  markDone: string
  /** Carries `{{name}}` and `{{time}}`, like checklistStrings.checkedBy. */
  doneBy: string
  /** N86. Carries `{{ticked}}` and `{{total}}`. */
  itemProgress: string
  /** Shown over the list when the event is archived. */
  archived: string
}

interface Props {
  tasks: MyTask[]
  tenantSlug: string
  currentUserId: string | null
  strings: MyTasksStrings
  checklistStrings: ChecklistStrings
  /** An archived event: every tick shows greyed out and can't be changed. */
  locked?: boolean
}

/**
 * A tick as it stands, greyed out and not a control — for an archived event,
 * where ChecklistItemRow (which has no disabled state) would still accept a
 * tap the database then refuses.
 */
function LockedRow({
  label,
  check,
  checkedBy,
  someone,
  strike,
}: {
  label: string
  check: ChecklistCheck | null
  checkedBy: string
  someone: string
  strike: boolean
}) {
  const language = useLanguage()
  return (
    <li className="flex items-start gap-2.5 opacity-60">
      <input
        type="checkbox"
        checked={check !== null}
        disabled
        readOnly
        aria-label={label}
        className="mt-0.5 h-4 w-4 shrink-0 cursor-not-allowed rounded border-gray-300 text-primary"
      />
      <span className="min-w-0 flex-1">
        <span
          className={`block text-sm ${check && strike ? 'text-gray-400 line-through' : 'text-gray-700'}`}
        >
          {label}
        </span>
        {check ? (
          <span className="mt-0.5 block text-xs text-gray-400">
            {checkedBy.replace('{{name}}', check.actorName ?? someone).replace(
              '{{time}}',
              new Date(check.checked_at).toLocaleTimeString(dateLocaleFor(language), {
                hour: '2-digit',
                minute: '2-digit',
                timeZone: 'UTC',
              })
            )}
          </span>
        ) : null}
      </span>
    </li>
  )
}

/**
 * N72: the official's tasks, in their own block below the shifts. Every task
 * of the event they are on, not only the selected day's — a task is due by a
 * deadline, not worked on a day, and an undone one from yesterday still
 * needs doing.
 *
 * A task is one checkbox. Its tick renders through ChecklistItemRow, so it
 * behaves exactly like an item on a shift's checklist: optimistic tick,
 * "done by Anna 14:02", and a confirm before clearing a colleague's tick.
 *
 * N86: a task with check-off items shows one such row per item instead, and
 * its done state becomes plain text — ticking the last item is what marks it
 * done.
 */
export function MyTasks({
  tasks,
  tenantSlug,
  currentUserId,
  strings,
  checklistStrings,
  locked = false,
}: Props) {
  const language = useLanguage()

  if (tasks.length === 0) return null

  const colors = workAreaColorMap(tasks.map((task) => ({ id: task.id, color: task.color })))

  return (
    <section aria-labelledby="my-tasks-heading" className="mt-8">
      <h2 id="my-tasks-heading" className="section-label mb-3">
        {strings.title}
      </h2>
      {locked ? (
        <p className="mb-3 rounded-lg bg-status-neutral-bg px-3 py-2 text-sm text-status-neutral-text">
          {strings.archived}
        </p>
      ) : null}
      <div className="flex flex-col gap-3">
        {tasks.map((task) => {
          const color: WorkAreaColor = colors.get(task.id) ?? WORK_AREA_COLORS[0]
          const done = task.doneCheck !== null
          const ticked = task.items.filter((item) => item.check !== null).length
          const overdue = isOverdue({ done, deadline: task.deadline })

          return (
            <AppCard
              key={task.id}
              className="card-accent-left-themed"
              bodyClassName="px-4 py-3"
              style={{ '--card-accent': color.bg } as CSSProperties}
            >
              <p
                className={`text-sm font-semibold ${done ? 'text-gray-400 line-through' : 'text-gray-900'}`}
              >
                {task.name}
              </p>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-gray-500">
                <span>
                  {task.stageName} · {formatTaskWhen(task, language)}
                </span>
                {overdue ? (
                  <span className="rounded-full bg-status-pending-bg px-2 py-0.5 text-xs font-medium text-status-pending-text">
                    {strings.overdue}
                  </span>
                ) : null}
              </div>
              {task.description ? (
                <p className="mt-1 text-xs text-gray-500">{task.description}</p>
              ) : null}
              {task.coAssignees.length > 0 ? (
                <p className="mt-1 text-xs text-gray-500">
                  {strings.withYou.replace('{{names}}', task.coAssignees.join(', '))}
                </p>
              ) : null}

              {task.items.length > 0 ? (
                <>
                  <p className="mt-3 border-t border-gray-100 pt-3 text-xs font-medium text-gray-500">
                    {strings.itemProgress
                      .replace('{{ticked}}', String(ticked))
                      .replace('{{total}}', String(task.items.length))}
                    {done ? (
                      <span className="text-status-ok-text"> · {strings.markDone}</span>
                    ) : null}
                  </p>
                  <ul className="mt-2 flex flex-col gap-2.5 pl-3">
                    {task.items.map((item) =>
                      locked ? (
                        <LockedRow
                          key={item.id}
                          label={item.label}
                          check={item.check}
                          checkedBy={checklistStrings.checkedBy}
                          someone={checklistStrings.someone}
                          strike
                        />
                      ) : (
                        <ChecklistItemRow
                          key={item.id}
                          todo={{
                            id: item.id,
                            instruction_text: item.label,
                            position: 0,
                            item_type: 'checkbox',
                          }}
                          check={item.check}
                          color={color}
                          tenantSlug={tenantSlug}
                          onToggle={(checked) =>
                            setMyTaskItemTicked({ tenantSlug, id: item.id, checked })
                          }
                          currentUserId={currentUserId}
                          strings={checklistStrings}
                        />
                      )
                    )}
                  </ul>
                </>
              ) : (
                <ul className="mt-3 border-t border-gray-100 pt-3">
                  {locked ? (
                    <LockedRow
                      label={strings.markDone}
                      check={task.doneCheck}
                      checkedBy={strings.doneBy}
                      someone={checklistStrings.someone}
                      strike={false}
                    />
                  ) : (
                    <ChecklistItemRow
                      todo={{
                        id: task.id,
                        instruction_text: strings.markDone,
                        position: 0,
                        item_type: 'checkbox',
                      }}
                      check={task.doneCheck}
                      color={color}
                      tenantSlug={tenantSlug}
                      onToggle={(checked) => toggleMyTaskDone({ tenantSlug, id: task.id, checked })}
                      strikeWhenChecked={false}
                      currentUserId={currentUserId}
                      strings={{ ...checklistStrings, checkedBy: strings.doneBy }}
                    />
                  )}
                </ul>
              )}
            </AppCard>
          )
        })}
      </div>
    </section>
  )
}
