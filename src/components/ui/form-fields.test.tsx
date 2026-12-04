import { describe, it, expect, vi } from 'vitest'
import { useState } from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { today, getLocalTimeZone, type DateValue } from '@internationalized/date'
import type { RangeValue } from '@react-types/shared'
import { DateRangePicker } from './form-fields'

// Relative to today, like the seed, so the test never ages out.
const start = today(getLocalTimeZone())
const end = start.add({ days: 2 })

function Harness() {
  const [value, setValue] = useState<RangeValue<DateValue> | null>({ start, end })
  return (
    <>
      <DateRangePicker label="Period" granularity="day" value={value} onChange={setValue} />
      <button type="button">Outside</button>
    </>
  )
}

/** The year segment of the end date — the one a hand-typed range ends on. */
function endYearSegment() {
  const years = screen.getAllByRole('spinbutton', { name: /year/i })
  return years[years.length - 1]
}

/** Moves the end date a year back, so the range reads end-before-start. */
function reverseRangeByKeyboard() {
  const year = endYearSegment()
  act(() => year.focus())
  fireEvent.keyDown(year, { key: 'ArrowDown' })
}

const rangeError = () => screen.queryByText(/start date must be before end date/i)

describe('DateRangePicker', () => {
  it('hides range errors while the user is still editing inside the picker', () => {
    render(<Harness />)

    reverseRangeByKeyboard()

    expect(rangeError()).toBeNull()
  })

  it('shows the range error once focus leaves with the range still invalid', () => {
    render(<Harness />)

    reverseRangeByKeyboard()
    act(() => screen.getByRole('button', { name: 'Outside' }).focus())

    expect(rangeError()).not.toBeNull()
  })

  it('shows no error after leaving once an invalid intermediate value is corrected', () => {
    render(<Harness />)

    reverseRangeByKeyboard()
    fireEvent.keyDown(endYearSegment(), { key: 'ArrowUp' })
    act(() => screen.getByRole('button', { name: 'Outside' }).focus())

    expect(rangeError()).toBeNull()
  })

  it("still calls the caller's own onFocusChange", () => {
    const onFocusChange = vi.fn()
    render(
      <DateRangePicker
        label="Period"
        granularity="day"
        defaultValue={{ start, end }}
        onFocusChange={onFocusChange}
      />
    )

    act(() => endYearSegment().focus())

    expect(onFocusChange).toHaveBeenCalledWith(true)
  })
})
