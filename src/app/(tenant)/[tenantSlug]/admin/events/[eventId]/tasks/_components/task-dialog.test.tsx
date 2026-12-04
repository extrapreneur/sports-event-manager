import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within, act } from '@testing-library/react'
import { TaskDialog } from './task-dialog'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}))

vi.mock('@/lib/i18n/client', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('../actions', () => ({
  saveTask: vi.fn(),
  deleteTask: vi.fn(),
}))

vi.mock('@/lib/toast', () => ({
  toastError: vi.fn(),
}))

// The calendar popover measures itself; jsdom has no ResizeObserver.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
)

// A stage a few months ahead, derived from today like the seed — far enough
// that "the calendar opens on today's month" and "on the stage's month" differ.
function stageStartMonthsAhead(months: number): Date {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + months, 15, 8, 0))
}

/** The calendar grid's label for that month, e.g. "March 2027". */
function monthHeading(date: Date): string {
  return date.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

function renderDialog(stageStart: string | null) {
  render(
    <TaskDialog
      tenantId="t1"
      eventId="e1"
      stageId="s1"
      stageName="Day 1"
      stageStart={stageStart}
      officials={[]}
      stageTasks={[]}
      task={null}
      onClose={() => {}}
    />
  )
}

/** Opens the calendar popover of the date field with this label. */
function openCalendar(label: string) {
  // The group's accessible name comes from aria-labelledby (label + value),
  // so it is found by its aria-label attribute rather than by role name.
  const group = document.querySelector<HTMLElement>(`[role="group"][aria-label="${label}"]`)!
  fireEvent.click(within(group).getByRole('button', { name: /calendar/i }))
}

describe('TaskDialog', () => {
  it("opens an empty deadline's calendar on the stage's month", () => {
    const stageStart = stageStartMonthsAhead(3)
    renderDialog(stageStart.toISOString())

    openCalendar('tasks.deadlineLabel')

    expect(screen.getByRole('grid')).toHaveAttribute('aria-label', monthHeading(stageStart))
  })

  it("opens an empty start's calendar on the stage's month", () => {
    const stageStart = stageStartMonthsAhead(3)
    renderDialog(stageStart.toISOString())

    openCalendar('tasks.startLabel')

    expect(screen.getByRole('grid')).toHaveAttribute('aria-label', monthHeading(stageStart))
  })

  it('opens a filled deadline on its own month, not the stage’s', () => {
    const stageStart = stageStartMonthsAhead(3)
    const deadline = stageStartMonthsAhead(5)
    render(
      <TaskDialog
        tenantId="t1"
        eventId="e1"
        stageId="s1"
        stageName="Day 1"
        stageStart={stageStart.toISOString()}
        officials={[]}
        stageTasks={[]}
        task={{
          id: 'task1',
          name: 'Order bibs',
          description: null,
          color: null,
          stage_id: 's1',
          starts_at: null,
          deadline: deadline.toISOString(),
          done: false,
          assigneeIds: [],
          assigneeNames: [],
        }}
        onClose={() => {}}
      />
    )

    openCalendar('tasks.deadlineLabel')

    expect(screen.getByRole('grid')).toHaveAttribute('aria-label', monthHeading(deadline))
  })

  it('opens on the current month when the stage has no start', () => {
    renderDialog(null)

    openCalendar('tasks.deadlineLabel')

    expect(screen.getByRole('grid')).toHaveAttribute('aria-label', monthHeading(new Date()))
  })

  it('keeps dates outside the stage selectable — a soft limit, not a hard one', () => {
    const stageStart = stageStartMonthsAhead(3)
    renderDialog(stageStart.toISOString())

    openCalendar('tasks.deadlineLabel')

    // Only the month's own days: the padding days from the neighbouring months
    // at the grid's edges are always disabled by React Aria.
    const monthName = stageStart.toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' })
    const disabledInMonth = screen
      .getAllByRole('gridcell')
      .filter((cell) =>
        cell.querySelector('[aria-label]')?.getAttribute('aria-label')?.includes(monthName)
      )
      .filter((cell) => cell.getAttribute('aria-disabled') === 'true')
    expect(disabledInMonth).toEqual([])
  })
})

describe('TaskDialog start/deadline order', () => {
  /** An existing task whose start and deadline are the same moment — valid. */
  function renderEditDialog() {
    const when = stageStartMonthsAhead(3).toISOString()
    render(
      <TaskDialog
        tenantId="t1"
        eventId="e1"
        stageId="s1"
        stageName="Day 1"
        stageStart={when}
        officials={[]}
        stageTasks={[]}
        task={{
          id: 'task1',
          name: 'Order bibs',
          description: null,
          color: null,
          stage_id: 's1',
          starts_at: when,
          deadline: when,
          done: false,
          assigneeIds: [],
          assigneeNames: [],
        }}
        onClose={() => {}}
      />
    )
  }

  /** The day segment of the date field with this label. */
  function daySegment(label: string) {
    const group = document.querySelector<HTMLElement>(`[role="group"][aria-label="${label}"]`)!
    return within(group).getByRole('spinbutton', { name: /day/i })
  }

  /** Moves the start one day later, past the deadline, by keyboard. */
  function pushStartPastDeadline() {
    const day = daySegment('tasks.startLabel')
    act(() => day.focus())
    fireEvent.keyDown(day, { key: 'ArrowUp' })
  }

  function leaveField() {
    act(() => screen.getByRole('button', { name: 'tasks.save' }).focus())
  }

  const orderError = () => screen.queryByText('tasks.startAfterDeadline')

  it('flags a start after the deadline as soon as the field is left, before Save', () => {
    renderEditDialog()

    pushStartPastDeadline()
    leaveField()

    expect(orderError()).not.toBeNull()
  })

  it('flags it too when the deadline is moved before the start', () => {
    renderEditDialog()

    const day = daySegment('tasks.deadlineLabel')
    act(() => day.focus())
    fireEvent.keyDown(day, { key: 'ArrowDown' })
    leaveField()

    expect(orderError()).not.toBeNull()
  })

  it('says nothing while the user is still in the field', () => {
    renderEditDialog()

    pushStartPastDeadline()

    expect(orderError()).toBeNull()
  })

  it('clears the error when the start is removed', () => {
    renderEditDialog()
    pushStartPastDeadline()
    leaveField()

    fireEvent.click(screen.getByRole('button', { name: 'tasks.clearStart' }))

    expect(orderError()).toBeNull()
  })

  it('clears the error once the start is moved back before the deadline', () => {
    renderEditDialog()
    pushStartPastDeadline()
    leaveField()

    const day = daySegment('tasks.startLabel')
    act(() => day.focus())
    fireEvent.keyDown(day, { key: 'ArrowDown' })
    leaveField()

    expect(orderError()).toBeNull()
  })
})
