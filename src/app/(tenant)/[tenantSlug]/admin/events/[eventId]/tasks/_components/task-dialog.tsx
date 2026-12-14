'use client'

import { useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { ChevronDown, ChevronUp } from 'lucide-react'
import {
  Checkbox,
  // The item rows use HeroUI's own borderless Input, as the work area
  // checklist editor does (todos-editor.tsx) — the form-fields wrapper adds a
  // field border these flat rows must not have. Every other field here still
  // comes from form-fields.
  Input as RowInput,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  SelectItem,
} from '@heroui/react'
import { CalendarDateTime, type DateValue } from '@internationalized/date'
import { Button } from '@/components/ui/button'
import { ModalForm } from '@/components/ui/modal-form'
import { LinkButton } from '@/components/ui/link-button'
import { DatePicker, Input, Select, Textarea } from '@/components/ui/form-fields'
import ConfirmDialog from '@/components/confirm-dialog'
import { useTranslation } from '@/lib/i18n/client'
import { toastError } from '@/lib/toast'
import { firstFreeWorkAreaColor } from '@/lib/theme/work-area-colors'
import { isoToWallClock } from '@/lib/tasks/time'
import {
  addDraft,
  TASK_ITEM_CEILING,
  dropBlankDraft,
  moveDraft,
  removeDraft,
  toDrafts,
  toItemsPayload,
  updateDraft,
  type ItemDraft,
} from '@/lib/tasks/item-drafts'
import { ColorPicker } from '../../workstations/_components/color-picker'
import { deleteTask, saveTask } from '../actions'
import type { AssignableOfficial, TaskListItem } from '../_load-list'

// N72: add and edit a task in a dialog over the list it was opened from —
// the Tasks page or the block below the scheduling grid. Deliberately not the
// work area form: a task is a name, deadline and assignees plus an optional
// list of check-off items, with item rows styled after the work area
// checklist editor.

// 'YYYY-MM-DDTHH:mm' wall clock ⇄ CalendarDateTime, as in the stage editor:
// zone-less, so the picker never shifts a time by the browser's offset.
function parseWallClock(raw: string | null): CalendarDateTime | null {
  if (!raw) return null
  const [datePart, timePart] = raw.split('T')
  const [y, m, d] = datePart.split('-').map(Number)
  const [h, min] = (timePart ?? '00:00').split(':').map(Number)
  if (!y || !m || !d) return null
  return new CalendarDateTime(y, m, d, h || 0, min || 0)
}

function toWallClock(value: DateValue | null): string | null {
  if (!value) return null
  const cdt = value as CalendarDateTime
  const pad = (n: number, width = 2) => String(n).padStart(width, '0')
  return `${pad(cdt.year, 4)}-${pad(cdt.month)}-${pad(cdt.day)}T${pad(cdt.hour ?? 0)}:${pad(cdt.minute ?? 0)}`
}

interface Props {
  tenantId: string
  eventId: string
  stageId: string
  stageName: string
  /** The stage's start (ISO, wall-clock UTC), or null when it has none. */
  stageStart: string | null
  officials: AssignableOfficial[]
  /** The stage's tasks, for which colours are already taken. */
  stageTasks: TaskListItem[]
  /** Null adds a new task to the stage. */
  task: TaskListItem | null
  onClose: () => void
  /** An archived event: the dialog opens to read, but nothing in it can be saved. */
  locked?: boolean
}

interface FormErrors {
  name?: string
  deadline?: string
  startsAt?: string
}

export function TaskDialog({
  tenantId,
  eventId,
  stageId,
  stageName,
  stageStart,
  officials,
  stageTasks,
  task,
  onClose,
  locked = false,
}: Props) {
  const { t } = useTranslation('admin')
  const router = useRouter()
  const isEdit = task !== null
  // B37: an empty Start/Deadline opens its calendar on the stage, not today.
  // A placeholder only — deliberately no minValue/maxValue: tasks are often
  // due well before the stage ("order bibs" weeks ahead), so every date stays
  // pickable. A filled field still opens on its own value.
  const stagePlaceholder = parseWallClock(isoToWallClock(stageStart)) ?? undefined

  const takenBy = stageTasks
    .filter((other) => other.id !== task?.id && other.color)
    .map((other) => ({ color: other.color!, name: other.name }))

  const [color, setColor] = useState<string | null>(
    task ? task.color : firstFreeWorkAreaColor(takenBy.map((entry) => entry.color)).name
  )
  const [name, setName] = useState(task?.name ?? '')
  const [description, setDescription] = useState(task?.description ?? '')
  const [startsAt, setStartsAt] = useState<string | null>(isoToWallClock(task?.starts_at ?? null))
  const [deadline, setDeadline] = useState<string | null>(isoToWallClock(task?.deadline ?? null))
  const [assigneeIds, setAssigneeIds] = useState<string[]>(task?.assigneeIds ?? [])
  const [done, setDone] = useState(task?.done ?? false)
  // N86: structure only — ticks live on the list, where they can't race this
  // save. A move changes local order until Save; every row keeps its id, so a
  // reordered or relabelled item keeps its tick.
  const [items, setItems] = useState<ItemDraft[]>(() => toDrafts(task?.items ?? []))
  const nextItemKey = useRef(0)
  const focusItemKey = useRef<string | null>(null)
  const [errors, setErrors] = useState<FormErrors>({})
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [isSaving, startSave] = useTransition()
  const [isDeleting, startDelete] = useTransition()
  const isBusy = isSaving || isDeleting
  // Both are 'YYYY-MM-DDTHH:mm', so string order is time order.
  const startAfterDeadline = !!startsAt && !!deadline && startsAt > deadline

  function validate(): boolean {
    const next: FormErrors = {}
    if (!name.trim()) next.name = t('tasks.nameRequired')
    if (!deadline) next.deadline = t('tasks.deadlineRequired')
    else if (startAfterDeadline) next.startsAt = t('tasks.startAfterDeadline')
    setErrors(next)
    return Object.keys(next).length === 0
  }

  // Run when focus leaves Start or Deadline, not on every change: a date typed
  // segment by segment passes through wrong orders on its way (B42), so a live
  // check would flash red mid-entry. Save still runs the full validate().
  function checkOrder() {
    if (startAfterDeadline) {
      setErrors((prev) => ({ ...prev, startsAt: t('tasks.startAfterDeadline') }))
    }
  }

  function addItem() {
    if (items.length >= TASK_ITEM_CEILING) return
    const key = `new-${nextItemKey.current++}`
    focusItemKey.current = key
    setItems((prev) => addDraft(prev, key))
  }

  // By key, not by the index the row rendered with: clicking Remove on a
  // blank row blurs it first, and that blur has already dropped the row by
  // the time Remove runs — an index would then hit its neighbour.
  function editItem(key: string, change: (prev: ItemDraft[], at: number) => ItemDraft[]) {
    setItems((prev) => {
      const at = prev.findIndex((draft) => draft.key === key)
      return at === -1 ? prev : change(prev, at)
    })
  }

  function handleSave() {
    if (locked) return
    if (!validate()) return
    startSave(async () => {
      const result = await saveTask({
        tenantId,
        eventId,
        taskId: task?.id ?? null,
        stageId: task?.stage_id ?? stageId,
        name,
        description,
        color,
        startsAt,
        deadline: deadline!,
        done,
        assigneeIds,
        items: toItemsPayload(items),
      })
      if (result.error) {
        toastError(result.error)
        return
      }
      router.refresh()
      onClose()
    })
  }

  function confirmDelete() {
    if (!task) return
    setDeleteDialogOpen(false)
    startDelete(async () => {
      const result = await deleteTask({ tenantId, taskId: task.id })
      if (result.error) {
        toastError(result.error)
        return
      }
      router.refresh()
      onClose()
    })
  }

  return (
    <>
      <Modal
        isOpen
        onOpenChange={(open) => !open && !isBusy && onClose()}
        // A click outside or Escape (which also folds the colour palette)
        // must not throw away what was typed; Cancel and × still close.
        isDismissable={false}
        isKeyboardDismissDisabled
        size="lg"
        scrollBehavior="inside"
        classNames={{ base: 'bg-gray-50' }}
      >
        <ModalContent>
          <ModalForm onSubmit={handleSave} isDisabled={isBusy}>
            <ModalHeader className="flex flex-col gap-0.5">
              <span className="text-[17px] font-semibold text-ink">
                {isEdit ? t('tasks.editTitle') : t('tasks.addTitle')}
              </span>
              <span className="text-[13px] font-normal text-ink-muted">{stageName}</span>
            </ModalHeader>

            <ModalBody className="gap-5">
              <ColorPicker
                value={color}
                takenBy={takenBy}
                onChange={setColor}
                hint={t('tasks.colorHint')}
              />

              <Input
                label={t('tasks.titleLabel')}
                isRequired
                value={name}
                onValueChange={(value) => {
                  setName(value)
                  if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }))
                }}
                placeholder={t('tasks.namePlaceholder')}
                isInvalid={!!errors.name}
                errorMessage={errors.name}
              />

              <Textarea
                label={t('tasks.notesLabel')}
                value={description}
                onValueChange={setDescription}
                minRows={2}
              />

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <DatePicker
                    label={t('tasks.startLabel')}
                    granularity="minute"
                    hourCycle={24}
                    value={parseWallClock(startsAt)}
                    placeholderValue={stagePlaceholder}
                    onChange={(value) => {
                      setStartsAt(toWallClock(value))
                      setErrors((prev) => ({ ...prev, startsAt: undefined }))
                    }}
                    onBlur={checkOrder}
                    isInvalid={!!errors.startsAt}
                    errorMessage={errors.startsAt}
                  />
                  {startsAt && (
                    <LinkButton
                      size="sm"
                      className="mt-1"
                      onPress={() => {
                        // No start, nothing to be out of order: drop its error too.
                        setStartsAt(null)
                        setErrors((prev) => ({ ...prev, startsAt: undefined }))
                      }}
                    >
                      {t('tasks.clearStart')}
                    </LinkButton>
                  )}
                </div>
                <DatePicker
                  label={t('tasks.deadlineLabel')}
                  granularity="minute"
                  hourCycle={24}
                  isRequired
                  value={parseWallClock(deadline)}
                  placeholderValue={stagePlaceholder}
                  onChange={(value) => {
                    setDeadline(toWallClock(value))
                    setErrors((prev) => ({ ...prev, deadline: undefined, startsAt: undefined }))
                  }}
                  onBlur={checkOrder}
                  isInvalid={!!errors.deadline}
                  errorMessage={errors.deadline}
                />
              </div>

              {officials.length === 0 ? (
                <p className="text-[14px] text-ink-soft">{t('tasks.noOfficials')}</p>
              ) : (
                <Select
                  label={t('tasks.assigneesLabel')}
                  description={t('tasks.assigneesHint')}
                  selectionMode="multiple"
                  selectedKeys={assigneeIds}
                  onSelectionChange={(keys) =>
                    setAssigneeIds(
                      Array.from(keys).filter((k): k is string => typeof k === 'string')
                    )
                  }
                >
                  {officials.map((official) => (
                    <SelectItem key={official.id}>{official.name}</SelectItem>
                  ))}
                </Select>
              )}

              {/* N86: the work area editor's look (todos-editor.tsx) plus the
                  info sections' ▲▼ (info-sections-editor.tsx). */}
              <section aria-labelledby="task-items-heading">
                <h3 id="task-items-heading" className="text-[14px] font-medium text-ink">
                  {t('tasks.itemsHeading')}
                </h3>
                <p className="mb-2 text-[13px] text-ink-muted">{t('tasks.itemsHint')}</p>
                {items.length > 0 ? (
                  <div className="mb-2 overflow-hidden rounded-lg border border-edge bg-white">
                    <ul className="divide-y divide-edge-soft">
                      {items.map((item, i) => {
                        const name = item.label.trim() || t('tasks.itemsHeading')
                        return (
                          <li key={item.key} className="flex items-center gap-2 py-1.5 pl-1 pr-3">
                            <div className="flex shrink-0 flex-col">
                              <button
                                type="button"
                                onClick={() =>
                                  editItem(item.key, (prev, at) => moveDraft(prev, at, -1))
                                }
                                disabled={i === 0 || isBusy || locked}
                                aria-label={t('tasks.itemMoveUp', { label: name })}
                                className="flex size-6 items-center justify-center rounded-md text-ink-faint hover:bg-black/5 hover:text-tenant-primary disabled:opacity-30 disabled:hover:bg-transparent"
                              >
                                <ChevronUp width={14} height={14} aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  editItem(item.key, (prev, at) => moveDraft(prev, at, 1))
                                }
                                disabled={i === items.length - 1 || isBusy || locked}
                                aria-label={t('tasks.itemMoveDown', { label: name })}
                                className="flex size-6 items-center justify-center rounded-md text-ink-faint hover:bg-black/5 hover:text-tenant-primary disabled:opacity-30 disabled:hover:bg-transparent"
                              >
                                <ChevronDown width={14} height={14} aria-hidden="true" />
                              </button>
                            </div>
                            <RowInput
                              ref={(el) => {
                                if (el && focusItemKey.current === item.key) {
                                  focusItemKey.current = null
                                  setTimeout(() => el.focus(), 0)
                                }
                              }}
                              type="text"
                              value={item.label}
                              onChange={(e) => {
                                const label = e.target.value
                                editItem(item.key, (prev, at) => updateDraft(prev, at, label))
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  // Enter adds the next row, never submits the dialog.
                                  e.preventDefault()
                                  addItem()
                                }
                              }}
                              onBlur={() => editItem(item.key, dropBlankDraft)}
                              placeholder={t('tasks.itemPlaceholder')}
                              aria-label={t('tasks.itemsHeading')}
                              maxLength={500}
                              isDisabled={locked}
                              classNames={{
                                base: 'flex-1',
                                inputWrapper:
                                  '!bg-transparent data-[hover=true]:!bg-transparent group-data-[focus=true]:!bg-transparent shadow-none px-2 py-0 h-auto !min-h-0',
                                input: 'text-sm text-gray-900 placeholder:text-gray-400 truncate',
                              }}
                            />
                            <LinkButton
                              size="sm"
                              tone="danger"
                              onPress={() => editItem(item.key, removeDraft)}
                              isDisabled={isBusy || locked}
                            >
                              {t('actions.remove', { ns: 'common' })}
                            </LinkButton>
                          </li>
                        )
                      })}
                    </ul>
                  </div>
                ) : null}
                <LinkButton
                  onPress={addItem}
                  isDisabled={isBusy || locked || items.length >= TASK_ITEM_CEILING}
                >
                  {t('tasks.addItem')}
                </LinkButton>
              </section>

              {/* N86: a single-entry task's own done box. With items there is
                  none — the task is done when they are all ticked, and
                  saveTask ignores `done` then. Sized to the field labels
                  above, not HeroUI's 16px default. */}
              {items.length === 0 ? (
                <Checkbox
                  size="sm"
                  isSelected={done}
                  onValueChange={setDone}
                  isDisabled={locked}
                  classNames={{ label: 'text-[14px] text-ink' }}
                >
                  {t('tasks.doneLabel')}
                </Checkbox>
              ) : null}
            </ModalBody>

            <ModalFooter className="items-center">
              {isEdit && (
                <LinkButton
                  tone="danger"
                  className="mr-auto"
                  onPress={() => setDeleteDialogOpen(true)}
                  isDisabled={isBusy || locked}
                >
                  {t('tasks.delete')}
                </LinkButton>
              )}
              <Button variant="light" onPress={onClose} isDisabled={isBusy}>
                {t('actions.cancel', { ns: 'common' })}
              </Button>
              <Button
                type="submit"
                color="primary"
                isDisabled={isBusy || locked}
                isLoading={isSaving}
              >
                {isSaving ? t('tasks.saving') : t('tasks.save')}
              </Button>
            </ModalFooter>
          </ModalForm>
        </ModalContent>
      </Modal>

      {isEdit && (
        <ConfirmDialog
          open={deleteDialogOpen}
          title={t('tasks.delete')}
          body={t('tasks.deleteConfirm')}
          cancelLabel={t('actions.cancel', { ns: 'common' })}
          confirmLabel={t('actions.delete', { ns: 'common' })}
          onCancel={() => setDeleteDialogOpen(false)}
          onConfirm={confirmDelete}
          destructive
        />
      )}
    </>
  )
}
