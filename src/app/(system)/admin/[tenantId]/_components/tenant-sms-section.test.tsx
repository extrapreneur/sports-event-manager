import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { TenantSmsSection } from './tenant-sms-section'

const LABELS = {
  language: 'sv',
  title: 'SMS detta abonnemangsår',
  usedLabel: 'Använt',
  allowanceLabel: 'SMS per år',
  periodLabel: 'Period',
  costLabel: 'Uppskattad kostnad',
  statusLabel: 'Inbjudningar och meddelanden skickas som vanligt.',
  blockedHint: 'Inbjudningar och meddelanden är stoppade för den här kunden.',
  unavailableHint: 'Förbrukningen kunde inte läsas.',
}

function usage(overrides = {}) {
  return {
    used: 80,
    allowance: 3000,
    failed: 0,
    exceeded: false,
    fraction: 0.03,
    period: { start: '2026-12-09T00:00:00.000Z', end: '2027-12-09T00:00:00.000Z' },
    estimatedCost: 56,
    usingFallbackRate: false,
    ...overrides,
  }
}

describe('TenantSmsSection', () => {
  it('shows SMS used against the allowance, the period, and the estimated cost', () => {
    render(<TenantSmsSection usage={usage()} {...LABELS} />)

    expect(screen.getByText('80')).toBeInTheDocument()
    // Grouped the Swedish way, with a (narrow) no-break space.
    expect(screen.getByText(/^3\s000$/)).toBeInTheDocument()
    // The last day of the period, not the exclusive end.
    expect(screen.getByText(/9 december 2026 – 8 december 2027/)).toBeInTheDocument()
    // Money stays here, for the operator, after N88 took it off EVT-01.
    expect(screen.getByText('56 kr')).toBeInTheDocument()
  })

  it('says sending is normal while under the cap', () => {
    render(<TenantSmsSection usage={usage()} {...LABELS} />)

    expect(screen.getByText(LABELS.statusLabel)).toBeInTheDocument()
    expect(screen.queryByText(LABELS.blockedHint)).not.toBeInTheDocument()
  })

  it('replaces that with the blocked explanation once the cap is reached', () => {
    render(
      <TenantSmsSection usage={usage({ exceeded: true, used: 3000, fraction: 1 })} {...LABELS} />
    )

    expect(screen.getByText(LABELS.blockedHint)).toBeInTheDocument()
    expect(screen.queryByText(LABELS.statusLabel)).not.toBeInTheDocument()
  })

  it('says usage is unreadable rather than rendering zeroes', () => {
    // Zeroes would be indistinguishable from a tenant that has sent nothing.
    render(<TenantSmsSection usage={null} {...LABELS} />)

    expect(screen.getByText(LABELS.unavailableHint)).toBeInTheDocument()
    expect(screen.queryByText('0 kr')).not.toBeInTheDocument()
    expect(screen.queryByText(LABELS.usedLabel)).not.toBeInTheDocument()
  })

  it('shows the estimate hint only when passed one', () => {
    const hint = 'Kronor härleds från segment enligt listpris.'

    const { rerender } = render(<TenantSmsSection usage={usage()} {...LABELS} />)
    expect(screen.queryByText(hint)).not.toBeInTheDocument()

    rerender(<TenantSmsSection usage={usage()} {...LABELS} estimateHint={hint} />)
    expect(screen.getByText(hint)).toBeInTheDocument()
  })
})
