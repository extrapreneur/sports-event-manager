import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { TenantSmsPeriodForm } from './tenant-sms-period-form'
import { toastError, toastSuccess } from '@/lib/toast'

// Returns the key, so assertions check which string was chosen without
// depending on the translation files.
vi.mock('@/lib/i18n/client', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('@/lib/toast', () => ({ toastError: vi.fn(), toastSuccess: vi.fn() }))

const { setTenantSmsPeriodStart } = vi.hoisted(() => ({ setTenantSmsPeriodStart: vi.fn() }))

vi.mock('../../actions', () => ({ setTenantSmsPeriodStart }))

const TENANT_ID = 't1'

// Derived from today, never a literal: the form refuses future dates, so a
// fixed date would change meaning as the calendar moves. Mid-month and a few
// weeks back, so stepping the day down stays in the same month.
function aPastDate(): string {
  const d = new Date()
  d.setUTCDate(15)
  d.setUTCMonth(d.getUTCMonth() - 1)
  return d.toISOString().slice(0, 10)
}

function saveButton() {
  return screen.getByRole('button', { name: 'systemAdmin.smsPeriodSave' })
}

/** Steps the day segment of the picker down by one. */
function previousDay() {
  const day = screen
    .getAllByRole('spinbutton')
    .find((el) => /day|dag/i.test(el.getAttribute('aria-label') ?? ''))!
  fireEvent.keyDown(day, { key: 'ArrowDown' })
}

function dayBefore(date: string): string {
  return new Date(Date.parse(date) - 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('TenantSmsPeriodForm', () => {
  it('explains what the date does', () => {
    render(<TenantSmsPeriodForm tenantId={TENANT_ID} smsPeriodStart={aPastDate()} />)

    expect(screen.getByText('systemAdmin.smsPeriodStartHint')).toBeInTheDocument()
  })

  it('disables saving until the date changes', () => {
    render(<TenantSmsPeriodForm tenantId={TENANT_ID} smsPeriodStart={aPastDate()} />)

    expect(saveButton()).toBeDisabled()
  })

  it('saves a changed date and reports it', async () => {
    const start = aPastDate()
    setTenantSmsPeriodStart.mockResolvedValue({})
    render(<TenantSmsPeriodForm tenantId={TENANT_ID} smsPeriodStart={start} />)

    previousDay()
    fireEvent.click(saveButton())

    await waitFor(() =>
      expect(setTenantSmsPeriodStart).toHaveBeenCalledWith(TENANT_ID, dayBefore(start))
    )
    expect(toastSuccess).toHaveBeenCalledWith('systemAdmin.smsPeriodSaved')
    // Saved: nothing left to save until it changes again.
    await waitFor(() => expect(saveButton()).toBeDisabled())
  })

  it('shows the server error and keeps the form editable', async () => {
    setTenantSmsPeriodStart.mockResolvedValue({ error: 'nope' })
    render(<TenantSmsPeriodForm tenantId={TENANT_ID} smsPeriodStart={aPastDate()} />)

    previousDay()
    fireEvent.click(saveButton())

    await waitFor(() => expect(toastError).toHaveBeenCalledWith('nope'))
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(saveButton()).toBeEnabled()
  })
})
