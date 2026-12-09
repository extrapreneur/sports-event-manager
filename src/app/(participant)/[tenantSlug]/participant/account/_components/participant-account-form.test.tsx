import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import type { ReactNode } from 'react'
import { ParticipantAccountForm } from './participant-account-form'

// Same stand-ins as the official AccountForm test: i18n returns the key, and
// the HeroUI pieces become plain elements jsdom can drive.
const { fakeT } = vi.hoisted(() => ({ fakeT: (key: string) => key }))
vi.mock('@/lib/i18n/client', () => ({ useTranslation: () => ({ t: fakeT }) }))
vi.mock('@/lib/toast', () => ({ toastError: vi.fn() }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))
// N74: the leave section has its own test; here it only must not pull in the
// server action or HeroUI's Modal.
vi.mock('./leave-event-section', () => ({ LeaveEventSection: () => null }))
vi.mock('@/components/ui/app-card', () => ({
  AppCard: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}))
vi.mock('@/components/ui/form-fields', () => ({
  Input: ({
    label,
    value,
    isReadOnly,
  }: {
    label?: string
    value?: string
    isReadOnly?: boolean
  }) => (
    <label>
      {label}
      <input value={value ?? ''} readOnly={isReadOnly} onChange={() => {}} />
    </label>
  ),
}))
vi.mock('@heroui/react', () => ({
  Switch: ({
    'aria-label': ariaLabel,
    isSelected,
    onValueChange,
  }: {
    'aria-label'?: string
    isSelected?: boolean
    onValueChange?: (v: boolean) => void
  }) => <button aria-label={ariaLabel} onClick={() => onValueChange?.(!isSelected)} />,
}))

const baseProps = {
  tenantId: 't1',
  tenantSlug: 'viadal',
  name: 'Lisa Nord',
  phone: '+46700000000',
  smsOptOut: false,
  iceContact: null,
  myRace: [
    {
      eventId: 'e1',
      eventName: 'Viadal 2026',
      stageNames: ['6dagars'],
      bib: '101',
      category: 'W40',
      raceResultsUrl: 'https://example.test/101',
    },
  ],
  language: 'en' as const,
  officialHref: null,
  feedbackInApp: true,
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ParticipantAccountForm', () => {
  it('shows the Race Results name and the phone read-only', () => {
    render(<ParticipantAccountForm {...baseProps} />)

    const name = screen.getByLabelText('participant.account.nameLabel') as HTMLInputElement
    const phone = screen.getByLabelText('account.phoneLabel') as HTMLInputElement
    expect(name.value).toBe('Lisa Nord')
    expect(name.readOnly).toBe(true)
    expect(phone.readOnly).toBe(true)
  })

  it('shows the race facts and the own results link', () => {
    render(<ParticipantAccountForm {...baseProps} />)

    expect(
      screen.getByText('6dagars · participant.home.bib 101 · participant.home.category W40')
    ).toBeTruthy()
    expect(screen.getByText('participant.home.myResults').closest('a')?.getAttribute('href')).toBe(
      'https://example.test/101'
    )
  })

  it('says the race details are not in yet instead of drawing a blank card', () => {
    const bare = {
      eventId: 'e1',
      eventName: 'Viadal 2026',
      stageNames: [],
      bib: null,
      category: null,
      raceResultsUrl: null,
    }
    const { rerender } = render(<ParticipantAccountForm {...baseProps} myRace={[bare]} />)
    expect(screen.getByText('participant.account.myRaceEmpty')).toBeTruthy()

    rerender(<ParticipantAccountForm {...baseProps} myRace={[]} />)
    expect(screen.getByText('participant.account.myRaceEmpty')).toBeTruthy()

    rerender(<ParticipantAccountForm {...baseProps} />)
    expect(screen.queryByText('participant.account.myRaceEmpty')).toBeNull()
  })

  it('writes the SMS switch to the participant route, for this tenant', async () => {
    render(<ParticipantAccountForm {...baseProps} />)

    await act(async () => {
      fireEvent.click(screen.getByLabelText('account.smsUpdatesLabel'))
    })

    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0]
    expect(url).toBe('/api/account/participant')
    expect(JSON.parse(init.body)).toEqual({ tenantId: 't1', smsOptOut: true })
  })

  it('links to the official shifts only for someone who is also an official', () => {
    const { rerender } = render(<ParticipantAccountForm {...baseProps} />)
    expect(screen.queryByText('participant.account.myShifts')).toBeNull()

    rerender(<ParticipantAccountForm {...baseProps} officialHref="/viadal/events" />)
    expect(
      screen.getByText('participant.account.myShifts').closest('a')?.getAttribute('href')
    ).toBe('/viadal/events')
  })

  // N87: Premium and up sends feedback in the app; Standard gets a mailto.
  it('links to Feedback on a tier that includes it', () => {
    render(<ParticipantAccountForm {...baseProps} />)

    expect(screen.getByText('feedback.link.title').closest('a')?.getAttribute('href')).toBe(
      '/viadal/participant/feedback'
    )
    expect(screen.queryByText('feedback.support.title')).toBeNull()
  })

  it('offers a support mailto instead of Feedback on Standard', () => {
    render(<ParticipantAccountForm {...baseProps} feedbackInApp={false} />)

    const href = screen.getByText('feedback.support.title').closest('a')?.getAttribute('href')
    expect(href).toBe('mailto:support@viadalevent.se?subject=feedback.support.mailSubject')
    expect(screen.queryByText('feedback.link.title')).toBeNull()
  })
})
