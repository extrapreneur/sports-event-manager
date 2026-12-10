import {
  computeDoubleBookedOfficials,
  computeOverCapacityCells,
  uniqueIdsFromCellKeys,
} from './grid-logic'
import { findUnavailableAssignments, type UnavailabilityPeriod } from './unavailability'

/** How many of each conflict one day of a stage has (N90). */
export interface DayConflictSummary {
  day: string
  overCapacity: number
  doubleBooked: number
  unavailable: number
}

interface ConflictAssignment {
  official_id: string
  workstation_id: string | null
  timeslot_start: string
  timeslot_end: string
}

/**
 * Per-day conflict counts for the days of a stage, for the scheduling page's
 * "conflicts on other days" row (N90).
 *
 * Built from the SAME functions the grid uses for the selected day's banners,
 * fed the same shape of rows, so the count on a day's entry is the count the
 * admin finds on arriving there. The dashboard's SQL version
 * (scheduling_warning_counts) differs in small ways — it filters on status and
 * counts time off per official, not per assignment — and reusing it would make
 * the row and the banners disagree.
 *
 * Each count matches its banner's heading:
 * - overCapacity: distinct work areas over their ceiling (the stage's areas only)
 * - doubleBooked: distinct officials on two work areas in one slot, across the
 *   whole event that day, as the grid counts it
 * - unavailable: assignments made over a declared absence
 *
 * Only days with at least one conflict are returned, in the order of `days`.
 */
export function summarizeConflictsByDay({
  days,
  assignments,
  unavailability,
  stageWorkstations,
}: {
  days: string[]
  assignments: ConflictAssignment[]
  unavailability: UnavailabilityPeriod[]
  stageWorkstations: { id: string; capacity_ceiling: number }[]
}): DayConflictSummary[] {
  // Keyed by UTC calendar day, the same boundary fetchAssignmentsForDay uses
  // to decide which day's grid an assignment belongs to. Normalised through
  // Date because PostgREST returns `+00:00` offsets, not a `Z` suffix.
  const byDay = new Map<string, ConflictAssignment[]>()
  for (const a of assignments) {
    const day = new Date(a.timeslot_start).toISOString().slice(0, 10)
    const list = byDay.get(day)
    if (list) list.push(a)
    else byDay.set(day, [a])
  }

  const stageWsIds = new Set(stageWorkstations.map((w) => w.id))

  const summaries: DayConflictSummary[] = []
  for (const day of days) {
    const dayAssignments = byDay.get(day) ?? []
    // The grid's activeAssignments: this stage's work areas only.
    const active = dayAssignments.filter(
      (a) => a.workstation_id !== null && stageWsIds.has(a.workstation_id)
    )
    const summary = {
      day,
      overCapacity: uniqueIdsFromCellKeys(computeOverCapacityCells(active, stageWorkstations)),
      doubleBooked: uniqueIdsFromCellKeys(computeDoubleBookedOfficials(dayAssignments)),
      unavailable: findUnavailableAssignments(active, unavailability).length,
    }
    if (summary.overCapacity + summary.doubleBooked + summary.unavailable > 0) {
      summaries.push(summary)
    }
  }
  return summaries
}
