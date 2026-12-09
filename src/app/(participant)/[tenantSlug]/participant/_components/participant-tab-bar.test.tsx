import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { ParticipantTabBar } from './participant-tab-bar'

// B29/N85: the Event info tab has to lead to the selected event's info and be
// lit there. The layout test mocks the bar away, so this renders
// it for real against a given pathname.

const { mockPathname } = vi.hoisted(() => ({ mockPathname: vi.fn() }))

vi.mock('next/navigation', () => ({
  usePathname: mockPathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: { children?: ReactNode; href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}))

vi.mock('@/lib/i18n/client', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

function renderBar(pathname: string, selectedEventId: string | null) {
  mockPathname.mockReturnValue(pathname)
  return render(<ParticipantTabBar tenantSlug="viadal" selectedEventId={selectedEventId} />)
}

function infoTab() {
  return screen.getByRole('link', { name: /participant\.nav\.eventInfo/ })
}

function activeHrefs() {
  return screen
    .getAllByRole('link')
    .filter((el) => el.getAttribute('aria-current') === 'page')
    .map((el) => el.getAttribute('href'))
}

describe('ParticipantTabBar — Event info tab (B29, N85)', () => {
  it('opens the selected event directly', () => {
    renderBar('/viadal/participant', 'e2')
    expect(infoTab().getAttribute('href')).toBe('/viadal/participant/events/e2/info')
  })

  it('falls back to the event list only when there is no event', () => {
    renderBar('/viadal/participant', null)
    expect(infoTab().getAttribute('href')).toBe('/viadal/participant/events')
  })

  it('is lit on the info page of the selected event', () => {
    renderBar('/viadal/participant/events/e1/info', 'e1')
    expect(activeHrefs()).toEqual(['/viadal/participant/events/e1/info'])
  })

  it('is lit on the info page of another of the participant’s events (an old link)', () => {
    renderBar('/viadal/participant/events/e2/info', 'e1')
    expect(activeHrefs()).toEqual(['/viadal/participant/events/e1/info'])
  })

  it('leaves Start as the only lit tab on Start', () => {
    renderBar('/viadal/participant', 'e1')
    expect(activeHrefs()).toEqual(['/viadal/participant'])
  })
})
