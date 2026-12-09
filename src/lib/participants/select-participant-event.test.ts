import { describe, it, expect } from 'vitest'
import { selectParticipantEvent, type SelectableEvent } from './select-participant-event'

const TODAY = '2026-06-15'

function event(id: string, startDate: string | null, endDate: string | null = startDate) {
  return { id, startDate, endDate } satisfies SelectableEvent
}

describe('selectParticipantEvent', () => {
  it('returns null when the participant has no events', () => {
    expect(selectParticipantEvent(null, [], TODAY)).toBeNull()
  })

  it('returns the only event, whatever is stored', () => {
    const events = [event('a', '2020-01-01')]
    expect(selectParticipantEvent(null, events, TODAY)).toBe('a')
    expect(selectParticipantEvent('other', events, TODAY)).toBe('a')
  })

  it('returns the stored event when the participant is entered in it', () => {
    const events = [event('a', '2026-07-01'), event('b', '2026-09-01')]
    expect(selectParticipantEvent('b', events, TODAY)).toBe('b')
  })

  it("ignores a stored event the participant is not entered in (another's, or deleted)", () => {
    const events = [event('a', '2026-07-01'), event('b', '2026-09-01')]
    expect(selectParticipantEvent('someone-else', events, TODAY)).toBe('a')
  })

  it('picks the next upcoming event by start date when nothing valid is stored', () => {
    const events = [
      event('past', '2026-01-01'),
      event('later', '2026-09-01'),
      event('next', '2026-07-01'),
    ]
    expect(selectParticipantEvent(null, events, TODAY)).toBe('next')
  })

  it('counts an event that is running today as upcoming', () => {
    const events = [event('next', '2026-07-01'), event('running', '2026-06-10', '2026-06-20')]
    expect(selectParticipantEvent(null, events, TODAY)).toBe('running')
  })

  it('treats an event with no end date as ending on its start date', () => {
    // Starts today, end_date null: still upcoming/running, so it beats a later one.
    // Without the start-date fallback it would not count as upcoming and lose.
    const running = [event('later', '2026-07-01'), event('one-day', TODAY, null)]
    expect(selectParticipantEvent(null, running, TODAY)).toBe('one-day')

    // Started and ended (by start date) before today: past, so the upcoming one wins.
    const past = [event('over', '2026-06-14', null), event('later', '2026-07-01')]
    expect(selectParticipantEvent(null, past, TODAY)).toBe('later')

    // A past null-end event ranks as past, i.e. after an undated one.
    const pastVsUndated = [event('over', '2026-06-14', null), event('undated', null)]
    expect(selectParticipantEvent(null, pastVsUndated, TODAY)).toBe('undated')
  })

  it('puts an undated event after dated upcoming ones but before past ones', () => {
    expect(
      selectParticipantEvent(null, [event('undated', null), event('next', '2026-07-01')], TODAY)
    ).toBe('next')
    expect(
      selectParticipantEvent(null, [event('past', '2026-01-01'), event('undated', null)], TODAY)
    ).toBe('undated')
  })

  it('picks the most recent event when every event is past', () => {
    const events = [event('oldest', '2025-05-01'), event('latest', '2026-05-01')]
    expect(selectParticipantEvent(null, events, TODAY)).toBe('latest')
  })

  it('keeps entry order when two events start on the same day', () => {
    const upcoming = [event('first', '2026-07-01'), event('second', '2026-07-01')]
    expect(selectParticipantEvent(null, upcoming, TODAY)).toBe('first')
    const past = [event('first', '2026-01-01'), event('second', '2026-01-01')]
    expect(selectParticipantEvent(null, past, TODAY)).toBe('first')
  })
})
