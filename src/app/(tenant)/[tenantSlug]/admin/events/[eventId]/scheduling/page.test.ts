import { describe, it, expect, vi } from 'vitest'
import { fetchAssignmentsForDay, fetchStageConflictSummary, readAllPages } from './page'

function chain(result: unknown) {
  const builder: Record<string, unknown> = {}
  for (const method of ['select', 'eq', 'gte', 'lt', 'order']) {
    builder[method] = vi.fn(() => builder)
  }
  builder.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject)
  return builder
}

function mockSupabase(result: unknown) {
  const builder = chain(result)
  const from = vi.fn().mockReturnValue(builder)
  return { supabase: { from } as never, builder, from }
}

describe('fetchAssignmentsForDay', () => {
  it('scopes the query to [day 00:00 UTC, next day 00:00 UTC) and the given tenant', async () => {
    const { supabase, builder, from } = mockSupabase({ data: [] })

    await fetchAssignmentsForDay(supabase, 'tenant-1', 'event-1', '2026-08-02')

    expect(from).toHaveBeenCalledWith('assignments')
    expect(builder.eq).toHaveBeenCalledWith('tenant_id', 'tenant-1')
    expect(builder.gte).toHaveBeenCalledWith('timeslot_start', '2026-08-02T00:00:00.000Z')
    expect(builder.lt).toHaveBeenCalledWith('timeslot_start', '2026-08-03T00:00:00.000Z')
  })

  it('rolls over the month/year boundary correctly', async () => {
    const { supabase, builder } = mockSupabase({ data: [] })

    await fetchAssignmentsForDay(supabase, 'tenant-1', 'event-1', '2026-12-31')

    expect(builder.gte).toHaveBeenCalledWith('timeslot_start', '2026-12-31T00:00:00.000Z')
    expect(builder.lt).toHaveBeenCalledWith('timeslot_start', '2027-01-01T00:00:00.000Z')
  })

  it('returns the fetched rows', async () => {
    const rows = [
      {
        id: 'a1',
        official_id: 'o1',
        workstation_id: 'ws-1',
        timeslot_start: '2026-08-02T05:00:00.000Z',
        timeslot_end: '2026-08-02T05:30:00.000Z',
        status: 'assigned',
        slot_index: 1,
      },
    ]
    const { supabase } = mockSupabase({ data: rows })

    const result = await fetchAssignmentsForDay(supabase, 'tenant-1', 'event-1', '2026-08-02')

    expect(result).toEqual(rows)
  })

  it('returns an empty array when data is null', async () => {
    const { supabase } = mockSupabase({ data: null })

    expect(await fetchAssignmentsForDay(supabase, 'tenant-1', 'event-1', '2026-08-02')).toEqual([])
  })

  it('throws when the query errors', async () => {
    const { supabase } = mockSupabase({ data: null, error: new Error('boom') })

    await expect(
      fetchAssignmentsForDay(supabase, 'tenant-1', 'event-1', '2026-08-02')
    ).rejects.toThrow('boom')
  })
})

/**
 * N90: the stage-wide conflict read must not be cut by PostgREST's row cap —
 * a silently truncated read is how scheduling once lost assignments. The loop
 * stops on an EMPTY page, not a short one, so it holds whatever max_rows the
 * project is configured with.
 */
describe('readAllPages', () => {
  // A fake table behind a server that caps every response at `cap` rows,
  // whatever range was asked for.
  function cappedTable(total: number, cap: number) {
    const rows = Array.from({ length: total }, (_, i) => ({ i }))
    const calls: [number, number][] = []
    const page = (from: number, to: number) => {
      calls.push([from, to])
      return Promise.resolve({ data: rows.slice(from, Math.min(to + 1, from + cap)), error: null })
    }
    return { rows, calls, page }
  }

  it('reads every row past the 1000-row page size', async () => {
    const { rows, page } = cappedTable(2500, 1000)
    expect(await readAllPages(page)).toEqual(rows)
  })

  it('reads every row when the server caps responses below the page size', async () => {
    const { rows, page } = cappedTable(1200, 500)
    expect(await readAllPages(page)).toEqual(rows)
  })

  it('starts each page after the rows actually received', async () => {
    const { calls, page } = cappedTable(1200, 500)
    await readAllPages(page)
    expect(calls.map(([from]) => from)).toEqual([0, 500, 1000, 1200])
  })

  it('throws on a query error rather than returning a partial list', async () => {
    let n = 0
    const page = () =>
      Promise.resolve(
        n++ === 0
          ? { data: Array.from({ length: 1000 }, () => ({})), error: null }
          : { data: null, error: new Error('boom') }
      )
    await expect(readAllPages(page)).rejects.toThrow('boom')
  })
})

describe('fetchStageConflictSummary', () => {
  function rangeChain(result: unknown) {
    const builder: Record<string, unknown> = {}
    for (const method of ['select', 'eq', 'gte', 'gt', 'lt', 'order', 'range']) {
      builder[method] = vi.fn(() => builder)
    }
    builder.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject)
    return builder
  }

  it('returns no days, rather than failing the page, when a read errors', async () => {
    const builder = rangeChain({ data: null, error: new Error('boom') })
    const supabase = { from: vi.fn().mockReturnValue(builder) } as never
    expect(
      await fetchStageConflictSummary(supabase, {
        tenantId: 't',
        eventId: 'e',
        days: ['2026-12-05'],
        stageWorkstations: [],
      })
    ).toEqual([])
  })

  it('reads the whole stage, first day 00:00 UTC to the day after the last', async () => {
    const builder = rangeChain({ data: [], error: null })
    const supabase = { from: vi.fn().mockReturnValue(builder) } as never
    await fetchStageConflictSummary(supabase, {
      tenantId: 't',
      eventId: 'e',
      days: ['2026-12-05', '2026-12-06', '2026-12-07'],
      stageWorkstations: [],
    })
    expect(builder.gte).toHaveBeenCalledWith('timeslot_start', '2026-12-05T00:00:00.000Z')
    expect(builder.lt).toHaveBeenCalledWith('timeslot_start', '2026-12-08T00:00:00.000Z')
  })
})
