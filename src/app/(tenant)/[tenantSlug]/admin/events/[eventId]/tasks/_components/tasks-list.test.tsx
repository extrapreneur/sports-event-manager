import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import en from '../../../../../../../../../public/locales/en/admin.json'
import TasksList from './tasks-list'
import type { TaskItem, TaskListItem } from '../_load-list'

// Resolved against the real locale file, so a missing key fails here.
vi.mock('@/lib/i18n/client', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => {
      const lookup = (path: string) =>
        path
          .split('.')
          .reduce<unknown>(
            (node, part) =>
              node && typeof node === 'object'
                ? (node as Record<string, unknown>)[part]
                : undefined,
            en
          )
      // i18next plurals: taskCount → taskCount_zero / _one / _other.
      const count = typeof values?.count === 'number' ? values.count : null
      const plural = count === null ? null : count === 0 ? 'zero' : count === 1 ? 'one' : 'other'
      const value =
        lookup(key) ?? (plural ? (lookup(`${key}_${plural}`) ?? lookup(`${key}_other`)) : undefined)
      if (typeof value !== 'string') throw new Error(`missing translation key: ${key}`)
      return value.replace(/\{\{(\w+)\}\}/g, (match, name) =>
        values && name in values ? String(values[name]) : match
      )
    },
  }),
}))

vi.mock('@/components/i18n-provider', () => ({ useLanguage: () => 'en' }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useParams: () => ({ tenantSlug: 'club', eventId: 'e1' }),
}))
vi.mock('../actions', () => ({
  saveTask: vi.fn(),
  deleteTask: vi.fn(),
  setTaskDone: vi.fn(),
  setTaskItemTicked: vi.fn(),
}))
vi.mock('@/app/(official)/[tenantSlug]/events/[eventId]/schedule/actions', () => ({
  toggleChecklistItem: vi.fn(),
}))

/** A deadline a week out, derived from today. */
const DEADLINE = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString()

function item(n: number, ticked: boolean): TaskItem {
  return {
    id: `item-${n}`,
    label: `Item ${n}`,
    ticked,
    tickedBy: ticked ? 'user-anna' : null,
    tickedByName: ticked ? 'Anna' : null,
    tickedAt: ticked ? DEADLINE : null,
  }
}

function task(id: string, name: string, items: TaskItem[]): TaskListItem {
  return {
    id,
    name,
    description: null,
    color: null,
    stage_id: 's1',
    starts_at: null,
    deadline: DEADLINE,
    done: false,
    assigneeIds: [],
    assigneeNames: [],
    items,
  }
}

const TEN_ITEMS = Array.from({ length: 10 }, (_, i) => item(i + 1, i < 4))

function renderList(tasks: TaskListItem[], locked = false) {
  render(
    <TasksList
      tenantId="t1"
      eventId="e1"
      stages={[{ id: 's1', name: 'Day 1', stage_type: 'race', start_time: null, end_time: null }]}
      tasks={tasks}
      officials={[]}
      currentUserId="user-admin"
      locked={locked}
    />
  )
}

describe('TasksList check-off items', () => {
  it('shows progress instead of the done tick for a task with items', () => {
    renderList([task('task1', 'Bibs', TEN_ITEMS)])

    const row = screen.getByText('Bibs').closest('tr')!
    expect(within(row).getByText('4/10')).toBeInTheDocument()
    expect(within(row).queryByRole('checkbox')).toBeNull()
  })

  it('keeps the done tick for a task without items, and no progress', () => {
    renderList([task('task2', 'Arch', [])])

    const row = screen.getByText('Arch').closest('tr')!
    expect(within(row).getByRole('checkbox', { name: 'Mark Arch as done' })).toBeInTheDocument()
    expect(within(row).queryByRole('button', { expanded: false })).toBeNull()
  })

  it('folds the items open under the task without opening the dialog', () => {
    renderList([task('task1', 'Bibs', TEN_ITEMS)])

    const toggle = screen.getByRole('button', { name: /Show check-off items for Bibs/ })
    fireEvent.click(toggle)

    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('checkbox', { name: 'Tick off: Item 5' })).toBeInTheDocument()
    expect(screen.getAllByText('Ticked by Anna at', { exact: false })).toHaveLength(4)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('TasksList on an archived event', () => {
  it('greys out the done tick, the item ticks and Add task', () => {
    renderList([task('task1', 'Bibs', TEN_ITEMS), task('task2', 'Arch', [])], true)

    expect(screen.getByRole('checkbox', { name: 'Mark Arch as done' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '+ Add task' })).toBeDisabled()

    // Items can still be looked at, but not ticked.
    fireEvent.click(screen.getByRole('button', { name: /Show check-off items for Bibs/ }))
    const list = screen.getByRole('list', { name: 'Check-off items' })
    expect(within(list).queryAllByRole('checkbox')).toEqual([])
    expect(within(list).getByText('Item 5')).toBeInTheDocument()
  })
})
