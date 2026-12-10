import { describe, it, expect } from 'vitest'
import { summarizeConflictsByDay } from './stage-conflicts'

const WATER = { id: 'ws-water', capacity_ceiling: 1 }
const FINISH = { id: 'ws-finish', capacity_ceiling: 2 }
const OTHER_STAGE = 'ws-other-stage'

// PostgREST's timestamptz format, which is what the page passes in.
function slot(day: string, hour: string) {
  return {
    timeslot_start: `${day}T${hour}:00:00+00:00`,
    timeslot_end: `${day}T${String(Number(hour) + 1).padStart(2, '0')}:00:00+00:00`,
  }
}

const DAYS = ['2026-12-05', '2026-12-06', '2026-12-07']

describe('summarizeConflictsByDay', () => {
  it('returns nothing when no day has a conflict', () => {
    expect(
      summarizeConflictsByDay({
        days: DAYS,
        assignments: [{ official_id: 'a', workstation_id: WATER.id, ...slot('2026-12-05', '08') }],
        unavailability: [],
        stageWorkstations: [WATER, FINISH],
      })
    ).toEqual([])
  })

  it('counts each conflict on the day it falls on, and leaves clean days out', () => {
    const result = summarizeConflictsByDay({
      days: DAYS,
      assignments: [
        // 5 Dec: Water over its ceiling of 1.
        { official_id: 'a', workstation_id: WATER.id, ...slot('2026-12-05', '08') },
        { official_id: 'b', workstation_id: WATER.id, ...slot('2026-12-05', '08') },
        // 7 Dec: c on two work areas in one slot, and d over time off.
        { official_id: 'c', workstation_id: WATER.id, ...slot('2026-12-07', '10') },
        { official_id: 'c', workstation_id: FINISH.id, ...slot('2026-12-07', '10') },
        { official_id: 'd', workstation_id: FINISH.id, ...slot('2026-12-07', '13') },
      ],
      unavailability: [
        {
          id: 'u1',
          official_id: 'd',
          starts_at: '2026-12-07T12:00:00+00:00',
          ends_at: '2026-12-07T18:00:00+00:00',
        },
      ],
      stageWorkstations: [WATER, FINISH],
    })

    expect(result).toEqual([
      { day: '2026-12-05', overCapacity: 1, doubleBooked: 0, unavailable: 0 },
      { day: '2026-12-07', overCapacity: 0, doubleBooked: 1, unavailable: 1 },
    ])
  })

  it('counts a work area once however many of its slots are over', () => {
    const [day] = DAYS
    const result = summarizeConflictsByDay({
      days: DAYS,
      assignments: ['08', '09'].flatMap((hour) => [
        { official_id: 'a', workstation_id: WATER.id, ...slot(day, hour) },
        { official_id: 'b', workstation_id: WATER.id, ...slot(day, hour) },
      ]),
      unavailability: [],
      stageWorkstations: [WATER],
    })
    expect(result[0].overCapacity).toBe(1)
  })

  // Capacity and time off are per stage, as in the grid: another stage's work
  // area is not on this grid and cannot be fixed from it.
  it("ignores another stage's work areas for capacity and time off", () => {
    const [day] = DAYS
    expect(
      summarizeConflictsByDay({
        days: DAYS,
        assignments: [
          { official_id: 'a', workstation_id: OTHER_STAGE, ...slot(day, '08') },
          { official_id: 'b', workstation_id: OTHER_STAGE, ...slot(day, '08') },
        ],
        unavailability: [
          {
            id: 'u1',
            official_id: 'a',
            starts_at: `${day}T00:00:00Z`,
            ends_at: `${day}T23:00:00Z`,
          },
        ],
        stageWorkstations: [WATER],
      })
    ).toEqual([])
  })

  // Double-booking is event-wide, as in the grid: being on this stage and
  // another one in the same slot is still a person in two places.
  it('counts a double-booking that spans into another stage', () => {
    const [day] = DAYS
    const result = summarizeConflictsByDay({
      days: DAYS,
      assignments: [
        { official_id: 'a', workstation_id: WATER.id, ...slot(day, '08') },
        { official_id: 'a', workstation_id: OTHER_STAGE, ...slot(day, '08') },
      ],
      unavailability: [],
      stageWorkstations: [WATER],
    })
    expect(result).toEqual([{ day, overCapacity: 0, doubleBooked: 1, unavailable: 0 }])
  })

  // The day boundary is UTC, matching fetchAssignmentsForDay: a 23:00 UTC slot
  // belongs to that day's grid, not the next local day's.
  it('assigns a slot to its UTC calendar day', () => {
    const result = summarizeConflictsByDay({
      days: DAYS,
      assignments: [
        { official_id: 'a', workstation_id: WATER.id, ...slot('2026-12-06', '23') },
        { official_id: 'b', workstation_id: WATER.id, ...slot('2026-12-06', '23') },
      ],
      unavailability: [],
      stageWorkstations: [WATER],
    })
    expect(result.map((r) => r.day)).toEqual(['2026-12-06'])
  })

  it('leaves out days that are not in the stage', () => {
    expect(
      summarizeConflictsByDay({
        days: ['2026-12-06'],
        assignments: [
          { official_id: 'a', workstation_id: WATER.id, ...slot('2026-12-05', '08') },
          { official_id: 'b', workstation_id: WATER.id, ...slot('2026-12-05', '08') },
        ],
        unavailability: [],
        stageWorkstations: [WATER],
      })
    ).toEqual([])
  })
})
