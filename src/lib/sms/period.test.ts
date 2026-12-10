import { describe, it, expect } from 'vitest'
import { currentSmsPeriod } from './period'

describe('currentSmsPeriod', () => {
  it('starts on this year’s anniversary once it has passed', () => {
    expect(currentSmsPeriod('2025-03-15', new Date('2026-07-01T12:00:00Z'))).toEqual({
      start: '2026-03-15T00:00:00.000Z',
      end: '2027-03-15T00:00:00.000Z',
    })
  })

  it('starts on last year’s anniversary before this year’s has come', () => {
    expect(currentSmsPeriod('2025-03-15', new Date('2026-02-01T12:00:00Z'))).toEqual({
      start: '2025-03-15T00:00:00.000Z',
      end: '2026-03-15T00:00:00.000Z',
    })
  })

  // A new period starts counting from zero at midnight UTC on the
  // anniversary, not a day late.
  it('begins a new period at the first instant of the anniversary', () => {
    expect(currentSmsPeriod('2025-03-15', new Date('2026-03-15T00:00:00Z')).start).toBe(
      '2026-03-15T00:00:00.000Z'
    )
    expect(currentSmsPeriod('2025-03-15', new Date('2026-03-14T23:59:59Z')).start).toBe(
      '2025-03-15T00:00:00.000Z'
    )
  })

  // What the N88 migration gives every existing tenant: the period starts
  // today, so usage before it does not count.
  it('starts today for a tenant anchored today', () => {
    expect(currentSmsPeriod('2026-12-09', new Date('2026-12-09T15:00:00Z'))).toEqual({
      start: '2026-12-09T00:00:00.000Z',
      end: '2027-12-09T00:00:00.000Z',
    })
  })

  it('falls back to 28 February for a leap-day anchor in a non-leap year', () => {
    expect(currentSmsPeriod('2024-02-29', new Date('2026-06-01T00:00:00Z'))).toEqual({
      start: '2026-02-28T00:00:00.000Z',
      end: '2027-02-28T00:00:00.000Z',
    })
    expect(currentSmsPeriod('2024-02-29', new Date('2028-06-01T00:00:00Z')).start).toBe(
      '2028-02-29T00:00:00.000Z'
    )
  })

  it('rejects a value that is not a plain date', () => {
    expect(() => currentSmsPeriod('2026-12-09T00:00:00Z')).toThrow()
  })
})
