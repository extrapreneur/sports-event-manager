import { checkReadCeiling } from '@/lib/db/bounded-read'
import type { createSupabaseServerClient } from '@/lib/supabase/server'

type SupabaseClient = Awaited<ReturnType<typeof createSupabaseServerClient>>

/**
 * Most check-off items one task shows. Not a product limit (the DB has none):
 * a guard-rail so one runaway task cannot blow up the page. One row past it
 * is read so checkReadCeiling can tell a full list from a truncated one.
 */
export const TASK_ITEM_CEILING = 100

/** One check-off item (N86) and its tick, if ticked. */
export interface TaskItem {
  id: string
  label: string
  ticked: boolean
  /** Null once the account is gone; with currentUserId it tells "you ticked this" from "a colleague did". */
  tickedBy: string | null
  tickedByName: string | null
  tickedAt: string | null
}

/**
 * One task as the admin sees it: a row of the Tasks page and of the block
 * below SCHED-01, and everything the edit dialog opens with, so opening it
 * needs no second read.
 */
export interface TaskListItem {
  id: string
  name: string
  description: string | null
  color: string | null
  stage_id: string
  starts_at: string | null
  deadline: string
  done: boolean
  assigneeIds: string[]
  assigneeNames: string[]
  /** Check-off items in display order; empty for a task without them. */
  items: TaskItem[]
}

/** An official the task dialog can assign: a confirmed member of the event. */
export interface AssignableOfficial {
  id: string
  name: string
}

/**
 * An event's tasks, by deadline, through the admin's own session (RLS:
 * tenant_admin_manage_*). `stageId` narrows to one stage, as the scheduling
 * page does for the stage on screen.
 */
export async function fetchTaskListItems(
  supabase: SupabaseClient,
  tenantId: string,
  eventId: string,
  stageId?: string
): Promise<TaskListItem[]> {
  let query = supabase
    .from('tasks')
    .select(
      'id, name, description, color, stage_id, starts_at, deadline, done, task_assignees(official_id, officials!task_assignees_official_tenant_fkey(name)), task_items(id, label, position, task_item_ticks(ticked_by, ticked_by_name, ticked_at))'
    )
    .eq('event_id', eventId)
    .eq('tenant_id', tenantId)
  if (stageId) query = query.eq('stage_id', stageId)

  const { data, error } = await query
    .order('deadline', { ascending: true })
    .order('position', { referencedTable: 'task_items', ascending: true })
    .limit(TASK_ITEM_CEILING + 1, { referencedTable: 'task_items' })
  if (error) throw error

  return (data ?? []).map((task) => {
    const assignees = [...(task.task_assignees ?? [])].sort((a, b) =>
      (a.officials?.name ?? '').localeCompare(b.officials?.name ?? '')
    )
    return {
      id: task.id,
      name: task.name,
      description: task.description,
      color: task.color,
      stage_id: task.stage_id,
      starts_at: task.starts_at,
      deadline: task.deadline,
      done: task.done,
      assigneeIds: assignees.map((a) => a.official_id),
      assigneeNames: assignees.map((a) => a.officials?.name ?? '').filter(Boolean),
      items: toTaskItems(task.task_items ?? [], { tenantId, eventId, taskId: task.id }),
    }
  })
}

interface TaskItemRow {
  id: string
  label: string
  // An array per the generated types (the FK to task_items is composite, so
  // PostgREST does not see it as one-to-one), but item_id is the tick's
  // primary key — accept a single object too rather than trust that.
  task_item_ticks: TickRow[] | TickRow | null
}

interface TickRow {
  ticked_by: string | null
  ticked_by_name: string | null
  ticked_at: string
}

/**
 * Embedded item rows → TaskItem, capped at TASK_ITEM_CEILING. Shared with the
 * official's My tasks read, which embeds the same shape.
 */
export function toTaskItems(
  rows: TaskItemRow[],
  context: { tenantId: string; eventId: string; taskId: string; page?: string }
): TaskItem[] {
  const { page = 'tasks/_load-list', ...rest } = context
  return checkReadCeiling(rows, {
    ceiling: TASK_ITEM_CEILING,
    page,
    message: 'Task check-off items hit their read ceiling — the list is truncated',
    context: rest,
  }).map((item) => {
    const ticks = item.task_item_ticks
    const tick = (Array.isArray(ticks) ? ticks[0] : ticks) ?? null
    return {
      id: item.id,
      label: item.label,
      ticked: tick !== null,
      tickedBy: tick?.ticked_by ?? null,
      tickedByName: tick?.ticked_by_name ?? null,
      tickedAt: tick?.ticked_at ?? null,
    }
  })
}

/**
 * The officials a task can be given to: confirmed members of this event — the
 * same rule save_task enforces.
 */
export async function fetchAssignableOfficials(
  supabase: SupabaseClient,
  tenantId: string,
  eventId: string
): Promise<AssignableOfficial[]> {
  const { data, error } = await supabase
    .from('officials')
    .select('id, name, official_events!inner(event_id)')
    .eq('tenant_id', tenantId)
    .eq('invite_status', 'confirmed')
    .eq('official_events.event_id', eventId)
    .order('name', { ascending: true })

  if (error) throw error
  return (data ?? []).map((o) => ({ id: o.id, name: o.name }))
}
