import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import PrivacyPage from './page'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getCurrentUser } from '@/lib/auth/tenant'
import { getServerTranslation } from '@/lib/i18n/server'

vi.mock('@/lib/auth/tenant', () => ({ getCurrentUser: vi.fn() }))
vi.mock('@/lib/i18n/user-language', () => ({ getUserLanguage: vi.fn(async () => 'en') }))

// Returns the key by default, so assertions name the key rather than a
// translation. The policy-text tests swap in a real lookup further down.
vi.mock('@/lib/i18n/server', () => ({
  getServerTranslation: vi.fn(async () => (key: string) => key),
}))

const mockGetCurrentUser = vi.mocked(getCurrentUser)
const mockGetServerTranslation = vi.mocked(getServerTranslation)

async function renderPage() {
  render(await PrivacyPage())
}

describe('PrivacyPage back link', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // The page is reached from sign-in and the invite forms (signed out) and
  // from the account screens and the system sidebar (signed in). One href
  // serves both because '/' routes by session; only the wording differs.
  it('offers to sign in when there is no session', async () => {
    mockGetCurrentUser.mockResolvedValue(null)

    await renderPage()

    const link = screen.getByText('privacyPage.backToSignIn').closest('a')
    expect(link?.getAttribute('href')).toBe('/')
  })

  it('does not say "sign in" to someone already signed in', async () => {
    // The regression this guards: a reader who clicked through from their own
    // account screen was told to go and sign in, which they already had.
    mockGetCurrentUser.mockResolvedValue({ id: 'u1' } as never)

    await renderPage()

    expect(screen.queryByText('privacyPage.backToSignIn')).toBeNull()
    const link = screen.getByText('privacyPage.back').closest('a')
    expect(link?.getAttribute('href')).toBe('/')
  })
})

function loadLocale(language: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(join(process.cwd(), 'public/locales', language, 'common.json'), 'utf8')
  )
}

// A plain dotted-path lookup over the real locale file. A key the page asks
// for that the file lacks comes back as the key itself, exactly as i18next
// would render it — which is what the first test below looks for.
function translatorFor(language: string) {
  const messages = loadLocale(language)
  return (key: string) => {
    const value = key
      .split('.')
      .reduce<unknown>(
        (node, part) => (node as Record<string, unknown> | undefined)?.[part],
        messages
      )
    return typeof value === 'string' ? value : key
  }
}

describe('PrivacyPage policy text', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetCurrentUser.mockResolvedValue(null)
  })

  for (const language of ['en', 'sv']) {
    it(`resolves every key it renders in ${language}`, async () => {
      // A typo in a section or paragraph key would otherwise ship as a raw
      // "privacyPage.sections..." string in the middle of a legal text.
      mockGetServerTranslation.mockResolvedValue(translatorFor(language) as never)

      await renderPage()

      expect(document.body.textContent).not.toContain('privacyPage.')
      expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(8)
    })
  }

  it('renders <strong> from the text as emphasis, never as literal markup', async () => {
    mockGetServerTranslation.mockResolvedValue(translatorFor('en') as never)

    await renderPage()

    expect(document.body.textContent).not.toContain('<strong>')
    expect(screen.getByText('Viadal Gård AB').tagName).toBe('STRONG')
  })

  it('makes the contact addresses mailto links', async () => {
    mockGetServerTranslation.mockResolvedValue(translatorFor('en') as never)

    await renderPage()

    for (const address of ['privacy@viadalevent.se', 'support@viadalevent.se']) {
      const links = screen.getAllByText(address).map((el) => el.closest('a'))
      expect(links.length).toBeGreaterThan(0)
      for (const link of links) expect(link?.getAttribute('href')).toBe(`mailto:${address}`)
    }
  })
})
