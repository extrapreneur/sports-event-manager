import type { Metadata, Viewport } from 'next'
import './globals.css'
import { heading } from '@/fonts/manrope'
import { I18nProvider } from '@/components/i18n-provider'
import { getUserLanguage } from '@/lib/i18n/user-language'
import { Providers } from '@/components/providers'

export const metadata: Metadata = {
  title: 'Sports Event Manager',
  description: 'Plan and execute your sport event',
  // N64: noindex by default, so a future public route stays out of search
  // results until it opts in. /login and /privacy do, with index: true.
  robots: { index: false, follow: false },
  // iOS reads its home screen title from here rather than the manifest's
  // short_name. The icon comes from src/app/apple-icon.png.
  appleWebApp: { capable: true, title: 'Event Manager', statusBarStyle: 'default' },
}

// Matches theme_color in manifest.ts: tints the browser and standalone chrome.
export const viewport: Viewport = {
  themeColor: '#006FEE',
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Resolved here as well as in the pages below so that `lang` on <html> and
  // the client-side i18next instance both start in the user's own language.
  // Memoised per render pass, so this shares one lookup with every page and
  // layout beneath it rather than adding a query.
  //
  // `lang` is not cosmetic: it is what screen readers switch pronunciation on,
  // and what tells a browser's translate prompt the page is not already in the
  // reader's language. Date formatting follows only the language half of it —
  // see src/lib/i18n/date-locale.ts.
  //
  // CSP WARNING (N83): this call reads the session, which makes every page
  // render dynamically, and the nonce CSP depends on that. A page that
  // becomes static gets no nonce on its scripts, and 'strict-dynamic' blocks
  // them. If this ever stops reading the session, see
  // src/lib/security/headers.ts first.
  const language = await getUserLanguage()

  return (
    <html lang={language} className={heading.variable}>
      <body className="bg-white text-foreground">
        {/* I18nProvider is the OUTER of the two: Providers reads the current
            language with useLanguage() to pick HeroUI's date locale, and a
            context is only readable below its own provider. Nested the other
            way round it silently read the context default instead, which gave
            a Swedish user English-named months in the date pickers. */}
        <I18nProvider language={language}>
          <Providers>{children}</Providers>
        </I18nProvider>
      </body>
    </html>
  )
}
