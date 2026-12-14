import { logQueryError } from '@/lib/db/query-error'
import type { createSupabaseServerClient } from '@/lib/supabase/server'

type Client = Awaited<ReturnType<typeof createSupabaseServerClient>>

/**
 * N86: whether a task has check-off items. A task with items is done exactly
 * when every item is ticked, so its done flag is never set by hand: the
 * actions behind the done ticks ask this first and refuse. No screen offers
 * that tick on such a task; this guards the endpoint itself.
 *
 * Null when the read fails — the caller refuses rather than guess.
 */
export async function taskHasItems(supabase: Client, taskId: string): Promise<boolean | null> {
  const { count, error } = await supabase
    .from('task_items')
    .select('id', { count: 'exact', head: true })
    .eq('task_id', taskId)
  if (error) {
    logQueryError(error, { op: 'taskHasItems', table: 'task_items', kind: 'select' })
    return null
  }
  return (count ?? 0) > 0
}
