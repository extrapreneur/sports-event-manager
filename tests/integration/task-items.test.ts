import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'
import {
  serviceClient,
  createTenant,
  createUserWithRole,
  signInAsClient,
  cleanupTenant,
} from './helpers'

// N86 (migration 20261211152730). Checklist items under a task: admins write
// the list through save_task_with_items, assignees and admins tick through
// set_task_item_ticked, and the task's done flag follows only a flip of "all
// items ticked". RLS, grants, SECURITY DEFINER checks and the archive lock
// all live in Postgres, so only a real database can prove them.

type Client = SupabaseClient<Database>
type SaveResult = {
  id: string
  item_ids: string[]
  task_done: boolean
  task_done_changed: boolean
}
type TickResult = {
  id: string
  ticked: boolean
  ticked_at: string | null
  ticked_by_name: string | null
  task_done: boolean
  task_done_changed: boolean
}
type ItemInput = { id?: string; label: string }

const DEADLINE = '2026-12-01T10:00:00+00:00'

describe('task items (N86)', () => {
  let tenantId: string
  let otherTenantId: string
  let eventId: string
  let stageId: string
  let otherEventId: string
  let otherStageId: string
  let adminClient: Client
  let otherTenantAdminClient: Client
  let assigneeClient: Client
  let colleagueClient: Client
  let outsiderClient: Client
  let assigneeOfficialId: string
  let colleagueOfficialId: string

  const admin = () => serviceClient()

  async function officialIdFor(userId: string) {
    const { data } = await admin()
      .from('officials')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('user_id', userId)
      .single()
    return data!.id
  }

  // Idempotent: in a tenant with a single event, the official may already be
  // a member of it by the time this runs.
  async function addToEvent(officialId: string) {
    const { error } = await admin()
      .from('official_events')
      .upsert(
        { official_id: officialId, event_id: eventId, tenant_id: tenantId },
        { onConflict: 'official_id,event_id', ignoreDuplicates: true }
      )
    if (error) throw error
  }

  function saveArgs(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      p_tenant_id: tenantId,
      p_event_id: eventId,
      p_task_id: null,
      p_stage_id: stageId,
      p_name: 'Set up the finish',
      p_description: null,
      p_color: null,
      p_starts_at: null,
      p_deadline: DEADLINE,
      p_done: null,
      p_assignee_ids: [assigneeOfficialId],
      p_items: null,
      ...overrides,
    } as unknown as Database['public']['Functions']['save_task_with_items']['Args']
  }

  async function save(overrides: Partial<Record<string, unknown>> = {}) {
    const { data, error } = await adminClient.rpc('save_task_with_items', saveArgs(overrides))
    if (error) throw error
    return data as unknown as SaveResult
  }

  async function createTaskWithItems(labels: string[]) {
    return save({ p_items: labels.map((label) => ({ label })) })
  }

  async function tick(client: Client, itemId: string, ticked = true) {
    const { data, error } = await client.rpc('set_task_item_ticked', {
      p_item_id: itemId,
      p_ticked: ticked,
    })
    if (error) throw error
    return data as unknown as TickResult
  }

  async function itemsOf(taskId: string) {
    const { data } = await admin()
      .from('task_items')
      .select('id, label, position')
      .eq('task_id', taskId)
      .order('position')
    return data ?? []
  }

  async function tickedIdsOf(taskId: string) {
    const { data } = await admin().from('task_item_ticks').select('item_id').eq('task_id', taskId)
    return (data ?? []).map((r) => r.item_id).sort()
  }

  async function taskOf(taskId: string) {
    const { data } = await admin()
      .from('tasks')
      .select('name, done, done_at, done_by_name')
      .eq('id', taskId)
      .single()
    return data!
  }

  async function taskEventsOf(taskId: string) {
    const { data } = await admin()
      .from('task_events')
      .select('action')
      .eq('task_id', taskId)
      .order('created_at')
    return (data ?? []).map((e) => e.action)
  }

  async function itemEventsOf(taskId: string) {
    const { data } = await admin()
      .from('task_item_events')
      .select('item_id, action, actor_name')
      .eq('task_id', taskId)
      .order('created_at')
    return data ?? []
  }

  beforeAll(async () => {
    const tenant = await createTenant('Task Items Tenant')
    tenantId = tenant.id
    const otherTenant = await createTenant('Task Items Other Tenant')
    otherTenantId = otherTenant.id

    const { data: event, error: eventError } = await admin()
      .from('events')
      .insert({
        tenant_id: tenantId,
        name: 'Checklist Race',
        event_type: 'race',
        start_date: '2026-12-01',
        end_date: '2026-12-01',
      })
      .select('id')
      .single()
    if (eventError) throw eventError
    eventId = event.id

    const { data: stage, error: stageError } = await admin()
      .from('event_stages')
      .insert({ tenant_id: tenantId, event_id: eventId, name: 'Day 1', stage_type: 'race' })
      .select('id')
      .single()
    if (stageError) throw stageError
    stageId = stage.id

    const { data: otherEvent, error: otherEventError } = await admin()
      .from('events')
      .insert({
        tenant_id: otherTenantId,
        name: 'Other Checklist Race',
        event_type: 'race',
        start_date: '2026-12-01',
        end_date: '2026-12-01',
      })
      .select('id')
      .single()
    if (otherEventError) throw otherEventError
    otherEventId = otherEvent.id

    const { data: otherStage, error: otherStageError } = await admin()
      .from('event_stages')
      .insert({
        tenant_id: otherTenantId,
        event_id: otherEventId,
        name: 'Day 1',
        stage_type: 'race',
      })
      .select('id')
      .single()
    if (otherStageError) throw otherStageError
    otherStageId = otherStage.id

    const tenantAdmin = await createUserWithRole(tenantId, 'tenant_admin')
    adminClient = await signInAsClient(tenantAdmin.phone, '000000')
    const otherAdmin = await createUserWithRole(otherTenantId, 'tenant_admin')
    otherTenantAdminClient = await signInAsClient(otherAdmin.phone, '000000')

    const assignee = await createUserWithRole(tenantId, 'official')
    assigneeClient = await signInAsClient(assignee.phone, '000000')
    assigneeOfficialId = await officialIdFor(assignee.userId)

    // Assigned to other tasks only (set up per test where it matters).
    const colleague = await createUserWithRole(tenantId, 'official')
    colleagueClient = await signInAsClient(colleague.phone, '000000')
    colleagueOfficialId = await officialIdFor(colleague.userId)

    // In the event, but never assigned to a task.
    const outsider = await createUserWithRole(tenantId, 'official')
    outsiderClient = await signInAsClient(outsider.phone, '000000')
    const outsiderOfficialId = await officialIdFor(outsider.userId)

    for (const id of [assigneeOfficialId, colleagueOfficialId, outsiderOfficialId]) {
      await addToEvent(id)
    }
  })

  afterAll(async () => {
    await cleanupTenant(tenantId)
    await cleanupTenant(otherTenantId)
  })

  describe('save_task_with_items', () => {
    it('creates a task with its items and returns exactly { id, item_ids, task_done, task_done_changed }', async () => {
      const { data, error } = await adminClient.rpc(
        'save_task_with_items',
        saveArgs({ p_items: [{ label: 'Cones' }, { label: '  Tape  ' }, { label: 'Arch' }] })
      )
      expect(error).toBeNull()
      expect(Object.keys(data as object).sort()).toEqual([
        'id',
        'item_ids',
        'task_done',
        'task_done_changed',
      ])
      const result = data as unknown as SaveResult
      expect(result).toMatchObject({ task_done: false, task_done_changed: false })

      const items = await itemsOf(result.id)
      expect(items.map((i) => [i.label, i.position])).toEqual([
        ['Cones', 0],
        ['Tape', 1],
        ['Arch', 2],
      ])
      expect(result.item_ids).toEqual(items.map((i) => i.id))
    })

    it('keeps existing ids and their ticks, adds new items and deletes left-out ones', async () => {
      const created = await createTaskWithItems(['Cones', 'Tape', 'Arch'])
      const [cones, tape, arch] = created.item_ids
      await tick(assigneeClient, cones)
      await tick(assigneeClient, arch)

      const result = await save({
        p_task_id: created.id,
        p_items: [
          { id: tape, label: 'Tape (red)' },
          { id: cones, label: 'Cones' },
          { label: 'Flags' },
        ],
      })

      const items = await itemsOf(created.id)
      expect(items.map((i) => i.label)).toEqual(['Tape (red)', 'Cones', 'Flags'])
      expect(items[0].id).toBe(tape)
      expect(items[1].id).toBe(cones)
      expect(result.item_ids).toEqual(items.map((i) => i.id))
      // Cones keeps its tick; Arch is gone and its tick with it.
      expect(await tickedIdsOf(created.id)).toEqual([cones])
    })

    it('leaves the list alone on null, and empties it on [] without touching done', async () => {
      const created = await createTaskWithItems(['Cones', 'Tape'])
      for (const id of created.item_ids) await tick(assigneeClient, id)
      expect((await taskOf(created.id)).done).toBe(true)

      const renamed = await save({ p_task_id: created.id, p_name: 'Renamed', p_items: null })
      expect(renamed.item_ids).toEqual(created.item_ids)
      expect((await taskOf(created.id)).name).toBe('Renamed')

      const emptied = await save({ p_task_id: created.id, p_items: [] })
      expect(emptied).toMatchObject({ item_ids: [], task_done: true, task_done_changed: false })
      expect(await itemsOf(created.id)).toEqual([])
      expect((await taskOf(created.id)).done).toBe(true)
    })

    it('refuses a bad item list with 22023 and changes nothing (REL-01)', async () => {
      const created = await createTaskWithItems(['Cones'])
      const other = await createTaskWithItems(['Other'])
      const [cones] = created.item_ids

      const badLists: unknown[] = [
        { label: 'not an array' },
        [{ label: '   ' }],
        [{ label: 'x'.repeat(501) }],
        [{ id: 'not-a-uuid', label: 'Cones' }],
        [{ id: other.item_ids[0], label: 'Stolen' }],
        [
          { id: cones, label: 'Cones' },
          { id: cones, label: 'Cones again' },
        ],
      ]

      for (const items of badLists) {
        const { error } = await adminClient.rpc(
          'save_task_with_items',
          saveArgs({ p_task_id: created.id, p_name: 'Should not stick', p_items: items })
        )
        expect(error?.code, JSON.stringify(items).slice(0, 60)).toBe('22023')
      }

      expect((await taskOf(created.id)).name).toBe('Set up the finish')
      expect((await itemsOf(created.id)).map((i) => i.label)).toEqual(['Cones'])
      expect((await itemsOf(other.id)).map((i) => i.label)).toEqual(['Other'])
    })

    it('refuses officials and other tenants’ admins', async () => {
      const items: ItemInput[] = [{ label: 'Cones' }]
      const { error: officialError } = await assigneeClient.rpc(
        'save_task_with_items',
        saveArgs({ p_items: items })
      )
      expect(officialError?.code).toBe('42501')

      const { error: otherError } = await otherTenantAdminClient.rpc(
        'save_task_with_items',
        saveArgs({ p_items: items })
      )
      expect(otherError?.code).toBe('42501')
    })

    it('does not let another tenant’s admin edit a task by id from their own tenant', async () => {
      const victim = await createTaskWithItems(['Cones', 'Tape'])
      const itemsBefore = await itemsOf(victim.id)
      const taskBefore = await taskOf(victim.id)

      // The caller is a real admin of their own tenant and passes their own
      // event and stage, so the tenant checks pass. p_assignee_ids must be []
      // or the confirmed-official check (22023) would fire first. P0002 comes
      // from save_task's tenant-scoped UPDATE, not from save_task_items.
      const { error } = await otherTenantAdminClient.rpc(
        'save_task_with_items',
        saveArgs({
          p_tenant_id: otherTenantId,
          p_event_id: otherEventId,
          p_stage_id: otherStageId,
          p_task_id: victim.id,
          p_name: 'Hijacked',
          p_assignee_ids: [],
          p_items: itemsBefore.map((i) => ({ id: i.id, label: 'Hijacked label' })),
        })
      )
      expect(error?.code).toBe('P0002')

      expect(await taskOf(victim.id)).toEqual(taskBefore)
      expect(await itemsOf(victim.id)).toEqual(itemsBefore)
    })

    it('gives no one but the wrapper access to save_task_items', async () => {
      const created = await createTaskWithItems(['Cones'])
      const { error } = await adminClient.rpc('save_task_items', {
        p_tenant_id: tenantId,
        p_event_id: eventId,
        p_task_id: created.id,
        p_items: [],
      })
      expect(error?.code).toBe('42501')
      expect(await itemsOf(created.id)).toHaveLength(1)
    })
  })

  describe('set_task_item_ticked', () => {
    it('lets an assignee tick, returns the exact shape and logs it once', async () => {
      const created = await createTaskWithItems(['Cones', 'Tape'])
      const [cones] = created.item_ids

      const { data, error } = await assigneeClient.rpc('set_task_item_ticked', {
        p_item_id: cones,
        p_ticked: true,
      })
      expect(error).toBeNull()
      expect(Object.keys(data as object).sort()).toEqual([
        'id',
        'task_done',
        'task_done_changed',
        'ticked',
        'ticked_at',
        'ticked_by_name',
      ])
      const result = data as unknown as TickResult
      expect(result).toMatchObject({
        id: cones,
        ticked: true,
        ticked_by_name: 'Test Official',
        task_done: false,
        task_done_changed: false,
      })
      expect(result.ticked_at).not.toBeNull()

      // Same value again: no-op, no second trail row.
      await tick(assigneeClient, cones)
      expect(await itemEventsOf(created.id)).toEqual([
        { item_id: cones, action: 'ticked', actor_name: 'Test Official' },
      ])
    })

    it('sets the task done on the last tick, and undone on an untick', async () => {
      const created = await createTaskWithItems(['Cones', 'Tape'])
      const [cones, tape] = created.item_ids

      await tick(assigneeClient, cones)
      const last = await tick(assigneeClient, tape)
      expect(last).toMatchObject({ task_done: true, task_done_changed: true })
      expect(await taskOf(created.id)).toMatchObject({
        done: true,
        done_by_name: 'Test Official',
      })

      const untick = await tick(assigneeClient, cones, false)
      expect(untick).toMatchObject({
        ticked: false,
        ticked_at: null,
        ticked_by_name: null,
        task_done: false,
        task_done_changed: true,
      })
      expect(await taskOf(created.id)).toMatchObject({
        done: false,
        done_at: null,
        done_by_name: null,
      })
      expect(await taskEventsOf(created.id)).toEqual(['done', 'undone'])
      expect((await itemEventsOf(created.id)).map((e) => e.action)).toEqual([
        'ticked',
        'ticked',
        'unticked',
      ])
    })

    it('never reverts a Done set by hand', async () => {
      const created = await createTaskWithItems(['Cones', 'Tape', 'Arch'])
      const [cones] = created.item_ids
      await tick(assigneeClient, cones)
      await save({ p_task_id: created.id, p_done: true })

      // Not every item was ticked before the untick, so "all ticked" does not flip.
      const untick = await tick(assigneeClient, cones, false)
      expect(untick).toMatchObject({ task_done: true, task_done_changed: false })
      expect((await taskOf(created.id)).done).toBe(true)
    })

    it('follows a list edit that flips "all ticked"', async () => {
      const created = await createTaskWithItems(['Cones', 'Tape'])
      const [cones, tape] = created.item_ids
      await tick(assigneeClient, cones)
      await tick(assigneeClient, tape)

      const added = await save({
        p_task_id: created.id,
        p_items: [{ id: cones, label: 'Cones' }, { id: tape, label: 'Tape' }, { label: 'Arch' }],
      })
      expect(added).toMatchObject({ task_done: false, task_done_changed: true })

      const removed = await save({
        p_task_id: created.id,
        p_items: [
          { id: cones, label: 'Cones' },
          { id: tape, label: 'Tape' },
        ],
      })
      expect(removed).toMatchObject({ task_done: true, task_done_changed: true })
      expect(await taskEventsOf(created.id)).toEqual(['done', 'undone', 'done'])
    })

    it('lets an admin tick', async () => {
      const created = await createTaskWithItems(['Cones'])
      const result = await tick(adminClient, created.item_ids[0])
      expect(result).toMatchObject({ ticked: true, task_done: true, task_done_changed: true })
    })

    it('refuses officials not on the task and other tenants, and an unknown item', async () => {
      // The colleague is an assignee elsewhere in the same event, just not here.
      await save({ p_assignee_ids: [colleagueOfficialId], p_items: [{ label: 'Elsewhere' }] })
      const created = await createTaskWithItems(['Cones'])
      const [cones] = created.item_ids

      // outsider: on no task; colleague: assignee elsewhere in the same event.
      for (const client of [outsiderClient, colleagueClient, otherTenantAdminClient]) {
        const { error } = await client.rpc('set_task_item_ticked', {
          p_item_id: cones,
          p_ticked: true,
        })
        expect(error?.code).toBe('42501')
      }
      expect(await tickedIdsOf(created.id)).toEqual([])

      const { error: unknownError } = await assigneeClient.rpc('set_task_item_ticked', {
        p_item_id: crypto.randomUUID(),
        p_ticked: true,
      })
      expect(unknownError?.code).toBe('P0002')
    })
  })

  describe('reading', () => {
    it('lets only the assignees and admins of a task read its items and ticks', async () => {
      const created = await createTaskWithItems(['Cones'])
      await tick(assigneeClient, created.item_ids[0])
      // A task the colleague is on, so they are an assignee somewhere.
      await save({ p_assignee_ids: [colleagueOfficialId], p_items: [{ label: 'Elsewhere' }] })

      const readers: [string, Client, number][] = [
        ['assignee', assigneeClient, 1],
        ['admin', adminClient, 1],
        ['colleague', colleagueClient, 0],
        ['outsider', outsiderClient, 0],
        ['other tenant admin', otherTenantAdminClient, 0],
      ]
      for (const [who, client, expected] of readers) {
        const { data: items } = await client
          .from('task_items')
          .select('id')
          .eq('task_id', created.id)
        expect(items, `${who} items`).toHaveLength(expected)
        const { data: ticks } = await client
          .from('task_item_ticks')
          .select('item_id')
          .eq('task_id', created.id)
        expect(ticks, `${who} ticks`).toHaveLength(expected)
      }
    })

    it('shows the item trail to admins only', async () => {
      const created = await createTaskWithItems(['Cones'])
      await tick(assigneeClient, created.item_ids[0])

      const { data: asAssignee } = await assigneeClient
        .from('task_item_events')
        .select('id')
        .eq('task_id', created.id)
      expect(asAssignee).toEqual([])

      const { data: asAdmin } = await adminClient
        .from('task_item_events')
        .select('id')
        .eq('task_id', created.id)
      expect(asAdmin).toHaveLength(1)

      const { data: asOtherAdmin } = await otherTenantAdminClient
        .from('task_item_events')
        .select('id')
        .eq('task_id', created.id)
      expect(asOtherAdmin).toEqual([])
    })
  })

  describe('writes outside the RPCs', () => {
    it('gives admins and officials no direct write on the three tables', async () => {
      const created = await createTaskWithItems(['Cones'])
      const [cones] = created.item_ids
      await tick(assigneeClient, cones)

      for (const client of [adminClient, assigneeClient]) {
        const { error: updateItem } = await client
          .from('task_items')
          .update({ label: 'Changed' })
          .eq('id', cones)
        expect(updateItem?.code).toBe('42501')

        const { error: updateTick } = await client
          .from('task_item_ticks')
          .update({ ticked_by_name: 'Forged' })
          .eq('item_id', cones)
        expect(updateTick?.code).toBe('42501')

        const { error: deleteTick } = await client
          .from('task_item_ticks')
          .delete()
          .eq('item_id', cones)
        expect(deleteTick?.code).toBe('42501')

        const { error: updateEvent } = await client
          .from('task_item_events')
          .update({ actor_name: 'Forged' })
          .eq('item_id', cones)
        expect(updateEvent?.code).toBe('42501')

        const { error: deleteEvent } = await client
          .from('task_item_events')
          .delete()
          .eq('item_id', cones)
        expect(deleteEvent?.code).toBe('42501')

        const { error: insertItem } = await client.from('task_items').insert({
          tenant_id: tenantId,
          event_id: eventId,
          task_id: created.id,
          label: 'Sneaky',
          position: 9,
        })
        expect(insertItem?.code).toBe('42501')

        const { error: deleteItem } = await client.from('task_items').delete().eq('id', cones)
        expect(deleteItem?.code).toBe('42501')

        const { error: insertTick } = await client.from('task_item_ticks').insert({
          tenant_id: tenantId,
          event_id: eventId,
          task_id: created.id,
          item_id: cones,
        })
        expect(insertTick?.code).toBe('42501')

        const { error: insertEvent } = await client.from('task_item_events').insert({
          tenant_id: tenantId,
          event_id: eventId,
          task_id: created.id,
          item_id: cones,
          action: 'ticked',
        })
        expect(insertEvent?.code).toBe('42501')
      }

      expect((await itemsOf(created.id)).map((i) => i.label)).toEqual(['Cones'])
      expect(await tickedIdsOf(created.id)).toEqual([cones])
      expect(await itemEventsOf(created.id)).toEqual([
        { item_id: cones, action: 'ticked', actor_name: 'Test Official' },
      ])
    })
  })

  describe('archive lock', () => {
    it('locks items, ticks and the trail on an archived event, for every writer', async () => {
      const created = await createTaskWithItems(['Cones', 'Tape'])
      const [cones, tape] = created.item_ids
      await tick(assigneeClient, cones)
      await admin().from('events').update({ status: 'archived' }).eq('id', eventId)
      try {
        const { error: tickError } = await assigneeClient.rpc('set_task_item_ticked', {
          p_item_id: created.item_ids[0],
          p_ticked: true,
        })
        expect(tickError?.code).toBe('P0004')

        const { error: saveError } = await adminClient.rpc(
          'save_task_with_items',
          saveArgs({ p_task_id: created.id, p_items: [{ label: 'Late item' }] })
        )
        expect(saveError?.code).toBe('P0004')

        // The trigger fires for service_role too.
        const { error: insertItem } = await admin().from('task_items').insert({
          tenant_id: tenantId,
          event_id: eventId,
          task_id: created.id,
          label: 'Late direct item',
          position: 9,
        })
        expect(insertItem?.code).toBe('P0004')

        const { error: updateItem } = await admin()
          .from('task_items')
          .update({ label: 'Changed' })
          .eq('id', cones)
        expect(updateItem?.code).toBe('P0004')

        const { error: insertEvent } = await admin().from('task_item_events').insert({
          tenant_id: tenantId,
          event_id: eventId,
          task_id: created.id,
          item_id: tape,
          action: 'ticked',
        })
        expect(insertEvent?.code).toBe('P0004')

        const { error: deleteTick } = await admin()
          .from('task_item_ticks')
          .delete()
          .eq('item_id', cones)
        expect(deleteTick?.code).toBe('P0004')
      } finally {
        await admin().from('events').update({ status: 'draft' }).eq('id', eventId)
      }
      expect((await itemsOf(created.id)).map((i) => i.label)).toEqual(['Cones', 'Tape'])
      expect(await tickedIdsOf(created.id)).toEqual([cones])
    })
  })
})
