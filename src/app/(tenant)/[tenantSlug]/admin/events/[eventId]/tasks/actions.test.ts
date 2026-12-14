import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TASK_ITEM_CEILING } from '@/lib/tasks/item-drafts'
import { saveTask, deleteTask, setTaskDone, setTaskItemTicked } from './actions'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { hasAdminAccessToTenant } from '@/lib/auth/tenant'
import { revalidatePath } from 'next/cache'

vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: vi.fn(),
}))

vi.mock('@/lib/auth/tenant', () => ({
  hasAdminAccessToTenant: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  redirect: vi.fn(() => {
    throw new Error('NEXT_REDIRECT')
  }),
}))

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}))

// The translators hit the i18n loader; the key is enough to assert on.
vi.mock('@/lib/actions/action-error', () => ({
  translateActionError: vi.fn(async (key: string) => key),
}))

vi.mock('@/lib/actions/db-error-message', () => ({
  translateDbError: vi.fn(
    async (
      _log: string,
      error: { code?: string },
      fallback: string,
      overrides?: Record<string, string>
    ) => overrides?.[error.code ?? ''] ?? fallback
  ),
}))

const TENANT_ID = '11111111-1111-1111-1111-111111111111'
const EVENT_ID = '22222222-2222-2222-2222-222222222222'
const STAGE_ID = '33333333-3333-3333-3333-333333333333'
const TASK_ID = '44444444-4444-4444-4444-444444444444'
const ITEM_ID = '55555555-5555-5555-5555-555555555555'

const BASE = {
  tenantId: TENANT_ID,
  eventId: EVENT_ID,
  taskId: null,
  stageId: STAGE_ID,
  name: '  Order bibs  ',
  description: '   ',
  color: 'sky',
  startsAt: null,
  deadline: '2026-12-01T10:00',
  done: false,
  assigneeIds: [],
  items: [],
}

function mockClient(overrides: Record<string, unknown>) {
  vi.mocked(createSupabaseServerClient).mockResolvedValue({
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: 'user-1' } } }) },
    ...overrides,
  } as never)
}

/** `from('task_items')` answering the head-count read in taskHasItems. */
function itemCount(count: number | null, error: unknown = null) {
  const chain = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => Promise.resolve({ count, error })),
  }
  return vi.fn(() => chain)
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(hasAdminAccessToTenant).mockResolvedValue(true)
})

describe('saveTask', () => {
  it('rejects more items than the ceiling without calling the database', async () => {
    const rpc = vi.fn()
    mockClient({ rpc })

    const items = Array.from({ length: TASK_ITEM_CEILING + 1 }, (_, i) => ({
      id: null,
      label: `Item ${i}`,
    }))
    const result = await saveTask({ ...BASE, items })

    expect(result.error).toBeDefined()
    expect(rpc).not.toHaveBeenCalled()
  })

  it('sends trimmed fields, UTC times and the items to save_task_with_items', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { id: TASK_ID }, error: null })
    mockClient({ rpc })

    const result = await saveTask({
      ...BASE,
      startsAt: '2026-12-01T08:00',
      assigneeIds: ['a', 'a', 'b'],
      done: true,
      items: [
        { id: ITEM_ID, label: '  Count bibs  ' },
        { id: null, label: 'Hand out bibs' },
      ],
    })

    expect(result).toEqual({ id: TASK_ID })
    expect(rpc).toHaveBeenCalledWith('save_task_with_items', {
      p_tenant_id: TENANT_ID,
      p_event_id: EVENT_ID,
      p_task_id: null,
      p_stage_id: STAGE_ID,
      p_name: 'Order bibs',
      p_description: null,
      p_color: 'sky',
      p_starts_at: '2026-12-01T08:00:00.000Z',
      p_deadline: '2026-12-01T10:00:00.000Z',
      // Kept items: the dialog's done is ignored and the database decides.
      p_done: null,
      p_assignee_ids: ['a', 'b'],
      p_items: [
        { id: ITEM_ID, label: 'Count bibs' },
        { id: null, label: 'Hand out bibs' },
      ],
    })
    expect(revalidatePath).toHaveBeenCalledWith(
      '/[tenantSlug]/admin/events/[eventId]/tasks',
      'page'
    )
  })

  it('sends the dialog’s done for a task without items', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { id: TASK_ID }, error: null })
    mockClient({ rpc })

    await saveTask({ ...BASE, taskId: TASK_ID, done: true })
    expect(rpc.mock.calls[0][1].p_done).toBe(true)
  })

  it('sends done false when every item is new, whatever the dialog sent', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { id: TASK_ID }, error: null })
    mockClient({ rpc })

    // A finished single-entry task getting its first items: they start
    // unticked, so the task is no longer done.
    await saveTask({ ...BASE, taskId: TASK_ID, done: true, items: [{ id: null, label: 'A' }] })
    expect(rpc.mock.calls[0][1].p_done).toBe(false)
  })

  it('sends done null when any item is kept, so the database keeps it in step with the ticks', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { id: TASK_ID }, error: null })
    mockClient({ rpc })

    await saveTask({
      ...BASE,
      taskId: TASK_ID,
      done: false,
      items: [
        { id: ITEM_ID, label: 'A' },
        { id: null, label: 'B' },
      ],
    })
    expect(rpc.mock.calls[0][1].p_done).toBeNull()
  })

  it('sends an empty list for a task without items, so every item is removed', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { id: TASK_ID }, error: null })
    mockClient({ rpc })

    await saveTask(BASE)
    expect(rpc.mock.calls[0][1].p_items).toEqual([])
  })

  it('drops blank items instead of failing', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { id: TASK_ID }, error: null })
    mockClient({ rpc })

    await saveTask({
      ...BASE,
      items: [
        { id: null, label: '   ' },
        { id: null, label: 'Count bibs' },
      ],
    })
    expect(rpc.mock.calls[0][1].p_items).toEqual([{ id: null, label: 'Count bibs' }])
  })

  it('refuses an item with a malformed id or an over-long label without calling the database', async () => {
    const rpc = vi.fn()
    mockClient({ rpc })

    expect(await saveTask({ ...BASE, items: [{ id: 'nope', label: 'Count bibs' }] })).toEqual({
      error: 'actionErrors.invalidRequest',
    })
    expect(await saveTask({ ...BASE, items: [{ id: null, label: 'x'.repeat(501) }] })).toEqual({
      error: 'actionErrors.invalidRequest',
    })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('drops a colour outside the palette instead of failing', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { id: TASK_ID }, error: null })
    mockClient({ rpc })

    await saveTask({ ...BASE, color: 'neon' })
    expect(rpc.mock.calls[0][1].p_color).toBeNull()
  })

  it('refuses a start after the deadline without calling the database', async () => {
    const rpc = vi.fn()
    mockClient({ rpc })

    const result = await saveTask({ ...BASE, startsAt: '2026-12-01T11:00' })
    expect(result).toEqual({ error: 'actionErrors.taskStartAfterDeadline' })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('refuses an empty name and a malformed deadline', async () => {
    const rpc = vi.fn()
    mockClient({ rpc })

    expect(await saveTask({ ...BASE, name: '  ' })).toEqual({ error: 'actionErrors.invalidName' })
    expect(await saveTask({ ...BASE, deadline: 'tomorrow' })).toEqual({
      error: 'actionErrors.invalidRequest',
    })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('refuses a caller without admin access', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(false)
    const rpc = vi.fn()
    mockClient({ rpc })

    expect(await saveTask(BASE)).toEqual({ error: 'actionErrors.notAuthorized' })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('translates a database refusal', async () => {
    mockClient({ rpc: vi.fn().mockResolvedValue({ data: null, error: { code: '22023' } }) })
    expect(await saveTask(BASE)).toEqual({ error: 'tasks.genericSaveError' })
  })
})

describe('deleteTask', () => {
  it('deletes within the tenant', async () => {
    const eq = vi.fn()
    const chain = {
      delete: vi.fn(() => chain),
      eq: eq.mockImplementation(() => chain),
      then: (resolve: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(resolve),
    }
    const from = vi.fn(() => chain)
    mockClient({ from })

    expect(await deleteTask({ tenantId: TENANT_ID, taskId: TASK_ID })).toEqual({})
    expect(from).toHaveBeenCalledWith('tasks')
    expect(eq).toHaveBeenCalledWith('id', TASK_ID)
    expect(eq).toHaveBeenCalledWith('tenant_id', TENANT_ID)
  })
})

describe('setTaskDone', () => {
  it('calls set_task_done and returns the stored flag', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: { id: TASK_ID, done: true, done_at: '2026-12-01T09:00:00Z' },
      error: null,
    })
    const from = itemCount(0)
    mockClient({ rpc, from })

    expect(await setTaskDone({ tenantId: TENANT_ID, taskId: TASK_ID, done: true })).toEqual({
      done: true,
    })
    expect(from).toHaveBeenCalledWith('task_items')
    expect(rpc).toHaveBeenCalledWith('set_task_done', { p_task_id: TASK_ID, p_done: true })
  })

  it('refuses a task with items, which is done only when they are all ticked', async () => {
    const rpc = vi.fn()
    mockClient({ rpc, from: itemCount(3) })

    expect(await setTaskDone({ tenantId: TENANT_ID, taskId: TASK_ID, done: true })).toEqual({
      error: 'actionErrors.taskDoneByItems',
    })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('refuses rather than guesses when the item read fails', async () => {
    const rpc = vi.fn()
    mockClient({ rpc, from: itemCount(null, { code: '500' }) })

    expect(await setTaskDone({ tenantId: TENANT_ID, taskId: TASK_ID, done: true })).toEqual({
      error: 'actionErrors.invalidRequest',
    })
    expect(rpc).not.toHaveBeenCalled()
  })
})

describe('setTaskItemTicked', () => {
  it('calls set_task_item_ticked once and revalidates tasks and scheduling', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: { id: ITEM_ID, ticked: true, task_done: false, task_done_changed: false },
      error: null,
    })
    mockClient({ rpc })

    expect(await setTaskItemTicked({ tenantId: TENANT_ID, itemId: ITEM_ID, ticked: true })).toEqual(
      {}
    )
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('set_task_item_ticked', { p_item_id: ITEM_ID, p_ticked: true })
    expect(revalidatePath).toHaveBeenCalledWith(
      '/[tenantSlug]/admin/events/[eventId]/tasks',
      'page'
    )
    expect(revalidatePath).toHaveBeenCalledWith(
      '/[tenantSlug]/admin/events/[eventId]/scheduling',
      'page'
    )
  })

  it('translates a database refusal', async () => {
    mockClient({ rpc: vi.fn().mockResolvedValue({ data: null, error: { code: 'P0004' } }) })
    expect(
      await setTaskItemTicked({ tenantId: TENANT_ID, itemId: ITEM_ID, ticked: false })
    ).toEqual({ error: 'tasks.genericSaveError' })
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('says the item is gone when it was removed in the meantime (P0002)', async () => {
    mockClient({ rpc: vi.fn().mockResolvedValue({ data: null, error: { code: 'P0002' } }) })
    expect(await setTaskItemTicked({ tenantId: TENANT_ID, itemId: ITEM_ID, ticked: true })).toEqual(
      { error: 'tasks.itemGone' }
    )
  })

  it('refuses a caller without admin access', async () => {
    vi.mocked(hasAdminAccessToTenant).mockResolvedValue(false)
    const rpc = vi.fn()
    mockClient({ rpc })

    expect(await setTaskItemTicked({ tenantId: TENANT_ID, itemId: ITEM_ID, ticked: true })).toEqual(
      { error: 'actionErrors.notAuthorized' }
    )
    expect(rpc).not.toHaveBeenCalled()
  })

  it('refuses a malformed item id without calling the database', async () => {
    const rpc = vi.fn()
    mockClient({ rpc })

    expect(await setTaskItemTicked({ tenantId: TENANT_ID, itemId: 'nope', ticked: true })).toEqual({
      error: 'actionErrors.invalidRequest',
    })
    expect(rpc).not.toHaveBeenCalled()
  })
})
