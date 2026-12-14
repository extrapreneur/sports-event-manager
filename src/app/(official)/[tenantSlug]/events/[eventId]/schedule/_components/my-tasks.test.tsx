import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MyTasks, type MyTask } from './my-tasks'
import { setMyTaskItemTicked, toggleMyTaskDone } from '../actions'

vi.mock('../actions', () => ({
  toggleChecklistItem: vi.fn(() => Promise.resolve({})),
  toggleMyTaskDone: vi.fn(() => Promise.resolve({})),
  setMyTaskItemTicked: vi.fn(() => Promise.resolve({})),
}))

const STRINGS = {
  title: 'My tasks',
  overdue: 'Overdue',
  withYou: 'With you on this task: {{names}}',
  markDone: 'The task is done',
  doneBy: 'Marked done by {{name}} at {{time}}',
  itemProgress: '{{ticked}}/{{total}} checked off',
  archived: 'This event is archived. Tasks can no longer be checked off.',
}

const CHECKLIST_STRINGS = {
  toggleLabel: 'Check off',
  checkedBy: 'Checked by {{name}} at {{time}}',
  someone: 'someone',
  confirmTitle: 'Are you sure?',
  confirmBody: '{{name}} checked this off. Uncheck it anyway?',
  confirmCancel: 'No, keep it',
  confirmConfirm: 'Yes, uncheck',
  saveFailed: 'Could not save. Try again.',
  saving: 'Saving…',
}

const TASK: MyTask = {
  id: 'task-1',
  name: 'Set up finish arch',
  description: 'Arch is in the shed',
  color: 'sky',
  stageName: 'Day 1',
  starts_at: null,
  // Far in the future, so the task is never overdue whatever day the suite runs.
  deadline: '2099-12-01T10:00:00.000Z',
  doneCheck: null,
  coAssignees: ['Bob'],
  items: [],
}

const BOB_TICK = { checked_by: 'u-bob', checked_at: '2099-12-01T08:00:00.000Z', actorName: 'Bob' }

const TASK_WITH_ITEMS: MyTask = {
  ...TASK,
  items: [
    { id: 'item-a', label: 'Unload the arch', check: BOB_TICK },
    { id: 'item-b', label: 'Inflate the arch', check: null },
  ],
}

function renderTasks(tasks: MyTask[]) {
  return render(
    <MyTasks
      tasks={tasks}
      tenantSlug="viadal"
      currentUserId="u-me"
      strings={STRINGS}
      checklistStrings={CHECKLIST_STRINGS}
    />
  )
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('MyTasks', () => {
  it('renders nothing without tasks', () => {
    const { container } = renderTasks([])
    expect(container).toBeEmptyDOMElement()
  })

  it('shows the task, its stage, notes and co-assignees', () => {
    renderTasks([TASK])
    expect(screen.getByRole('heading', { name: 'My tasks' })).toBeInTheDocument()
    expect(screen.getByText('Set up finish arch')).toBeInTheDocument()
    expect(screen.getByText(/^Day 1 · /)).toBeInTheDocument()
    expect(screen.getByText('With you on this task: Bob')).toBeInTheDocument()
    expect(screen.getByText('Arch is in the shed')).toBeInTheDocument()
    expect(screen.queryByText('Overdue')).not.toBeInTheDocument()
  })

  it('marks an undone task past its deadline as overdue', () => {
    renderTasks([{ ...TASK, deadline: '2000-01-01T10:00:00.000Z' }])
    expect(screen.getByText('Overdue')).toBeInTheDocument()
  })

  it('ticks the task done through toggleMyTaskDone', async () => {
    renderTasks([TASK])
    fireEvent.click(screen.getByRole('checkbox', { name: 'Check off: The task is done' }))
    await waitFor(() =>
      expect(toggleMyTaskDone).toHaveBeenCalledWith({
        tenantSlug: 'viadal',
        id: 'task-1',
        checked: true,
      })
    )
  })

  it('shows who ticked it, and asks before clearing a colleague’s tick', async () => {
    renderTasks([
      {
        ...TASK,
        doneCheck: {
          checked_by: 'u-bob',
          checked_at: '2099-12-01T08:00:00.000Z',
          actorName: 'Bob',
        },
      },
    ])
    expect(screen.getByText(/Marked done by Bob at/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('checkbox', { name: 'Check off: The task is done' }))
    expect(await screen.findByText('Bob checked this off. Uncheck it anyway?')).toBeInTheDocument()
    expect(toggleMyTaskDone).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Yes, uncheck' }))
    await waitFor(() =>
      expect(toggleMyTaskDone).toHaveBeenCalledWith({
        tenantSlug: 'viadal',
        id: 'task-1',
        checked: false,
      })
    )
  })
})

describe('MyTasks with check-off items', () => {
  it('shows progress and one row per item, and no done checkbox', () => {
    renderTasks([TASK_WITH_ITEMS])
    expect(screen.getByText('1/2 checked off')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Check off: Unload the arch' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Check off: Inflate the arch' })).not.toBeChecked()
    expect(screen.getByText(/Checked by Bob at/)).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'Check off: The task is done' })).toBeNull()
  })

  it('ticks an item through setMyTaskItemTicked', async () => {
    renderTasks([TASK_WITH_ITEMS])
    fireEvent.click(screen.getByRole('checkbox', { name: 'Check off: Inflate the arch' }))
    await waitFor(() =>
      expect(setMyTaskItemTicked).toHaveBeenCalledWith({
        tenantSlug: 'viadal',
        id: 'item-b',
        checked: true,
      })
    )
    expect(toggleMyTaskDone).not.toHaveBeenCalled()
  })

  it('shows a done task with items as text', () => {
    renderTasks([{ ...TASK_WITH_ITEMS, doneCheck: BOB_TICK }])
    expect(screen.getByText(/The task is done/)).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'Check off: The task is done' })).toBeNull()
  })
})

describe('MyTasks on an archived event', () => {
  function renderLocked(tasks: MyTask[]) {
    render(
      <MyTasks
        tasks={tasks}
        tenantSlug="viadal"
        currentUserId="u-me"
        strings={STRINGS}
        checklistStrings={CHECKLIST_STRINGS}
        locked
      />
    )
  }

  it('says the event is archived and greys out every tick, items and done alike', () => {
    renderLocked([TASK_WITH_ITEMS, { ...TASK, id: 'task-2' }])

    expect(
      screen.getByText('This event is archived. Tasks can no longer be checked off.')
    ).toBeInTheDocument()
    const boxes = screen.getAllByRole('checkbox')
    expect(boxes).toHaveLength(3)
    for (const box of boxes) expect(box).toBeDisabled()
    expect(screen.getByRole('checkbox', { name: 'Unload the arch' })).toBeChecked()
    expect(screen.getByText(/Checked by Bob at/)).toBeInTheDocument()
  })

  it('shows a done task without items as a greyed-out checked box, not struck through', () => {
    renderLocked([
      {
        ...TASK,
        doneCheck: {
          checked_by: 'u-bob',
          checked_at: '2099-12-01T08:00:00.000Z',
          actorName: 'Bob',
        },
      },
    ])

    expect(screen.getByText(/Marked done by Bob at/)).toBeInTheDocument()
    const box = screen.getByRole('checkbox')
    expect(box).toBeDisabled()
    expect(box).toBeChecked()
    expect(screen.getByText('The task is done').className).not.toContain('line-through')
  })

  it('writes nothing when a greyed-out tick is clicked', () => {
    renderLocked([TASK_WITH_ITEMS, { ...TASK, id: 'task-2' }])
    for (const box of screen.getAllByRole('checkbox')) fireEvent.click(box)
    expect(setMyTaskItemTicked).not.toHaveBeenCalled()
    expect(toggleMyTaskDone).not.toHaveBeenCalled()
  })

  it('shows no note when the event is not archived', () => {
    renderTasks([TASK])
    expect(screen.queryByText(/This event is archived/)).toBeNull()
  })
})
