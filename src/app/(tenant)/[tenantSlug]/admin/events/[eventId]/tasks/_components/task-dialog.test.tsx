import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within, act, waitFor } from '@testing-library/react'
import { TaskDialog } from './task-dialog'
import { saveTask } from '../actions'
import { TASK_ITEM_CEILING } from '@/lib/tasks/item-drafts'

type TaskItem = NonNullable<React.ComponentProps<typeof TaskDialog>['task']>['items'][number]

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
          items: [],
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
          items: [],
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

describe('TaskDialog check-off items', () => {
  function renderWithItems(itemsOverride?: TaskItem[]) {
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
          name: 'Bibs',
          description: null,
          color: null,
          stage_id: 's1',
          starts_at: null,
          deadline: when,
          done: false,
          assigneeIds: [],
          assigneeNames: [],
          items: itemsOverride ?? [
            {
              id: 'item-a',
              label: 'Count bibs',
              ticked: true,
              tickedBy: 'user-anna',
              tickedByName: 'Anna',
              tickedAt: when,
            },
            {
              id: 'item-b',
              label: 'Hand out bibs',
              ticked: false,
              tickedBy: null,
              tickedByName: null,
              tickedAt: null,
            },
          ],
        }}
        onClose={() => {}}
      />
    )
  }

  const itemInputs = () =>
    screen.getAllByRole('textbox', { name: 'tasks.itemsHeading' }) as HTMLInputElement[]

  it('lists the task’s items in order and shows no ticks', () => {
    renderWithItems()

    expect(itemInputs().map((input) => input.value)).toEqual(['Count bibs', 'Hand out bibs'])
    expect(screen.queryByText(/Anna/)).toBeNull()
  })

  it('disables moving the first row up and the last row down', () => {
    renderWithItems()

    const ups = screen.getAllByRole('button', { name: 'tasks.itemMoveUp' })
    const downs = screen.getAllByRole('button', { name: 'tasks.itemMoveDown' })
    expect(ups[0]).toBeDisabled()
    expect(downs[1]).toBeDisabled()
    expect(ups[1]).toBeEnabled()
  })

  it('saves moved and added items with their ids in the new order, blank rows dropped', async () => {
    vi.mocked(saveTask).mockResolvedValue({ id: 'task1' })
    renderWithItems()

    fireEvent.click(screen.getAllByRole('button', { name: 'tasks.itemMoveUp' })[1])
    fireEvent.click(screen.getByRole('button', { name: 'tasks.addItem' }))
    fireEvent.change(itemInputs()[2], { target: { value: 'Collect bibs' } })
    fireEvent.click(screen.getByRole('button', { name: 'tasks.addItem' }))
    expect(itemInputs()).toHaveLength(4)

    fireEvent.click(screen.getByRole('button', { name: 'tasks.save' }))

    await waitFor(() => expect(saveTask).toHaveBeenCalled())
    expect(vi.mocked(saveTask).mock.calls[0][0].items).toEqual([
      { id: 'item-b', label: 'Hand out bibs' },
      { id: 'item-a', label: 'Count bibs' },
      { id: null, label: 'Collect bibs' },
    ])
  })

  it('adds a row on Enter in an item input and does not save', () => {
    vi.mocked(saveTask).mockClear()
    renderWithItems()

    fireEvent.keyDown(itemInputs()[0], { key: 'Enter' })

    expect(itemInputs()).toHaveLength(3)
    expect(saveTask).not.toHaveBeenCalled()
  })

  it('removes a blank new row when it loses focus', () => {
    renderWithItems()
    fireEvent.click(screen.getByRole('button', { name: 'tasks.addItem' }))
    expect(itemInputs()).toHaveLength(3)

    fireEvent.blur(itemInputs()[2])

    expect(itemInputs().map((input) => input.value)).toEqual(['Count bibs', 'Hand out bibs'])
  })

  it('leaves the other rows intact when Remove is clicked on a blank row', () => {
    renderWithItems()
    // The blank row is FIRST, so a row follows it: an index-based Remove after
    // the blur would hit that neighbour instead of the (already dropped) blank.
    fireEvent.change(itemInputs()[0], { target: { value: '' } })
    const blank = itemInputs()[0]
    const removeBlank = screen.getAllByRole('button', { name: 'actions.remove' })[0]

    // A real click blurs the blank row first, which already drops it, before
    // React re-renders; the Remove that follows must not hit a neighbour by index.
    act(() => {
      fireEvent.blur(blank)
      fireEvent.click(removeBlank)
    })

    expect(itemInputs().map((input) => input.value)).toEqual(['Hand out bibs'])
  })

  it('stops adding rows at the item limit', () => {
    renderWithItems(
      Array.from({ length: TASK_ITEM_CEILING }, (_, i) => ({
        id: `item-${i}`,
        label: `Item ${i}`,
        ticked: false,
        tickedBy: null,
        tickedByName: null,
        tickedAt: null,
      }))
    )

    expect(screen.getByRole('button', { name: 'tasks.addItem' })).toBeDisabled()
    fireEvent.keyDown(itemInputs()[0], { key: 'Enter' })
    expect(itemInputs()).toHaveLength(TASK_ITEM_CEILING)
  })

  // N86: with items, the items are the done state — no box to set it by hand.
  it('shows no done box while the task has items, and brings it back when they are all removed', () => {
    renderWithItems()
    expect(screen.queryByRole('checkbox', { name: 'tasks.doneLabel' })).toBeNull()

    fireEvent.click(screen.getAllByRole('button', { name: 'actions.remove' })[0])
    expect(screen.queryByRole('checkbox', { name: 'tasks.doneLabel' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'actions.remove' }))
    expect(screen.getByRole('checkbox', { name: 'tasks.doneLabel' })).toBeInTheDocument()
  })

  it('hides the done box of a single-entry task as soon as a first item is added', () => {
    renderDialog(null)
    expect(screen.getByRole('checkbox', { name: 'tasks.doneLabel' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'tasks.addItem' }))
    expect(screen.queryByRole('checkbox', { name: 'tasks.doneLabel' })).toBeNull()
  })
})

describe('TaskDialog on an archived event', () => {
  it('opens to read but cannot save, delete or edit items', () => {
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
          name: 'Bibs',
          description: null,
          color: null,
          stage_id: 's1',
          starts_at: null,
          deadline: when,
          done: false,
          assigneeIds: [],
          assigneeNames: [],
          items: [
            {
              id: 'item-a',
              label: 'Count bibs',
              ticked: false,
              tickedBy: null,
              tickedByName: null,
              tickedAt: null,
            },
          ],
        }}
        onClose={() => {}}
        locked
      />
    )

    expect(screen.getByRole('button', { name: 'tasks.save' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'tasks.delete' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'tasks.addItem' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'actions.remove' })).toBeDisabled()
    expect(screen.getByRole('textbox', { name: 'tasks.itemsHeading' })).toBeDisabled()
    // A task with items has no done box at all (N86), locked or not.
    expect(screen.queryByRole('checkbox', { name: 'tasks.doneLabel' })).toBeNull()
  })
})
