'use client'

import { Flag } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  Accordion,
  AccordionItem,
  Chip,
  Table,
  TableHeader,
  TableColumn,
  TableBody,
  TableRow,
  TableCell,
} from '@heroui/react'
import { Button } from '@/components/ui/button'
import { EmptyStateCard } from '@/components/ui/empty-state'
import { CARD_SURFACE } from '@/components/ui/card-styles'
import { LinkButton } from '@/components/ui/link-button'
import { useTranslation } from '@/lib/i18n/client'
import { useLanguage } from '@/components/i18n-provider'
import { useAdminEventPath } from '@/lib/hooks/use-admin-event-path'
import {
  WORK_AREA_COLORS,
  workAreaColorMap,
  workAreaDotColor,
  type WorkAreaColor,
} from '@/lib/theme/work-area-colors'
import { formatStageDate, type Stage } from '../../workstations/_utils'
import { formatTaskWhen, isOverdue } from '@/lib/tasks/time'
import { DoneToggle } from './done-toggle'
import { TaskItemList, TaskItemsToggle } from './task-item-list'
import { TaskDialog } from './task-dialog'
import type { AssignableOfficial, TaskListItem } from '../_load-list'

// N72. Laid out like the work areas list (one panel per stage, the same
// table look) so the two pages read as siblings. A separate component rather
// than a shared one for now: the shared stage-grouped shell is extracted in a
// later cleanup, once both pages exist and their common shape is proven.

const FALLBACK_COLOR: WorkAreaColor = WORK_AREA_COLORS[0]

interface Props {
  tenantId: string
  eventId: string
  stages: Stage[]
  tasks: TaskListItem[]
  officials: AssignableOfficial[]
  /** The admin, so clearing their own item tick needs no confirm. */
  currentUserId: string | null
  /** An archived event: ticks and edits greyed out (the layout's banner says why). */
  locked?: boolean
}

/** What the dialog is open on: a task to edit, or a stage to add one to. */
type DialogTarget = { stage: Stage; task: TaskListItem | null }

function StageTitle({ stage, count }: { stage: Stage; count: number }) {
  const { t } = useTranslation('admin')
  const language = useLanguage()
  const dateStr = formatStageDate(stage, language)

  return (
    <div className="flex w-full items-center gap-3">
      <span className="font-display text-[17px] font-bold tracking-tight text-ink">
        {stage.name}
      </span>
      <Chip
        size="sm"
        variant="flat"
        className={
          stage.stage_type === 'race'
            ? 'bg-tenant-accent-tint font-medium text-tenant-accent-tint-text'
            : 'bg-status-neutral-bg font-medium text-status-neutral-text'
        }
      >
        {stage.stage_type === 'race'
          ? t('eventConfig.stageTypeRace')
          : t('eventConfig.stageTypeNonRace')}
      </Chip>
      {/* Body text inside HeroUI's <h2> title: ask for the system stack back,
          as the work areas list does. */}
      {dateStr && <span className="font-sans text-[13px] text-ink-muted">{dateStr}</span>}
      <span className="ml-auto font-sans text-[13px] text-ink-muted">
        {t('tasks.taskCount', { count })}
      </span>
    </div>
  )
}

function StageContent({
  tenantId,
  currentUserId,
  locked,
  stage,
  tasks,
  colors,
  onOpen,
}: {
  tenantId: string
  currentUserId: string | null
  locked: boolean
  stage: Stage
  tasks: TaskListItem[]
  colors: Map<string, WorkAreaColor>
  onOpen: (target: DialogTarget) => void
}) {
  const { t } = useTranslation('admin')
  const language = useLanguage()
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

  return (
    <div>
      {tasks.length > 0 && (
        <Table
          removeWrapper
          aria-label={stage.name}
          classNames={{
            th: 'bg-status-neutral-bg text-[14px] font-medium text-ink-soft first:rounded-l-lg last:rounded-r-lg',
            td: 'py-4',
          }}
        >
          <TableHeader>
            <TableColumn>{t('tasks.nameLabel')}</TableColumn>
            <TableColumn>{t('tasks.colWhen')}</TableColumn>
            {/* Admin screens are web-first; on a phone the table keeps name,
                deadline and the tick, and the dialog has the rest. */}
            <TableColumn className="hidden md:table-cell">{t('tasks.colAssignees')}</TableColumn>
            <TableColumn align="end">{t('tasks.colDone')}</TableColumn>
          </TableHeader>
          <TableBody>
            {tasks.flatMap((task) => {
              const overdue = isOverdue(task)
              const color = colors.get(task.id) ?? FALLBACK_COLOR
              const hasItems = task.items.length > 0
              const isExpanded = hasItems && expanded.has(task.id)
              const itemsId = `task-items-${task.id}`
              const row = (
                <TableRow
                  key={task.id}
                  className="cursor-pointer"
                  onClick={() => onOpen({ stage, task })}
                >
                  <TableCell className="text-[15px] font-medium text-ink">
                    <span className="flex items-center gap-2.5">
                      <span
                        aria-hidden="true"
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{
                          backgroundColor: workAreaDotColor(color),
                        }}
                      />
                      <span className={task.done ? 'text-ink-muted line-through' : undefined}>
                        {task.name}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell className="text-[15px] text-ink-soft">
                    <span className="flex flex-wrap items-center gap-2">
                      {formatTaskWhen(task, language)}
                      {overdue && (
                        <Chip
                          size="sm"
                          variant="flat"
                          className="bg-status-pending-bg font-medium text-status-pending-text"
                        >
                          {t('tasks.overdue')}
                        </Chip>
                      )}
                    </span>
                  </TableCell>
                  <TableCell className="hidden text-[15px] text-ink-soft md:table-cell">
                    {task.assigneeNames.length > 0 ? task.assigneeNames.join(', ') : '—'}
                  </TableCell>
                  <TableCell className="text-right">
                    {/* A task with items is done when they are all ticked,
                        and has no done tick of its own anywhere. */}
                    {hasItems ? (
                      <TaskItemsToggle
                        items={task.items}
                        taskName={task.name}
                        expanded={isExpanded}
                        controls={itemsId}
                        onToggle={() => toggleExpanded(task.id)}
                      />
                    ) : (
                      <DoneToggle tenantId={tenantId} task={task} locked={locked} />
                    )}
                  </TableCell>
                </TableRow>
              )
              if (!isExpanded) return [row]
              // A full-width row under the task (decided 2026-12-14): the
              // table cannot wrap one row and its items in one box.
              return [
                row,
                <TableRow key={itemsId}>
                  <TableCell colSpan={4} className="pt-0">
                    {locked ? (
                      <TaskItemList
                        id={itemsId}
                        items={task.items}
                        color={color}
                        mode="readOnly"
                        locked
                      />
                    ) : (
                      <TaskItemList
                        id={itemsId}
                        items={task.items}
                        color={color}
                        mode="interactive"
                        tenantId={tenantId}
                        currentUserId={currentUserId}
                      />
                    )}
                  </TableCell>
                </TableRow>,
              ]
            })}
          </TableBody>
        </Table>
      )}
      <div className="mt-2 flex justify-end border-t border-edge pt-3">
        <LinkButton onPress={() => onOpen({ stage, task: null })} isDisabled={locked}>
          + {t('tasks.addTask')}
        </LinkButton>
      </div>
    </div>
  )
}

export default function TasksList({
  tenantId,
  eventId,
  stages,
  tasks,
  officials,
  currentUserId,
  locked = false,
}: Props) {
  const router = useRouter()
  const { t } = useTranslation('admin')
  const eventPath = useAdminEventPath()
  const [dialog, setDialog] = useState<DialogTarget | null>(null)

  const colors = useMemo(
    () => workAreaColorMap(tasks.map((task) => ({ id: task.id, color: task.color }))),
    [tasks]
  )

  if (stages.length === 0) {
    return (
      <div>
        <h1 className="page-title mb-6">{t('tasks.title')}</h1>
        <EmptyStateCard
          Icon={Flag}
          title={t('tasks.noStages')}
          description={t('tasks.noStagesHint')}
        >
          <Button variant="bordered" onPress={() => router.push(eventPath('event'))}>
            {t('workstations.goToEventConfig')}
          </Button>
        </EmptyStateCard>
      </div>
    )
  }

  return (
    <div>
      <h1 className="page-title mb-2">{t('tasks.title')}</h1>
      <p className="mb-6 text-[15px] text-ink-soft">{t('tasks.intro')}</p>
      <Accordion
        variant="splitted"
        defaultExpandedKeys={stages.map((s) => s.id)}
        itemClasses={{
          base: `${CARD_SURFACE} card-accent-primary px-6 py-1`,
          trigger: 'py-4',
          content: 'pb-4 pt-0',
        }}
        className="gap-4 px-0"
      >
        {stages.map((stage) => {
          const stageTasks = tasks.filter((task) => task.stage_id === stage.id)
          return (
            <AccordionItem
              key={stage.id}
              textValue={stage.name}
              title={<StageTitle stage={stage} count={stageTasks.length} />}
            >
              <StageContent
                tenantId={tenantId}
                currentUserId={currentUserId}
                locked={locked}
                stage={stage}
                tasks={stageTasks}
                colors={colors}
                onOpen={setDialog}
              />
            </AccordionItem>
          )
        })}
      </Accordion>
      {dialog && (
        <TaskDialog
          // Keyed so a second open starts from that task, not the last one's state.
          key={dialog.task?.id ?? `new-${dialog.stage.id}`}
          tenantId={tenantId}
          eventId={eventId}
          stageId={dialog.stage.id}
          stageName={dialog.stage.name}
          stageStart={dialog.stage.start_time}
          officials={officials}
          stageTasks={tasks.filter((task) => task.stage_id === dialog.stage.id)}
          task={dialog.task}
          onClose={() => setDialog(null)}
          locked={locked}
        />
      )}
    </div>
  )
}
