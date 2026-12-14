import { describe, it, expect, vi, beforeEach } from 'vitest'
import { setMyTaskItemTicked, toggleMyTaskDone } from './actions'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { getCurrentUser, getOfficialTenant } from '@/lib/auth/tenant'
import { revalidatePath } from 'next/cache'

// N72: the official's task ticks. The RPCs do the real authorisation (they
// check the caller is a confirmed assignee); these tests pin what the action
// itself owns — input validation, the tenant gate, which RPC it calls with
// what, and the revalidation.

vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: vi.fn(),
}))

vi.mock('@/lib/auth/tenant', () => ({
  getCurrentUser: vi.fn(),
  getOfficialTenant: vi.fn(),
}))

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}))

vi.mock('@/lib/actions/action-error', () => ({
  translateActionError: vi.fn(async (key: string) => key),
}))

const TASK_ID = '22222222-2222-2222-2222-222222222222'

let rpc: ReturnType<typeof vi.fn>
/** What the task_items head-count read (taskHasItems) answers. */
let itemRead: { count: number | null; error: unknown }

beforeEach(() => {
  vi.clearAllMocks()
  rpc = vi.fn().mockResolvedValue({ data: {}, error: null })
  itemRead = { count: 0, error: null }
  const chain = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => Promise.resolve(itemRead)),
  }
  vi.mocked(createSupabaseServerClient).mockResolvedValue({
    rpc,
    from: vi.fn(() => chain),
  } as never)
  vi.mocked(getCurrentUser).mockResolvedValue({ id: 'user-1' } as never)
  vi.mocked(getOfficialTenant).mockResolvedValue({ id: 'tenant-1' } as never)
})

describe('toggleMyTaskDone', () => {
  it('calls set_task_done and revalidates the schedule', async () => {
    expect(await toggleMyTaskDone({ tenantSlug: 'viadal', id: TASK_ID, checked: true })).toEqual({})
    expect(rpc).toHaveBeenCalledWith('set_task_done', { p_task_id: TASK_ID, p_done: true })
    expect(revalidatePath).toHaveBeenCalledWith('/[tenantSlug]/events/[eventId]/schedule', 'page')
  })

  it('returns the save-failed key when the RPC refuses', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'not authorized' } })
    expect(await toggleMyTaskDone({ tenantSlug: 'viadal', id: TASK_ID, checked: true })).toEqual({
      error: 'checklist.saveFailed',
    })
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('refuses a caller outside the tenant without calling the database', async () => {
    vi.mocked(getOfficialTenant).mockResolvedValue(null as never)
    expect(await toggleMyTaskDone({ tenantSlug: 'viadal', id: TASK_ID, checked: true })).toEqual({
      error: 'actionErrors.notAuthorized',
    })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('refuses a task with check-off items without calling set_task_done', async () => {
    itemRead = { count: 2, error: null }
    expect(await toggleMyTaskDone({ tenantSlug: 'viadal', id: TASK_ID, checked: true })).toEqual({
      error: 'actionErrors.taskDoneByItems',
    })
    expect(rpc).not.toHaveBeenCalled()
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('refuses rather than guesses when the item read fails', async () => {
    itemRead = { count: null, error: { code: '500' } }
    expect(await toggleMyTaskDone({ tenantSlug: 'viadal', id: TASK_ID, checked: true })).toEqual({
      error: 'actionErrors.invalidRequest',
    })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('refuses a malformed id', async () => {
    expect(await toggleMyTaskDone({ tenantSlug: 'viadal', id: 'nope', checked: true })).toEqual({
      error: 'actionErrors.notAuthorized',
    })
    expect(rpc).not.toHaveBeenCalled()
  })
})

describe('setMyTaskItemTicked', () => {
  const ITEM_ID = '33333333-3333-3333-3333-333333333333'

  it('calls set_task_item_ticked once and revalidates the schedule', async () => {
    expect(
      await setMyTaskItemTicked({ tenantSlug: 'viadal', id: ITEM_ID, checked: false })
    ).toEqual({})
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('set_task_item_ticked', {
      p_item_id: ITEM_ID,
      p_ticked: false,
    })
    expect(revalidatePath).toHaveBeenCalledWith('/[tenantSlug]/events/[eventId]/schedule', 'page')
  })

  it('returns the save-failed key when the RPC refuses, e.g. an archived event', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'P0004', message: 'archived' } })
    expect(await setMyTaskItemTicked({ tenantSlug: 'viadal', id: ITEM_ID, checked: true })).toEqual(
      { error: 'checklist.saveFailed' }
    )
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('refuses a caller outside the tenant or a malformed id without calling the database', async () => {
    expect(await setMyTaskItemTicked({ tenantSlug: 'viadal', id: 'nope', checked: true })).toEqual({
      error: 'actionErrors.notAuthorized',
    })
    vi.mocked(getOfficialTenant).mockResolvedValue(null as never)
    expect(await setMyTaskItemTicked({ tenantSlug: 'viadal', id: ITEM_ID, checked: true })).toEqual(
      { error: 'actionErrors.notAuthorized' }
    )
    expect(rpc).not.toHaveBeenCalled()
  })
})
