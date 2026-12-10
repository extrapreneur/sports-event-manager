import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import en from '../../../../../../../../../public/locales/en/admin.json'
import { ConflictBanners, viewForDay } from './conflict-banners'
import type { SchedulingView } from './scheduling-types'

// Resolve against the real locale file, as scheduling-legend.test.tsx does, so
// a renamed key fails here. Plural keys are looked up as `<key>_one`/`_other`.
vi.mock('@/components/i18n-provider', () => ({ useLanguage: () => 'en' }))

vi.mock('@/lib/i18n/client', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number; day?: string }) => {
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
      const value =
        opts?.count === undefined
          ? lookup(key)
          : lookup(`${key}_${opts.count === 1 ? 'one' : 'other'}`)
      if (typeof value !== 'string') throw new Error(`missing translation key: ${key}`)
      return value
        .replace('{{count}}', String(opts?.count ?? ''))
        .replace('{{day}}', opts?.day ?? '')
    },
  }),
}))

const S = en.scheduling

function renderBanners({
  view,
  gridOpen = true,
  onShowView = vi.fn(),
  conflict,
}: {
  view: SchedulingView
  gridOpen?: boolean
  onShowView?: (view: SchedulingView) => void
  conflict: 'overCapacity' | 'doubleBooked' | 'unavailable'
}) {
  render(
    <ConflictBanners
      view={view}
      gridOpen={gridOpen}
      onShowView={onShowView}
      overCapacityCount={conflict === 'overCapacity' ? 1 : 0}
      overCapacityDetails={
        conflict === 'overCapacity'
          ? [
              {
                workAreaName: 'Finish line',
                time: '08:00',
                count: 5,
                ceiling: 4,
                officialNames: [],
              },
            ]
          : []
      }
      doubleBookedCount={conflict === 'doubleBooked' ? 1 : 0}
      doubleBookedDetails={
        conflict === 'doubleBooked'
          ? [{ officialName: 'Anna', time: '08:00', workAreaNames: ['A', 'B'] }]
          : []
      }
      unavailableDetails={
        conflict === 'unavailable' ? [{ officialName: 'Anna', time: '13:00' }] : []
      }
    />
  )
  return { onShowView }
}

/**
 * What this guards: each conflict is marked in only one of the two grid views.
 * A banner that does not say which one sends the admin looking at a grid with
 * nothing on it to fix. Pairing a conflict with the wrong view would be just
 * as silent, so each mapping is pinned here.
 */
describe('ConflictBanners — which view resolves the conflict', () => {
  it('sends time off to By person', () => {
    const { onShowView } = renderBanners({ view: 'by-work-area', conflict: 'unavailable' })
    fireEvent.click(screen.getByRole('button', { name: S.conflictOpenByPerson }))
    expect(onShowView).toHaveBeenCalledWith('by-person')
  })

  it('sends a double-booking to By person', () => {
    const { onShowView } = renderBanners({ view: 'by-work-area', conflict: 'doubleBooked' })
    fireEvent.click(screen.getByRole('button', { name: S.conflictOpenByPerson }))
    expect(onShowView).toHaveBeenCalledWith('by-person')
  })

  it('sends over capacity to By work area', () => {
    const { onShowView } = renderBanners({ view: 'by-person', conflict: 'overCapacity' })
    fireEvent.click(screen.getByRole('button', { name: S.conflictOpenByWorkArea }))
    expect(onShowView).toHaveBeenCalledWith('by-work-area')
  })

  it('says the conflict is marked below when the admin is already on its view', () => {
    renderBanners({ view: 'by-person', conflict: 'unavailable' })
    expect(screen.getByText(S.conflictMarkedBelow)).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('still offers the button on the right view when the grid is folded away', () => {
    renderBanners({ view: 'by-person', gridOpen: false, conflict: 'unavailable' })
    expect(screen.getByRole('button', { name: S.conflictOpenByPerson })).toBeInTheDocument()
    expect(screen.queryByText(S.conflictMarkedBelow)).not.toBeInTheDocument()
  })
})

/**
 * N90: conflicts on the stage's other days. Each day's line goes to that day,
 * and to the view that marks its conflicts when they agree on one.
 */
describe('ConflictBanners — other days of the stage', () => {
  const noConflicts = {
    view: 'by-person' as const,
    gridOpen: true,
    onShowView: vi.fn(),
    overCapacityCount: 0,
    overCapacityDetails: [],
    doubleBookedCount: 0,
    doubleBookedDetails: [],
    unavailableDetails: [],
  }

  it('lists each day with its counts and goes to it', () => {
    const onGoToDay = vi.fn()
    render(
      <ConflictBanners
        {...noConflicts}
        onGoToDay={onGoToDay}
        otherDayConflicts={[
          { day: '2026-12-05', overCapacity: 2, doubleBooked: 0, unavailable: 0 },
          { day: '2026-12-07', overCapacity: 0, doubleBooked: 0, unavailable: 1 },
        ]}
      />
    )
    expect(screen.getByText(S.conflictOtherDaysHeading)).toBeInTheDocument()
    expect(screen.getByText('2 work areas over capacity')).toBeInTheDocument()
    expect(screen.getByText('1 assignment in time off')).toBeInTheDocument()

    const links = screen.getAllByRole('button', { name: /^Go to / })
    expect(links).toHaveLength(2)
    fireEvent.click(links[0])
    expect(onGoToDay).toHaveBeenCalledWith('2026-12-05', 'by-work-area')
  })

  it('shows no other-days banner when the other days are clean', () => {
    render(<ConflictBanners {...noConflicts} otherDayConflicts={[]} />)
    expect(screen.queryByText(S.conflictOtherDaysHeading)).not.toBeInTheDocument()
  })
})

describe('viewForDay', () => {
  const day = { day: '2026-12-05', overCapacity: 0, doubleBooked: 0, unavailable: 0 }

  it('opens By work area when the day only has over-capacity', () => {
    expect(viewForDay({ ...day, overCapacity: 1 })).toBe('by-work-area')
  })

  it('opens By person when the day only has By-person conflicts', () => {
    expect(viewForDay({ ...day, doubleBooked: 1, unavailable: 2 })).toBe('by-person')
  })

  it('leaves the view alone when the conflicts are split across both views', () => {
    expect(viewForDay({ ...day, overCapacity: 1, unavailable: 1 })).toBeNull()
  })
})
