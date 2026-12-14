'use server'

import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { hasAdminAccessToTenant } from '@/lib/auth/tenant'
import { logger } from '@/lib/logger'
import { translateDbError } from '@/lib/actions/db-error-message'
import { translateActionError as tError } from '@/lib/actions/action-error'
import { adminEventRoutePattern } from '@/lib/events/paths'
import { WORK_AREA_COLORS } from '@/lib/theme/work-area-colors'
import { wallClockToIso } from '@/lib/tasks/time'
import { taskHasItems } from '@/lib/tasks/task-has-items'
import { TASK_ITEM_CEILING } from '@/lib/tasks/item-drafts'

// N72. Every write goes through an RPC (migration 20261127152421): save_task
// writes the task, its done flag and its assignees in one transaction, and
// set_task_done (the list's tick) writes the flag together with its audit row. Delete is a plain
// DELETE under tenant_admin_manage_tasks, like deleting a work area.
//
// N86 (migration 20261211152730): the dialog saves through
// save_task_with_items, which runs save_task and the item list in one
// transaction, and a check-off item is ticked through set_task_item_ticked.

const uuidSchema = z.guid()
const wallClockSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
const paletteNameSchema = z.enum(WORK_AREA_COLORS.map((c) => c.name) as [string, ...string[]])
// The DB's own rule (save_task_items): a non-blank label of at most 500
// characters, and an id only for an item that already exists.
// The list is capped at TASK_ITEM_CEILING: reads show no more, and save_task_items
// deletes any item missing from the list, so a longer one would lose the rest.
const taskItemsSchema = z
  .array(z.object({ id: uuidSchema.nullable(), label: z.string().trim().min(1).max(500) }))
  .max(TASK_ITEM_CEILING)

export interface TaskItemInput {
  /** Null for an item added in this edit; an existing item keeps its id (and its tick). */
  id: string | null
  label: string
}

export interface SaveTaskInput {
  tenantId: string
  eventId: string
  /** Null creates a new task. */
  taskId: string | null
  stageId: string
  name: string
  description: string
  color: string | null
  /** 'YYYY-MM-DDTHH:mm' wall clock, or null for no start. */
  startsAt: string | null
  /** 'YYYY-MM-DDTHH:mm' wall clock. */
  deadline: string
  /** The dialog's done box. Ignored when `items` is non-empty: then the items decide. */
  done: boolean
  assigneeIds: string[]
  /** Check-off items in display order. An empty list removes every item. */
  items: TaskItemInput[]
}

export interface SaveTaskResult {
  id?: string
  error?: string
}

async function authorize(
  logLabel: string,
  tenantId: string
): Promise<
  | { supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>; tenantId: string }
  | { error: string }
> {
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) redirect('/login')

  const parsed = uuidSchema.safeParse(tenantId)
  if (!parsed.success) {
    logger.warn(`${logLabel}: invalid tenantId`, { tenantId })
    return { error: await tError('actionErrors.notAuthorized') }
  }

  if (!(await hasAdminAccessToTenant(user.id, parsed.data)))
    return { error: await tError('actionErrors.notAuthorized') }

  return { supabase, tenantId: parsed.data }
}

export async function saveTask(input: SaveTaskInput): Promise<SaveTaskResult> {
  const auth = await authorize('saveTask', input.tenantId)
  if ('error' in auth) return auth
  const { supabase, tenantId } = auth

  const name = input.name.trim()
  if (!name) return { error: await tError('actionErrors.invalidName') }

  if (
    !wallClockSchema.safeParse(input.deadline).success ||
    (input.startsAt !== null && !wallClockSchema.safeParse(input.startsAt).success)
  ) {
    logger.warn('saveTask: invalid time', { deadline: input.deadline, startsAt: input.startsAt })
    return { error: await tError('actionErrors.invalidRequest') }
  }

  const deadline = wallClockToIso(input.deadline)
  const startsAt = input.startsAt ? wallClockToIso(input.startsAt) : null
  if (startsAt && startsAt > deadline) {
    return { error: await tError('actionErrors.taskStartAfterDeadline') }
  }

  const color = paletteNameSchema.safeParse(input.color)

  // Blank rows are the dialog's to drop; dropping them here too keeps a stray
  // one from failing the whole save.
  const items = taskItemsSchema.safeParse(input.items.filter((item) => item.label.trim() !== ''))
  if (!items.success) {
    logger.warn('saveTask: invalid items', { issues: items.error.issues })
    return { error: await tError('actionErrors.invalidRequest') }
  }

  // N86: a task with items is done exactly when every item is ticked, so the
  // dialog's done box (hidden then) is ignored. Kept items: null leaves the
  // flag to the database, which flips it whenever "all ticked" flips. Only new
  // items: they are all unticked, so the task is not done — this is what
  // un-does a finished single-entry task that gets its first items.
  const done =
    items.data.length === 0 ? input.done : items.data.some((item) => item.id) ? null : false

  // The generated Args type marks every parameter non-null, but the function
  // takes null for p_task_id (create), p_description, p_color, p_starts_at
  // and p_done (leave the flag alone).
  const { data, error } = await supabase.rpc('save_task_with_items', {
    p_tenant_id: tenantId,
    p_event_id: input.eventId,
    p_task_id: input.taskId,
    p_stage_id: input.stageId,
    p_name: name,
    p_description: input.description.trim() || null,
    p_color: color.success ? color.data : null,
    p_starts_at: startsAt,
    p_deadline: deadline,
    p_done: done,
    p_assignee_ids: [...new Set(input.assigneeIds)],
    p_items: items.data,
  } as never)

  if (error)
    return {
      error: await translateDbError(
        'saveTask: save_task_with_items failed',
        error,
        'tasks.genericSaveError',
        {
          '23514': 'tasks.startAfterDeadline',
        }
      ),
    }

  revalidatePath(adminEventRoutePattern('tasks'), 'page')
  revalidatePath(adminEventRoutePattern('scheduling'), 'page')

  return { id: (data as { id: string }).id }
}

export interface DeleteTaskInput {
  tenantId: string
  taskId: string
}

export async function deleteTask(input: DeleteTaskInput): Promise<{ error?: string }> {
  const auth = await authorize('deleteTask', input.tenantId)
  if ('error' in auth) return auth
  const { supabase, tenantId } = auth

  const { error } = await supabase
    .from('tasks')
    .delete()
    .eq('id', input.taskId)
    .eq('tenant_id', tenantId)

  if (error)
    return {
      error: await translateDbError('deleteTask: delete failed', error, 'tasks.genericDeleteError'),
    }

  revalidatePath(adminEventRoutePattern('tasks'), 'page')
  revalidatePath(adminEventRoutePattern('scheduling'), 'page')

  return {}
}

export interface SetTaskDoneInput {
  tenantId: string
  taskId: string
  done: boolean
}

export interface SetTaskDoneResult {
  done?: boolean
  error?: string
}

export async function setTaskDone(input: SetTaskDoneInput): Promise<SetTaskDoneResult> {
  const auth = await authorize('setTaskDone', input.tenantId)
  if ('error' in auth) return auth
  const { supabase } = auth

  // N86: a task with items is done when they are all ticked, never by hand.
  const hasItems = await taskHasItems(supabase, input.taskId)
  if (hasItems === null) return { error: await tError('actionErrors.invalidRequest') }
  if (hasItems) return { error: await tError('actionErrors.taskDoneByItems') }

  const { data, error } = await supabase.rpc('set_task_done', {
    p_task_id: input.taskId,
    p_done: input.done,
  })

  if (error)
    return {
      error: await translateDbError(
        'setTaskDone: set_task_done failed',
        error,
        'tasks.genericSaveError'
      ),
    }

  revalidatePath(adminEventRoutePattern('tasks'), 'page')
  revalidatePath(adminEventRoutePattern('scheduling'), 'page')

  return { done: (data as { done: boolean }).done }
}

export interface SetTaskItemTickedInput {
  tenantId: string
  itemId: string
  ticked: boolean
}

/**
 * The admin's tick on a check-off item, from the Tasks list expansion. The
 * same RPC an assignee uses: it authorises admin or confirmed assignee, and
 * sets or reverts the task's done flag when "all ticked" flips.
 */
export async function setTaskItemTicked(
  input: SetTaskItemTickedInput
): Promise<{ error?: string }> {
  const auth = await authorize('setTaskItemTicked', input.tenantId)
  if ('error' in auth) return auth
  const { supabase } = auth

  const itemId = uuidSchema.safeParse(input.itemId)
  if (!itemId.success) {
    logger.warn('setTaskItemTicked: invalid itemId', { itemId: input.itemId })
    return { error: await tError('actionErrors.invalidRequest') }
  }

  const { error } = await supabase.rpc('set_task_item_ticked', {
    p_item_id: itemId.data,
    p_ticked: input.ticked,
  })

  if (error)
    return {
      error: await translateDbError(
        'setTaskItemTicked: set_task_item_ticked failed',
        error,
        'tasks.genericSaveError',
        // P0002 here means the item is gone (removed in another edit), not the
        // event: the shared default would say "event not found".
        { P0002: 'tasks.itemGone' }
      ),
    }

  revalidatePath(adminEventRoutePattern('tasks'), 'page')
  revalidatePath(adminEventRoutePattern('scheduling'), 'page')

  return {}
}
