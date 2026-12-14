'use client'

import { useId, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Chip } from '@heroui/react'
import { AppCard } from '@/components/ui/app-card'
import { LinkButton } from '@/components/ui/link-button'
import { useTranslation } from '@/lib/i18n/client'
import { useLanguage } from '@/components/i18n-provider'
import { useAdminEventPath } from '@/lib/hooks/use-admin-event-path'
import { WORK_AREA_COLORS, workAreaColorMap, workAreaDotColor } from '@/lib/theme/work-area-colors'
import { DoneToggle } from '../../tasks/_components/done-toggle'
import { TaskDialog } from '../../tasks/_components/task-dialog'
import { TaskItemList, TaskItemsToggle } from '../../tasks/_components/task-item-list'
import { formatTaskWhen, isOverdue } from '@/lib/tasks/time'
import type { AssignableOfficial, TaskListItem } from '../../tasks/_load-list'

/** The block's id, for the grid's "tasks below" link. */
export const STAGE_TASKS_ANCHOR = 'stage-tasks'

interface Props {
  tenantId: string
  eventId: string
  stageId: string
  stageName: string
  tasks: TaskListItem[]
  /** For the add/edit dialog. Not needed on the read-only phone view. */
  officials?: AssignableOfficial[]
  /** The stage's start, so the dialog's calendars open on it (B37). Dialog only. */
  stageStart?: string | null
  /**
   * The phone view of SCHED-01 is view-only: the done state shows as text
   * instead of a tick, and there is no "Add task" and no dialog.
   */
  readOnly?: boolean
  /** An archived event: ticks and edits greyed out (the layout's banner says why). */
  locked?: boolean
}

/**
 * N72: the selected stage's tasks, in their own block below the grid. Tasks
 * are not shifts, so they never enter the grid itself; this is where an admin
 * planning the day sees what else is due on the stage. All the stage's tasks,
 * not only the selected day's — a deadline on day 1 still matters on day 2
 * while it is not done.
 */
export function StageTasksBlock({
  tenantId,
  eventId,
  stageId,
  stageName,
  tasks,
  officials = [],
  stageStart = null,
  readOnly = false,
  locked = false,
}: Props) {
  const { t } = useTranslation('admin')
  const router = useRouter()
  const language = useLanguage()
  const eventPath = useAdminEventPath()
  // The page mounts this block twice (phone and desktop): ids must differ per instance.
  const baseId = useId()
  // undefined: closed. null: adding. A task: editing it.
  const [dialogTask, setDialogTask] = useState<TaskListItem | null | undefined>(undefined)
  // N86: which tasks have their check-off items folded open.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())

  function toggleExpanded(taskId: string) {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(taskId)) next.delete(taskId)
      else next.add(taskId)
      return next
    })
  }

  const colors = useMemo(
    () => workAreaColorMap(tasks.map((task) => ({ id: task.id, color: task.color }))),
    [tasks]
  )

  return (
    <AppCard
      as="section"
      id={readOnly ? undefined : STAGE_TASKS_ANCHOR}
      className="mt-8 scroll-mt-6"
      bodyClassName="p-0"
    >
      <div className="flex items-center justify-between gap-4 border-b border-edge px-6 py-4">
        <div className="flex items-baseline gap-3">
          <h2 className="font-display text-[17px] font-bold tracking-tight text-ink">
            {t('tasks.blockTitle', { stage: stageName })}
          </h2>
          <span className="text-[13px] text-ink-muted">
            {t('tasks.taskCount', { count: tasks.length })}
          </span>
        </div>
        <LinkButton size="sm" onPress={() => router.push(eventPath('tasks'))}>
          {t('tasks.manageTasks')}
        </LinkButton>
      </div>

      <>
        {tasks.length === 0 ? (
          <p className="px-6 py-5 text-[15px] text-ink-soft">{t('tasks.noTasksOnStage')}</p>
        ) : (
          <ul className="divide-y divide-edge-soft">
            {tasks.map((task) => {
              const overdue = isOverdue(task)
              const color = colors.get(task.id) ?? WORK_AREA_COLORS[0]
              const hasItems = task.items.length > 0
              const isExpanded = hasItems && expanded.has(task.id)
              const itemsId = `${baseId}-${task.id}`
              return (
                <li key={task.id} className="px-6 py-3">
                  <div className="flex items-center gap-4">
                    <span
                      aria-hidden="true"
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{
                        backgroundColor: workAreaDotColor(color),
                      }}
                    />
                    <div className="min-w-0 flex-1">
                      {readOnly ? (
                        <span
                          className={`text-[15px] font-medium ${
                            task.done ? 'text-ink-muted line-through' : 'text-ink'
                          }`}
                        >
                          {task.name}
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setDialogTask(task)}
                          className={`text-left text-[15px] font-medium hover:underline ${
                            task.done ? 'text-ink-muted line-through' : 'text-ink'
                          }`}
                        >
                          {task.name}
                        </button>
                      )}
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-ink-soft">
                        <span>{formatTaskWhen(task, language)}</span>
                        {overdue && (
                          <Chip
                            size="sm"
                            variant="flat"
                            className="bg-status-pending-bg font-medium text-status-pending-text"
                          >
                            {t('tasks.overdue')}
                          </Chip>
                        )}
                        {task.assigneeNames.length > 0 && (
                          <span className="truncate">{task.assigneeNames.join(', ')}</span>
                        )}
                      </div>
                    </div>
                    {/* Items are read-only here for everyone: ticking happens on
                      the Tasks page and in My tasks. */}
                    {hasItems ? (
                      <TaskItemsToggle
                        items={task.items}
                        taskName={task.name}
                        expanded={isExpanded}
                        controls={itemsId}
                        onToggle={() => toggleExpanded(task.id)}
                      />
                    ) : readOnly ? (
                      task.done && (
                        <span className="text-[13px] font-medium text-status-ok-text">
                          {t('tasks.colDone')}
                        </span>
                      )
                    ) : (
                      <DoneToggle tenantId={tenantId} task={task} locked={locked} />
                    )}
                  </div>
                  {isExpanded ? (
                    <div className="mt-2.5">
                      <TaskItemList
                        id={itemsId}
                        items={task.items}
                        color={color}
                        mode="readOnly"
                        locked={locked}
                      />
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}

        {!readOnly && (
          <div className="flex justify-end border-t border-edge px-6 py-3">
            <LinkButton onPress={() => setDialogTask(null)} isDisabled={locked}>
              + {t('tasks.addTask')}
            </LinkButton>
          </div>
        )}
      </>

      {!readOnly && dialogTask !== undefined && (
        <TaskDialog
          key={dialogTask?.id ?? 'new'}
          tenantId={tenantId}
          eventId={eventId}
          stageId={stageId}
          stageName={stageName}
          stageStart={stageStart}
          officials={officials}
          stageTasks={tasks}
          task={dialogTask}
          onClose={() => setDialogTask(undefined)}
          locked={locked}
        />
      )}
    </AppCard>
  )
}
