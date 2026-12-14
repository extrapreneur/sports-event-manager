import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import en from '../../../../../../../../../public/locales/en/admin.json'
import { WORK_AREA_COLORS } from '@/lib/theme/work-area-colors'
import { TaskItemList, TaskItemProgress } from './task-item-list'
import { setTaskItemTicked } from '../actions'
import type { TaskItem } from '../_load-list'

// Resolved against the real locale file, so a missing key fails here.
vi.mock('@/lib/i18n/client', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => {
      const value = key
        .split('.')
        .reduce<unknown>(
          (node, part) =>
            node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined,
          en
        )
      if (typeof value !== 'string') throw new Error(`missing translation key: ${key}`)
      return value.replace(/\{\{(\w+)\}\}/g, (match, name) =>
        values && name in values ? String(values[name]) : match
      )
    },
  }),
}))

vi.mock('@/components/i18n-provider', () => ({ useLanguage: () => 'en' }))

vi.mock('../actions', () => ({ setTaskItemTicked: vi.fn() }))

// ChecklistItemRow imports the official actions module, which pulls in the
// server-only Supabase client.
vi.mock('@/app/(official)/[tenantSlug]/events/[eventId]/schedule/actions', () => ({
  toggleChecklistItem: vi.fn(),
}))

const COLOR = WORK_AREA_COLORS[0]

// Wall-clock UTC, as stored. Derived from today, never a literal date.
function todayAtUtc(hour: number, minute: number): string {
  const now = new Date()
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, minute)
  ).toISOString()
}

const ITEMS: TaskItem[] = [
  {
    id: 'item-a',
    label: 'Count bibs',
    ticked: true,
    tickedBy: 'user-anna',
    tickedByName: 'Anna',
    tickedAt: todayAtUtc(14, 2),
  },
  {
    id: 'item-b',
    label: 'Hand out bibs',
    ticked: false,
    tickedBy: null,
    tickedByName: null,
    tickedAt: null,
  },
]

beforeEach(() => {
  vi.clearAllMocks()
})

describe('TaskItemProgress', () => {
  it('shows ticked out of all', () => {
    render(<TaskItemProgress items={ITEMS} />)
    expect(screen.getByText('1/2')).toHaveAccessibleName('1 of 2 check-off items ticked')
  })
})

describe('TaskItemList', () => {
  it('shows who ticked an item and when', () => {
    render(<TaskItemList items={ITEMS} color={COLOR} mode="readOnly" />)
    expect(screen.getByText('Ticked by Anna at 14:02')).toBeInTheDocument()
  })

  it('has no checkboxes in read-only mode', () => {
    render(<TaskItemList items={ITEMS} color={COLOR} mode="readOnly" />)
    expect(screen.queryAllByRole('checkbox')).toEqual([])
    expect(screen.getByText('Hand out bibs')).toBeInTheDocument()
  })

  it('ticks an item through setTaskItemTicked in interactive mode', async () => {
    vi.mocked(setTaskItemTicked).mockResolvedValue({})
    render(
      <TaskItemList
        items={ITEMS}
        color={COLOR}
        mode="interactive"
        tenantId="t1"
        currentUserId="user-admin"
      />
    )

    fireEvent.click(screen.getByRole('checkbox', { name: 'Tick off: Hand out bibs' }))

    await waitFor(() =>
      expect(setTaskItemTicked).toHaveBeenCalledWith({
        tenantId: 't1',
        itemId: 'item-b',
        ticked: true,
      })
    )
  })

  it('asks before clearing an official’s tick, and writes nothing on No', () => {
    render(
      <TaskItemList
        items={ITEMS}
        color={COLOR}
        mode="interactive"
        tenantId="t1"
        currentUserId="user-admin"
      />
    )

    fireEvent.click(screen.getByRole('checkbox', { name: 'Tick off: Count bibs' }))
    expect(screen.getByText('Anna ticked this off. Untick it anyway?')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'No, keep it' }))
    expect(setTaskItemTicked).not.toHaveBeenCalled()
  })
})
