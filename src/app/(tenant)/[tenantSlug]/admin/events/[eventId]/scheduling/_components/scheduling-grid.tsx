'use client'

import { ChevronDown, Clock, Layers } from 'lucide-react'
import { useState, useMemo, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { getAllocableDays } from '@/lib/scheduling/allocable-range'
import {
  generateSlotsForDay,
  slotEndTime,
  isWithinWindow,
  computeOverCapacityCells,
  computeOverCapacityDetails,
  computeDoubleBookedOfficials,
  computeDoubleBookedDetails,
  uniqueIdsFromCellKeys,
  formatSlotLabel,
} from '@/lib/scheduling/grid-logic'
import { useTranslation } from '@/lib/i18n/client'
import { useLanguage } from '@/components/i18n-provider'
import { getAssignmentsForCell, buildPickerCandidates } from './grid-helpers'
import { EmptyStateCard } from '@/components/ui/empty-state'
import { SetupEmptyState } from './setup-empty-state'
import { SchedulingWarningLegend } from './scheduling-legend'
import { SchedulingPrintStyles, SchedulingPrintHeader } from './scheduling-print-chrome'
import { SchedulingToolbar } from './scheduling-toolbar'
import { ConflictBanners } from './conflict-banners'
import type { DayConflictSummary } from '@/lib/scheduling/stage-conflicts'
import { PersonDragPicker } from './person-drag-picker'
import { TimeOffPopup } from './time-off-popup'
import { useTimeOffPopup } from './use-time-off-popup'
import { setUnavailability, clearUnavailability } from '../unavailability-actions'
import { toastError } from '@/lib/toast'
import {
  buildUnavailableSlotKeys,
  buildUnavailableSlotMap,
  findUnavailableAssignments,
  type UnavailabilityPeriod,
} from '@/lib/scheduling/unavailability'
import { SchedulingViewToggle } from './scheduling-view-toggle'
import { LinkButton } from '@/components/ui/link-button'
import { STAGE_TASKS_ANCHOR } from './stage-tasks-block'
import { ByPersonGrid } from './by-person-grid'
import { ByWorkAreaGrid } from './by-work-area-grid'
import { useSchedulingGridInteraction } from './use-scheduling-grid-interaction'
import { useSchedulingAutosave } from './use-scheduling-autosave'
import { CellActionPopup } from './cell-action-popup'
import { WsSlotModal } from './ws-slot-modal'
import type {
  Stage,
  WorkstationData,
  OfficialData,
  AssignmentData,
  LocalAssignment,
  PickerCandidate,
  SchedulingView,
} from './scheduling-types'

// ─── Types ───────────────────────────────────────────────────────────────────

interface Props {
  tenantSlug: string
  tenantId: string
  eventId: string
  granularityMin: number
  stages: Stage[]
  workstations: WorkstationData[]
  officials: OfficialData[]
  initialAssignments: AssignmentData[]
  /** Absences overlapping the day on screen. Blocking: the save action
   *  refuses an assignment that lands on one. */
  unavailability: UnavailabilityPeriod[]
  initialSelectedDay: string
  initialSelectedStageId: string
  /** N72: the selected stage's tasks, shown in a block below the grid. */
  taskCount?: number
  overdueTaskCount?: number
  /** N90: conflict counts for the stage's other days, from the server. */
  otherDayConflicts?: DayConflictSummary[]
}

// A per-viewer convenience: remembered in this browser only, and the grid
// shows when storage is unavailable.
const GRID_OPEN_KEY = 'sched-grid-open'

// ─── Component ───────────────────────────────────────────────────────────────

export function SchedulingGrid({
  tenantSlug,
  tenantId,
  granularityMin,
  stages,
  workstations,
  officials,
  initialAssignments,
  unavailability,
  initialSelectedDay,
  initialSelectedStageId,
  taskCount = 0,
  overdueTaskCount = 0,
  otherDayConflicts = [],
}: Props) {
  const { t } = useTranslation('admin')
  const language = useLanguage()
  const router = useRouter()
  // The server already resolved the right stage (honoring a `?stage=` param
  // if one named a real stage of this event, falling back to
  // getCurrentStage/first otherwise) — trust that instead of re-deriving it
  // here, so a "review this warning" link actually lands on the flagged stage.
  const [selectedStageId, setSelectedStageId] = useState<string>(initialSelectedStageId)
  const [view, setView] = useState<SchedulingView>('by-person')
  // N72: with many work areas and officials the grid runs far down the page
  // and the tasks block below it goes unseen. Folding the grid away brings
  // the tasks up; the "tasks below" link says they are there either way.
  const [gridOpen, setGridOpen] = useState(true)

  useEffect(() => {
    try {
      // After mount, like the sidebar's collapse state: localStorage is not
      // there during SSR, and reading it earlier would break hydration.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (window.localStorage.getItem(GRID_OPEN_KEY) === 'false') setGridOpen(false)
    } catch {
      // Storage blocked: the grid stays open.
    }
  }, [])

  function toggleGridOpen() {
    const next = !gridOpen
    setGridOpen(next)
    try {
      window.localStorage.setItem(GRID_OPEN_KEY, String(next))
    } catch {
      // Storage blocked: the choice lasts for this page only.
    }
  }

  // A conflict banner's "Open the … view": switch to the view that marks the
  // conflict, and unfold the grid if it was folded away — otherwise the
  // switch would happen out of sight.
  function showView(next: SchedulingView) {
    setView(next)
    if (!gridOpen) toggleGridOpen()
  }

  // N90: from the "other days" banner — go to that day, and to the view that
  // marks its conflicts when they all point to the same one.
  function goToConflictDay(day: string, nextView: SchedulingView | null) {
    if (nextView) showView(nextView)
    else if (!gridOpen) toggleGridOpen()
    changeDay(day)
  }
  const [selectedDay, setSelectedDay] = useState<string>(initialSelectedDay)

  // The assignments the server sent are scoped to `initialSelectedDay` — when the
  // user picks a different day, push it into the URL so the server re-fetches
  // that day's assignments instead of the client trying to slice a broader set
  // it never received. `stage` is always carried along too: page.tsx falls
  // back to getCurrentStage()/stages[0] whenever `?stage=` is absent, and for
  // an event whose dates have already passed, getCurrentStage() never matches
  // anything — so a `day`-only URL silently reverts to the wrong stage (and,
  // via its allocable days, the wrong day too) on any full reload.
  function changeDay(day: string, stageId: string = selectedStageId) {
    setSelectedDay(day)
    router.push(`?stage=${stageId}&day=${day}`, { scroll: false })
  }

  function handleSelectStage(id: string) {
    const stage = stages.find((s) => s.id === id)
    if (!stage) return
    setSelectedStageId(id)
    closePickerCell()
    closeCellActionCell()
    changeDay(getAllocableDays(stage)[0] ?? '', id)
  }

  const {
    closePickerCell,
    cellActionCell,
    openCellActionCell,
    closeCellActionCell,
    expandedWorkAreas,
    toggleExpandedWorkArea,
    pendingCells,
    beginPending,
    endPending,
    wsSlotModal,
    openWsSlotModal,
    closeWsSlotModal,
    wsSlotModalSearch,
    setWsSlotModalSearch,
    wsDrag,
    startWsDrag,
    updateWsDragCurrent,
    endWsDrag,
    personDrag,
    startPersonDrag,
    updatePersonDragCurrent,
    endPersonDrag,

    personDragPicker,
    openPersonDragPicker,
    closePersonDragPicker,

    dragOfficialPicker,
    openDragOfficialPicker,
    closeDragOfficialPicker,
    dragPickerSearch,
    setDragPickerSearch,
    dragSaving,
    setDragSaving,
  } = useSchedulingGridInteraction()

  const autosave = useSchedulingAutosave({
    tenantSlug,
    tenantId,
    granularityMin,
    initialAssignments,
    beginPending,
    endPending,
  })
  const { assignments } = autosave
  const addAssignment = autosave.addAssignment
  const handleWsSlotRemove = autosave.handleWsSlotRemove

  const selectedStage = stages.find((s) => s.id === selectedStageId) ?? stages[0]

  const availableDays = useMemo(
    () => (selectedStage ? getAllocableDays(selectedStage) : []),
    [selectedStage]
  )

  const slots = useMemo(
    () =>
      selectedStage && selectedDay
        ? generateSlotsForDay(selectedStage, selectedDay, granularityMin)
        : [],
    [selectedStage, selectedDay, granularityMin]
  )

  const stageWorkstations = useMemo(
    () => workstations.filter((w) => w.stage_id === selectedStageId),
    [workstations, selectedStageId]
  )

  // ─── Derived conflict data ────────────────────────────────────────────────

  const activeAssignments = useMemo(() => {
    const stageWsIds = new Set(stageWorkstations.map((w) => w.id))
    return assignments.filter((a) => stageWsIds.has(a.workstation_id))
  }, [assignments, stageWorkstations])

  const overCapacityCells = useMemo(
    () => computeOverCapacityCells(activeAssignments, stageWorkstations),
    [activeAssignments, stageWorkstations]
  )

  const doubleBookedOfficials = useMemo(
    () => computeDoubleBookedOfficials(assignments),
    [assignments]
  )

  // Cells covered by a declared absence, as `officialId:slotStartISO` keys —
  // the same shape as doubleBookedOfficials, so the grid's per-cell lookup
  // stays one `.has()` rather than a scan over periods.
  const unavailableSlots = useMemo(
    () => buildUnavailableSlotKeys(unavailability, slots, granularityMin),
    [unavailability, slots, granularityMin]
  )

  // Same pass, but keeping the periods themselves — the grid needs to know
  // WHO recorded an absence to pick its hatch and its tooltip, not just that
  // one exists.
  const periodsByCell = useMemo(
    () => buildUnavailableSlotMap(unavailability, slots, granularityMin),
    [unavailability, slots, granularityMin]
  )

  // Assignments an admin has made over someone's declared absence. This WARNS
  // and never blocks: the capacity rule this follows treats an over-ceiling
  // assignment the same way, and on event day an admin must be able to call
  // someone in regardless of a declaration made weeks earlier.
  const unavailableConflicts = useMemo(
    () => findUnavailableAssignments(activeAssignments, unavailability),
    [activeAssignments, unavailability]
  )

  const unavailableDetails = useMemo(() => {
    const nameById = new Map(officials.map((o) => [o.id, o.name]))
    // Sorted by start so the banner can group per official and still list
    // each person's times in order.
    return [...unavailableConflicts]
      .sort((a, b) => Date.parse(a.timeslot_start) - Date.parse(b.timeslot_start))
      .map((a) => ({
        officialName: nameById.get(a.official_id) ?? t('scheduling.removedOfficial'),
        time: formatSlotLabel(new Date(a.timeslot_start), language),
      }))
  }, [unavailableConflicts, officials, language, t])

  const overCapacityCount = useMemo(
    () => uniqueIdsFromCellKeys(overCapacityCells),
    [overCapacityCells]
  )

  const doubleBookedCount = useMemo(
    () => uniqueIdsFromCellKeys(doubleBookedOfficials),
    [doubleBookedOfficials]
  )

  const doubleBookedDetails = useMemo(
    () =>
      computeDoubleBookedDetails(
        doubleBookedOfficials,
        assignments,
        officials,
        workstations,
        language
      ),
    [doubleBookedOfficials, assignments, officials, workstations, language]
  )

  const overCapacityDetails = useMemo(
    () =>
      computeOverCapacityDetails(
        overCapacityCells,
        activeAssignments,
        stageWorkstations,
        officials,
        language,
        t('scheduling.removedOfficial')
      ),
    [overCapacityCells, activeAssignments, stageWorkstations, officials, language, t]
  )

  const handleWsExpandedSlotClick = useCallback(
    (wsId: string, wsName: string, slotIndex: number, slot: Date) => {
      const slotEnd = slotEndTime(slot, granularityMin).toISOString()
      openWsSlotModal({
        workstationId: wsId,
        wsName,
        slotIndex,
        slotStart: slot.toISOString(),
        slotEnd,
      })
    },
    [granularityMin, openWsSlotModal]
  )

  // Finalize a by-work-area drag on mouseup (window-level so it can't get stuck
  // if the mouse leaves the table before releasing). The listener re-subscribes
  // whenever `wsDrag` changes (it's in the dependency array below), so reading
  // it directly here always sees the current value — no functional-updater
  // needed to avoid a stale closure.
  useEffect(() => {
    if (!wsDrag) return

    function handleUp() {
      if (!wsDrag) return
      const { workstationId, wsName, slotIndex, startIdx, currentIdx } = wsDrag
      const lo = Math.min(startIdx, currentIdx)
      const hi = Math.max(startIdx, currentIdx)
      endWsDrag()

      if (lo === hi) {
        // No movement — treat as an ordinary click on a single slot.
        const slot = slots[lo]
        if (slot) handleWsExpandedSlotClick(workstationId, wsName, slotIndex, slot)
        return
      }

      const ws = stageWorkstations.find((w) => w.id === workstationId)
      const validCells: string[] = []
      for (let i = lo; i <= hi; i++) {
        const slot = slots[i]
        if (!slot) continue
        if (ws && !isWithinWindow(slot, granularityMin, ws.workstation_operating_windows)) continue
        const slotStart = slot.toISOString()
        const occupied = activeAssignments.some(
          (a) =>
            a.workstation_id === workstationId &&
            a.slot_index === slotIndex &&
            a.timeslot_start === slotStart
        )
        if (occupied) continue
        validCells.push(slotStart)
      }

      if (validCells.length > 0) {
        openDragOfficialPicker({
          workstationId,
          wsName,
          slotIndex,
          cellStarts: validCells,
        })
      }
    }

    window.addEventListener('pointerup', handleUp)
    return () => window.removeEventListener('pointerup', handleUp)
  }, [
    wsDrag,
    slots,
    stageWorkstations,
    granularityMin,
    activeAssignments,
    handleWsExpandedSlotClick,
    endWsDrag,
    openDragOfficialPicker,
  ])

  // Slots the open picking surface applies to: one for a single-cell click,
  // the painted run for a drag gesture. Whichever is open feeds the same
  // candidate builder, so the two surfaces agree on who is pickable.
  const pickerCellStarts = useMemo(() => {
    if (dragOfficialPicker) return dragOfficialPicker.cellStarts
    if (wsSlotModal) return [wsSlotModal.slotStart]
    return []
  }, [dragOfficialPicker, wsSlotModal])

  const pickerCandidates = useMemo<PickerCandidate[]>(
    () =>
      pickerCellStarts.length > 0
        ? buildPickerCandidates(officials, pickerCellStarts, activeAssignments, periodsByCell)
        : [],
    [pickerCellStarts, officials, activeAssignments, periodsByCell]
  )

  // ─── Handlers ────────────────────────────────────────────────────────────

  async function handleCellClick(
    officialId: string,
    slot: Date,
    ws?: WorkstationData,
    anchor?: HTMLElement
  ) {
    const slotStart = slot.toISOString()
    const existing = getAssignmentsForCell(assignments, officialId, slotStart)

    if (existing.length > 0 && !ws) {
      const rect = anchor?.getBoundingClientRect()
      openCellActionCell({
        assignments: existing,
        labelBy: 'workArea',
        anchorTop: rect ? rect.top : 0,
        anchorLeft: rect ? rect.left : 0,
        anchorBottom: rect ? rect.bottom : 0,
      })
    } else if (ws) {
      const slotEnd = slotEndTime(slot, granularityMin).toISOString()
      const slotIdx = autosave.nextLocalFreeSlot(activeAssignments, ws.id, slotStart)
      closePickerCell()

      const key = `p:${officialId}:${slotStart}`
      beginPending(key)
      await autosave.persistAdditions([
        {
          official_id: officialId,
          workstation_id: ws.id,
          timeslot_start: slotStart,
          timeslot_end: slotEnd,
          slot_index: slotIdx,
        },
      ])
      endPending(key)
    }
    // No else branch any more. Picking a work area for an empty by-person cell
    // is now the drag picker's job — a click is just a one-slot drag — and
    // this used to open a second, older menu that offered no time-off option.
  }

  async function handleCellAction(action: 'remove' | 'assigned', assignment: LocalAssignment) {
    closeCellActionCell()
    await autosave.handleCellAction(action, assignment)
  }

  function handleOverflowClick(overflowAssignments: LocalAssignment[], anchor: HTMLElement) {
    const rect = anchor.getBoundingClientRect()
    openCellActionCell({
      assignments: overflowAssignments,
      labelBy: 'official',
      anchorTop: rect.top,
      anchorLeft: rect.left,
      anchorBottom: rect.bottom,
    })
  }

  function handleWsSlotAdd(officialId: string) {
    if (!wsSlotModal) return
    const { workstationId, slotIndex, slotStart, slotEnd } = wsSlotModal
    closeWsSlotModal()
    addAssignment(workstationId, slotIndex, slotStart, slotEnd, officialId)
  }

  // ─── Drag-to-paint (by-work-area, expanded numbered slot rows) ───────────

  function handleWsDragStart(wsId: string, wsName: string, slotIndex: number, idx: number) {
    if (dragSaving) return
    startWsDrag(wsId, wsName, slotIndex, idx)
  }

  function handleWsDragEnter(wsId: string, slotIndex: number, idx: number) {
    updateWsDragCurrent(wsId, slotIndex, idx)
  }

  async function handleDragOfficialPick(officialId: string) {
    if (!dragOfficialPicker) return
    const picker = dragOfficialPicker
    closeDragOfficialPicker()
    setDragSaving(true)
    await autosave.handleDragOfficialPick(picker, officialId)
    setDragSaving(false)
  }

  // ─── Time-off cell popup ──────────────────────────────────────────────────

  const {
    cell: timeOffCell,
    open: handleTimeOffClick,
    close: closeTimeOffPopup,
  } = useTimeOffPopup()
  const [removingPeriodId, setRemovingPeriodId] = useState<string | null>(null)

  async function handleTimeOffRemove(periodId: string) {
    setRemovingPeriodId(periodId)
    const result = await clearUnavailability({ tenantSlug, tenantId, periodId })
    setRemovingPeriodId(null)

    if (result.error) {
      toastError(result.error.startsWith('scheduling.') ? t(result.error) : result.error)
      // A refused delete leaves the period in place, so the popup would be
      // lying if it stayed open showing a row that is still there.
      if (result.notOwned) closeTimeOffPopup()
      return
    }

    closeTimeOffPopup()
    router.refresh()
  }

  // ─── Drag-to-paint (by-person rows) ───────────────────────────────────────
  //
  // The gesture mirrors the by-work-area paint, but asks a different question
  // on release: that one knows the station and asks who, this one knows the
  // person and asks what — a work area, or time off.

  function handlePersonDragStart(officialId: string, officialName: string, idx: number) {
    if (dragSaving) return
    startPersonDrag(officialId, officialName, idx)
  }

  function handlePersonDragEnter(officialId: string, idx: number) {
    updatePersonDragCurrent(officialId, idx)
  }

  // Pointer-up anywhere ends the paint, not just over a cell: releasing
  // outside the grid must not leave a drag stuck on.
  useEffect(() => {
    if (!personDrag) return

    function handleUp() {
      const drag = personDrag
      if (!drag) return
      endPersonDrag()

      const from = Math.min(drag.startIdx, drag.currentIdx)
      const to = Math.max(drag.startIdx, drag.currentIdx)
      const cellStarts = slots.slice(from, to + 1).map((s) => s.toISOString())
      if (cellStarts.length === 0) return

      openPersonDragPicker({
        officialId: drag.officialId,
        officialName: drag.officialName,
        cellStarts,
      })
    }

    document.addEventListener('pointerup', handleUp)
    return () => document.removeEventListener('pointerup', handleUp)
  }, [personDrag, slots, endPersonDrag, openPersonDragPicker])

  async function handlePersonDragPickWorkstation(workstationId: string) {
    if (!personDragPicker) return
    const picker = personDragPicker
    closePersonDragPicker()
    setDragSaving(true)
    await autosave.handlePersonPaint(picker.officialId, workstationId, picker.cellStarts)
    setDragSaving(false)
  }

  async function handlePersonDragPickTimeOff() {
    if (!personDragPicker) return
    const picker = personDragPicker
    closePersonDragPicker()
    setDragSaving(true)

    // The painted run is contiguous slots, so one period spanning the whole
    // run — not one row per cell. That is the point of storing an interval.
    const starts = picker.cellStarts.map((c) => new Date(c).getTime())
    const startsAt = new Date(Math.min(...starts)).toISOString()
    const endsAt = slotEndTime(new Date(Math.max(...starts)), granularityMin).toISOString()

    const result = await setUnavailability({
      tenantSlug,
      tenantId,
      officialId: picker.officialId,
      startsAt,
      endsAt,
    })

    setDragSaving(false)

    if (result.error) {
      toastError(result.error.startsWith('scheduling.') ? t(result.error) : result.error)
      return
    }

    // The grid reads unavailability on the server, so the new period only
    // appears once the route re-renders.
    router.refresh()
  }

  // ─── Render ───────────────────────────────────────────────────────────────

  if (stages.length === 0) {
    return (
      <EmptyStateCard
        Icon={Layers}
        title={t('scheduling.noStagesTitle')}
        description={t('scheduling.noStagesHint')}
      />
    )
  }

  return (
    <div>
      <SchedulingPrintStyles />

      <SchedulingPrintHeader stageName={selectedStage?.name} selectedDay={selectedDay} />

      <SchedulingToolbar
        stages={stages}
        selectedStage={selectedStage}
        selectedStageId={selectedStageId}
        onSelectStage={handleSelectStage}
        availableDays={availableDays}
        selectedDay={selectedDay}
        onSelectDay={(day) => changeDay(day)}
        dragSaving={dragSaving}
      />

      <ConflictBanners
        overCapacityCount={overCapacityCount}
        overCapacityDetails={overCapacityDetails}
        doubleBookedCount={doubleBookedCount}
        doubleBookedDetails={doubleBookedDetails}
        unavailableDetails={unavailableDetails}
        view={view}
        gridOpen={gridOpen}
        onShowView={showView}
        // Filtered here as well as on the server: changeDay moves selectedDay
        // at once, while the server's list for the new day arrives a beat
        // later, and the day just opened must not list itself as "another".
        otherDayConflicts={otherDayConflicts.filter((d) => d.day !== selectedDay)}
        onGoToDay={goToConflictDay}
      />

      <div className="no-print mb-5 flex flex-wrap items-center gap-x-6 gap-y-3">
        {gridOpen && <SchedulingViewToggle view={view} onChange={setView} />}
        <LinkButton
          onPress={toggleGridOpen}
          aria-expanded={gridOpen}
          aria-controls="scheduling-grid-body"
          startContent={
            <ChevronDown
              aria-hidden="true"
              className={`h-4 w-4 transition-transform ${gridOpen ? '' : '-rotate-90'}`}
            />
          }
        >
          {gridOpen ? t('scheduling.hideGrid') : t('scheduling.showGrid')}
        </LinkButton>
        {taskCount > 0 && (
          <a
            href={`#${STAGE_TASKS_ANCHOR}`}
            className="ml-auto inline-flex items-center gap-2 text-sm font-semibold text-ink-soft hover:text-ink hover:underline"
          >
            {t('scheduling.tasksBelow', { count: taskCount })}
            {overdueTaskCount > 0 && (
              <span className="rounded-full bg-status-pending-bg px-2 py-0.5 text-xs font-medium text-status-pending-text">
                {t('tasks.overdueCount', { count: overdueTaskCount })}
              </span>
            )}
            <span aria-hidden="true">↓</span>
          </a>
        )}
      </div>

      {/* Grid. Folded with a class rather than unmounted, so it keeps its
          state and still prints. */}
      <div id="scheduling-grid-body" className={gridOpen ? undefined : 'hidden print:block'}>
        {officials.length === 0 && stageWorkstations.length === 0 ? (
          <SetupEmptyState />
        ) : slots.length === 0 ? (
          <EmptyStateCard
            Icon={Clock}
            title={t('scheduling.noTimeRangeTitle')}
            description={t('scheduling.noTimeRangeHint')}
          />
        ) : view === 'by-person' ? (
          <ByPersonGrid
            slots={slots}
            granularityMin={granularityMin}
            officials={officials}
            stageWorkstations={stageWorkstations}
            activeAssignments={activeAssignments}
            doubleBookedOfficials={doubleBookedOfficials}
            unavailableSlots={unavailableSlots}
            periodsByCell={periodsByCell}
            personDrag={personDrag}
            pendingPaint={
              personDragPicker
                ? {
                    officialId: personDragPicker.officialId,
                    cellStarts: new Set(personDragPicker.cellStarts),
                  }
                : null
            }
            onPersonDragStart={handlePersonDragStart}
            onPersonDragEnter={handlePersonDragEnter}
            onTimeOffClick={handleTimeOffClick}
            onCellClick={handleCellClick}
            pendingCells={pendingCells}
          />
        ) : (
          <ByWorkAreaGrid
            slots={slots}
            granularityMin={granularityMin}
            officials={officials}
            stageWorkstations={stageWorkstations}
            activeAssignments={activeAssignments}
            overCapacityCells={overCapacityCells}
            expandedWorkAreas={expandedWorkAreas}
            pendingCells={pendingCells}
            onToggleExpand={toggleExpandedWorkArea}
            onWsExpandedSlotClick={handleWsExpandedSlotClick}
            onOverflowClick={handleOverflowClick}
            wsDrag={wsDrag}
            onWsDragStart={handleWsDragStart}
            onWsDragEnter={handleWsDragEnter}
            dragOfficialPicker={dragOfficialPicker}
          />
        )}
      </div>

      {/* Action popup — status change / remove for an existing assignment */}
      {cellActionCell && (
        <CellActionPopup
          cellActionCell={cellActionCell}
          officials={officials}
          workstations={workstations}
          onAction={handleCellAction}
        />
      )}

      {timeOffCell && (
        <TimeOffPopup
          cell={timeOffCell}
          onRemove={handleTimeOffRemove}
          removingId={removingPeriodId}
        />
      )}

      {personDragPicker && (
        <PersonDragPicker
          picker={personDragPicker}
          openWorkstations={stageWorkstations.filter((ws) =>
            personDragPicker.cellStarts.every((cs) =>
              isWithinWindow(new Date(cs), granularityMin, ws.workstation_operating_windows)
            )
          )}
          // Occupancy at the painted slots. The max rather than a per-slot
          // figure: the picker offers one choice for the whole run, so the
          // number that matters is the tightest slot in it.
          countFor={(wsId) =>
            Math.max(
              ...personDragPicker.cellStarts.map(
                (cs) =>
                  activeAssignments.filter(
                    (a) => a.workstation_id === wsId && a.timeslot_start === cs
                  ).length
              )
            )
          }
          onPickWorkstation={handlePersonDragPickWorkstation}
          onPickTimeOff={handlePersonDragPickTimeOff}
          onClose={closePersonDragPicker}
        />
      )}

      {/* One picking surface for both gestures: a single-cell click on a
          by-work-area expanded row, and a drag-painted run of cells. */}
      {wsSlotModal && (
        <WsSlotModal
          title={t('scheduling.slotModalTitle', {
            index: wsSlotModal.slotIndex,
            ws: wsSlotModal.wsName,
            time: formatSlotLabel(new Date(wsSlotModal.slotStart), language),
          })}
          listLabel={t('scheduling.slotModalAvailable', {
            time: formatSlotLabel(new Date(wsSlotModal.slotStart), language),
          })}
          candidates={pickerCandidates}
          search={wsSlotModalSearch}
          onSearchChange={setWsSlotModalSearch}
          assignedInSlot={activeAssignments.filter(
            (a) =>
              a.workstation_id === wsSlotModal.workstationId &&
              a.timeslot_start === wsSlotModal.slotStart &&
              a.slot_index === wsSlotModal.slotIndex
          )}
          officials={officials}
          onRemove={handleWsSlotRemove}
          onAdd={handleWsSlotAdd}
          onClose={closeWsSlotModal}
        />
      )}

      {dragOfficialPicker && (
        <WsSlotModal
          title={t('scheduling.dragPaintPickPerson', {
            count: dragOfficialPicker.cellStarts.length,
          })}
          listLabel={t('scheduling.dragPaintRange', {
            ws: dragOfficialPicker.wsName,
            from: formatSlotLabel(new Date(dragOfficialPicker.cellStarts[0]!), language),
            to: formatSlotLabel(
              new Date(dragOfficialPicker.cellStarts[dragOfficialPicker.cellStarts.length - 1]!),
              language
            ),
          })}
          candidates={pickerCandidates}
          search={dragPickerSearch}
          onSearchChange={setDragPickerSearch}
          // A painted run only covers cells that were empty, so there is
          // never anything to offer removal for here.
          assignedInSlot={[]}
          officials={officials}
          onAdd={handleDragOfficialPick}
          onClose={closeDragOfficialPicker}
          // Opened from the drag's own `pointerup`, so the release that ends
          // the drag must not choose the row it lands on.
          openedMidGesture
        />
      )}

      {gridOpen && <SchedulingWarningLegend />}
    </div>
  )
}
