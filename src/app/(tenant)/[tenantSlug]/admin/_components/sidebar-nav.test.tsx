import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import type { ReactNode } from 'react'
import { SidebarNav } from './sidebar-nav'

// N67: the support items fold into one row. The layout test mocks this
// component away, so these render it for real against a given pathname.
// Only the desktop rail is in the DOM: the drawer renders nothing until opened.

const { mockPathname, mockParams } = vi.hoisted(() => ({
  mockPathname: vi.fn(),
  mockParams: vi.fn(
    () => ({ tenantSlug: 'seed-klubben', eventId: 'e1' }) as Record<string, string>
  ),
}))

vi.mock('next/navigation', () => ({
  usePathname: mockPathname,
  useParams: mockParams,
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

// The real one pulls in the push client; only its place in the group matters.
vi.mock('@/components/logout-button', () => ({
  LogoutButton: ({ children }: { children: ReactNode }) => <button>{children}</button>,
}))

function renderNav(
  pathname: string,
  { showAccount = true, showSystemAdmin = true, feedbackInApp = true } = {}
) {
  mockPathname.mockReturnValue(pathname)
  return render(
    <SidebarNav
      tenantSlug="seed-klubben"
      adminLabel="Admin"
      showAccount={showAccount}
      showParticipants
      feedbackInApp={feedbackInApp}
      showSystemAdmin={showSystemAdmin}
      otherTenants={[]}
    />
  )
}

const toggle = () => screen.getByRole('button', { name: /navigation\.supportMenu/ })

// Labels of the visible rows in the group, in order. Hidden rows are left out
// by getAllByRole, which is what a user (and a screen reader) gets.
function groupRows() {
  const group = document.getElementById(toggle().getAttribute('aria-controls')!)!
  if (group.hidden) return []
  return Array.from(group.querySelectorAll('a, button')).map((el) => el.textContent)
}

const SUPPORT_KEY = 'admin-support-menu-collapsed'

describe('SidebarNav support group (N67)', () => {
  // A returning admin who has folded the group away; first-time behaviour has
  // its own block below.
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem(SUPPORT_KEY, 'true')
  })

  it('starts collapsed on an ordinary page once folded away', () => {
    renderNav('/seed-klubben/admin/events/e1/dashboard')
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('link', { name: 'navigation.account' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'navigation.logOut' })).toBeNull()
  })

  // Full width, the toggle is a section header: label and chevron, no icon.
  // With Account's person icon it read as a menu row and was mistaken for it.
  it('renders the toggle as a header without a row icon', () => {
    renderNav('/seed-klubben/admin/events/e1/dashboard')
    const icons = toggle().querySelectorAll('svg')
    expect(icons).toHaveLength(1)
    expect(icons[0]).toHaveAttribute('aria-hidden')
  })

  it('expands with Account on top, and collapses again', () => {
    renderNav('/seed-klubben/admin/events/e1/dashboard')
    fireEvent.click(toggle())
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    expect(groupRows()).toEqual([
      'navigation.account',
      'navigation.helpGuide',
      'navigation.feedback',
      'navigation.officialView',
      'navigation.systemAdminView',
      'navigation.logOut',
    ])
    fireEvent.click(toggle())
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(groupRows()).toEqual([])
  })

  it('leaves out System admin and Account when the caller has neither', () => {
    renderNav('/seed-klubben/admin/events/e1/dashboard', {
      showAccount: false,
      showSystemAdmin: false,
    })
    fireEvent.click(toggle())
    expect(groupRows()).toEqual([
      'navigation.helpGuide',
      'navigation.feedback',
      'navigation.officialView',
      'navigation.logOut',
    ])
  })

  it.each([
    ['Account', '/seed-klubben/admin/account', 'navigation.account'],
    ['Help and guide', '/seed-klubben/admin/events/e1/help', 'navigation.helpGuide'],
    ['Feedback', '/seed-klubben/admin/feedback', 'navigation.feedback'],
  ])('opens expanded on %s with the item highlighted', (_, pathname, label) => {
    renderNav(pathname)
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('link', { name: label })).toHaveAttribute('aria-current', 'page')
  })

  // N71: Feedback is tenant-level, so the link carries the event and the page
  // the admin was on; a bug report then says where it happened.
  it('links to Feedback with the current page and event in the query', () => {
    renderNav('/seed-klubben/admin/events/e1/scheduling')
    fireEvent.click(toggle())
    const href = screen.getByRole('link', { name: 'navigation.feedback' }).getAttribute('href')!
    const url = new URL(href, 'http://localhost')
    expect(url.pathname).toBe('/seed-klubben/admin/feedback')
    expect(url.searchParams.get('from')).toBe('/seed-klubben/admin/events/e1/scheduling')
    expect(url.searchParams.get('event')).toBe('e1')
  })

  // N87: on Standard, Feedback's place holds a support mailto instead.
  it('offers Contact support instead of Feedback on Standard', () => {
    renderNav('/seed-klubben/admin/events/e1/dashboard', { feedbackInApp: false })
    fireEvent.click(toggle())
    expect(groupRows()).toEqual([
      'navigation.account',
      'navigation.helpGuide',
      'feedback.support.title',
      'navigation.officialView',
      'navigation.systemAdminView',
      'navigation.logOut',
    ])
    expect(screen.getByRole('link', { name: 'feedback.support.title' }).getAttribute('href')).toBe(
      'mailto:support@viadalevent.se?subject=feedback.support.mailSubject'
    )
  })

  it('opens when client navigation lands on a support page', () => {
    const { rerender } = renderNav('/seed-klubben/admin/events/e1/dashboard')
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    mockPathname.mockReturnValue('/seed-klubben/admin/account')
    rerender(
      <SidebarNav
        tenantSlug="seed-klubben"
        adminLabel="Admin"
        showAccount
        showParticipants
        feedbackInApp
        showSystemAdmin
        otherTenants={[]}
      />
    )
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
  })
})

describe('SidebarNav support group, first time', () => {
  beforeEach(() => localStorage.clear())

  it('starts expanded when the admin has never folded it away', () => {
    renderNav('/seed-klubben/admin/events/e1/dashboard')
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('link', { name: 'navigation.account' })).toBeInTheDocument()
  })

  it('remembers the choice across page loads', () => {
    const first = renderNav('/seed-klubben/admin/events/e1/dashboard')
    fireEvent.click(toggle())
    expect(localStorage.getItem(SUPPORT_KEY)).toBe('true')
    first.unmount()

    const second = renderNav('/seed-klubben/admin/events/e1/dashboard')
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(toggle())
    expect(localStorage.getItem(SUPPORT_KEY)).toBe('false')
    second.unmount()

    renderNav('/seed-klubben/admin/events/e1/dashboard')
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
  })
})
