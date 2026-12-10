import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { TenantSmsCell } from './tenant-list'

const LABELS = { language: 'sv', ofLabel: 'av', blockedLabel: 'Stoppat' }

function usage(overrides = {}) {
  return {
    tenantId: 't1',
    tenantName: 'Viadal 2026',
    tier: 'professional',
    used: 56,
    allowance: 3000,
    failed: 0,
    exceeded: false,
    fraction: 0.02,
    period: { start: '2026-12-09T00:00:00.000Z', end: '2027-12-09T00:00:00.000Z' },
    estimatedCost: 39,
    usingFallbackRate: false,
    ...overrides,
  }
}

describe('TenantSmsCell', () => {
  it('shows SMS used against the allowance, never money', () => {
    render(<TenantSmsCell usage={usage()} {...LABELS} />)

    expect(screen.getByText('56')).toBeInTheDocument()
    expect(screen.getByText(/av\s*3\s000/)).toBeInTheDocument()
    expect(screen.queryByText(/kr/)).not.toBeInTheDocument()
  })

  it('says Blocked when sending has stopped, not just a red number', () => {
    // The one state with a consequence. Colour alone says "high"; the word
    // says what actually happened.
    render(<TenantSmsCell usage={usage({ exceeded: true, used: 3000, fraction: 1 })} {...LABELS} />)

    expect(screen.getByText('Stoppat')).toBeInTheDocument()
  })

  it('does not say Blocked while the tenant is merely close', () => {
    render(<TenantSmsCell usage={usage({ used: 2500, fraction: 0.83 })} {...LABELS} />)

    expect(screen.queryByText('Stoppat')).not.toBeInTheDocument()
  })

  it('renders an em dash, not 0, for a tenant with no usage row', () => {
    // readAllTenantSmsUsage returns every tenant, so this means the two lists
    // disagree. "0" would assert something the cell does not know.
    render(<TenantSmsCell usage={undefined} {...LABELS} />)

    expect(screen.getByText('—')).toBeInTheDocument()
    expect(screen.queryByText('0')).not.toBeInTheDocument()
  })

  it('distinguishes approaching from ordinary use by weight', () => {
    const { rerender } = render(<TenantSmsCell usage={usage()} {...LABELS} />)
    expect(screen.getByText('56').className).not.toContain('font-semibold')

    rerender(<TenantSmsCell usage={usage({ used: 2500, fraction: 0.83 })} {...LABELS} />)
    expect(screen.getByText(/^2\s500$/).className).toContain('font-semibold')
  })
})
