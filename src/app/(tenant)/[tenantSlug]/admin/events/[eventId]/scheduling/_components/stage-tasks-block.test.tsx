import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import en from '../../../../../../../../../public/locales/en/admin.json'
import { StageTasksBlock } from './stage-tasks-block'
import type { TaskItem, TaskListItem } from '../../tasks/_load-list'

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
vi.mock('../../tasks/actions', () => ({
  saveTask: vi.fn(),
  deleteTask: vi.fn(),
  setTaskDone: vi.fn(),
  setTaskItemTicked: vi.fn(),
}))
vi.mock('@/app/(official)/[tenantSlug]/events/[eventId]/schedule/actions', () => ({
  toggleChecklistItem: vi.fn(),
}))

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

const TASKS = [
  task(
    'task1',
    'Bibs',
    Array.from({ length: 10 }, (_, i) => item(i + 1, i < 4))
  ),
  task('task2', 'Arch', []),
]

function renderBlock(readOnly: boolean) {
  render(
    <StageTasksBlock
      tenantId="t1"
      eventId="e1"
      stageId="s1"
      stageName="Day 1"
      tasks={TASKS}
      readOnly={readOnly}
    />
  )
}

describe('StageTasksBlock check-off items', () => {
  it.each([false, true])('shows 4/10 and read-only items with names (readOnly=%s)', (readOnly) => {
    renderBlock(readOnly)

    fireEvent.click(screen.getByRole('button', { name: /Show check-off items for Bibs/ }))

    const list = screen.getByRole('list', { name: 'Check-off items' })
    expect(within(list).queryAllByRole('checkbox')).toEqual([])
    expect(within(list).getAllByText('Ticked by Anna at', { exact: false })).toHaveLength(4)
    expect(screen.getByText('4/10')).toBeInTheDocument()
  })

  it('keeps the done tick for a task without items in edit mode', () => {
    renderBlock(false)
    expect(screen.getByRole('checkbox', { name: 'Mark Arch as done' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'Mark Bibs as done' })).toBeNull()
  })
})
