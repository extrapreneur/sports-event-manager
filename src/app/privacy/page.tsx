import type { Metadata } from 'next'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { getServerTranslation } from '@/lib/i18n/server'
import { getUserLanguage } from '@/lib/i18n/user-language'
import { getCurrentUser } from '@/lib/auth/tenant'

export const metadata: Metadata = {
  title: 'Privacy policy — Sports Event Manager',
  // N64: the root layout is noindex; this page is public and opts in.
  robots: { index: true, follow: true },
}

// A paragraph is either plain body text, or a short bold lead ("Profile
// photo.") followed by its explanation — the legal text uses both shapes.
type Paragraph = { lead?: string; body: string }

// The policy's structure lives here, its words in the locale files under
// privacyPage.sections.<section>.<key>. Adding a paragraph means one key in
// each locale plus one entry below; locale-parity.test.ts catches a key that
// was added to only one language.
const SECTIONS: { key: string; paragraphs: Paragraph[] }[] = [
  { key: 'controller', paragraphs: [{ body: 'p1' }, { body: 'p2' }, { body: 'p3' }] },
  { key: 'storage', paragraphs: [{ body: 'p1' }, { body: 'p2' }] },
  {
    key: 'visibility',
    paragraphs: [
      { lead: 'photoLead', body: 'photoBody' },
      { lead: 'shiftsLead', body: 'shiftsBody' },
      { lead: 'iceLead', body: 'iceBody' },
    ],
  },
  {
    key: 'participants',
    paragraphs: [
      { lead: 'startListLead', body: 'startListBody' },
      { lead: 'claimListLead', body: 'claimListBody' },
      { lead: 'claimingLead', body: 'claimingBody' },
      { lead: 'leavingLead', body: 'leavingBody' },
    ],
  },
  { key: 'tournaments', paragraphs: [{ body: 'p1' }] },
  { key: 'feedback', paragraphs: [{ body: 'p1' }] },
  { key: 'tasks', paragraphs: [{ body: 'p1' }] },
  { key: 'subprocessors', paragraphs: [{ body: 'p1' }] },
]

const LINK_CLASS =
  'rounded-sm font-medium text-ink-soft underline decoration-edge decoration-1 underline-offset-4 transition-colors hover:text-ink hover:decoration-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink'

// Turns e-mail addresses into mailto links: the policy tells the reader to
// write to privacy@/support@, so the address should be one tap away.
function linkifyEmails(text: string, keyPrefix: string): ReactNode[] {
  return text.split(/([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/g).map((part, i) =>
    i % 2 === 1 ? (
      <a key={`${keyPrefix}-${i}`} href={`mailto:${part}`} className={LINK_CLASS}>
        {part}
      </a>
    ) : (
      part
    )
  )
}

// The only markup the locale strings may carry is <strong>, for the two
// mid-sentence emphases (who is controller, who is processor). Parsed here
// rather than with dangerouslySetInnerHTML so a translation can never inject
// anything else into the page.
function renderInline(text: string): ReactNode[] {
  return text.split(/<strong>(.*?)<\/strong>/g).flatMap((part, i) =>
    i % 2 === 1 ? (
      <strong key={`s-${i}`} className="font-semibold text-ink">
        {part}
      </strong>
    ) : (
      linkifyEmails(part, `t-${i}`)
    )
  )
}

// Reached signed out as often as signed in: it is linked from sign-in and from
// the invite forms, both of which run before an account exists. So it resolves
// the language itself rather than inheriting one from a tenant layout, and
// renders no tenant theme — nothing here belongs to a single organization.
export default async function PrivacyPage() {
  const language = await getUserLanguage()
  const t = await getServerTranslation(language)

  // Both links below point at '/', which routes by session: it sends a signed-
  // out reader to /login and a signed-in one to their own start page. Only the
  // wording has to know the difference — "Back to sign in" is plainly wrong for
  // someone who arrived here from their own account screen. Free to ask:
  // getUserLanguage above already resolved the same memoised user.
  const signedIn = (await getCurrentUser()) != null

  return (
    <main className="mx-auto w-full max-w-prose px-6 pb-20 pt-16">
      <h1 className="page-title">{t('privacyPage.title')}</h1>

      <div className="mt-10 space-y-11">
        {SECTIONS.map((section) => {
          const prefix = `privacyPage.sections.${section.key}`
          return (
            <section key={section.key} aria-labelledby={`privacy-${section.key}`}>
              <h2
                id={`privacy-${section.key}`}
                className="text-[17px] font-bold tracking-tight text-ink"
              >
                {t(`${prefix}.heading`)}
              </h2>
              <div className="mt-2.5 space-y-3.5">
                {section.paragraphs.map((paragraph) => (
                  <p key={paragraph.body} className="text-[15px] leading-relaxed text-ink-muted">
                    {paragraph.lead && (
                      <>
                        <strong className="font-semibold text-ink">
                          {t(`${prefix}.${paragraph.lead}`)}
                        </strong>{' '}
                      </>
                    )}
                    {renderInline(t(`${prefix}.${paragraph.body}`))}
                  </p>
                ))}
              </div>
            </section>
          )
        })}
      </div>

      {/* Most arrivals come mid-task — from sign-in, an invite form, or the
          account screen — so the way back matters more than it would on a page
          reached from a nav. */}
      <div className="mt-14 border-t border-edge-soft pt-6">
        <Link
          href="/"
          className="rounded-md text-[15px] font-semibold text-ink-soft underline decoration-edge decoration-1 underline-offset-4 transition-colors hover:text-ink hover:decoration-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
        >
          {signedIn ? t('privacyPage.back') : t('privacyPage.backToSignIn')}
        </Link>
      </div>
    </main>
  )
}
