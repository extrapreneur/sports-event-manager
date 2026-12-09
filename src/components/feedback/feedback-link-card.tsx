'use client'

import Link from 'next/link'
import { ChevronRight, Mail, MessageSquareText } from 'lucide-react'

import { CARD_SURFACE } from '@/components/ui/card-styles'
import { SUPPORT_EMAIL, supportMailto } from '@/lib/feedback/feedback'
import { useTranslation } from '@/lib/i18n/client'

interface Props {
  href: string
  /**
   * N87: whether the tenant's tier includes in-app feedback (Premium and up).
   * False on Standard: the card becomes "Contact support", a mailto to
   * SUPPORT_EMAIL, in the same place and shape.
   */
  inApp?: boolean
  /** Bottom margin, matching the surrounding cards on the account screen. */
  className?: string
}

/**
 * N71: the way into Feedback for officials and participants. Their tab bars
 * are full, so it sits on the account page as one more card in the same
 * shape as "Change event" and "My shifts" there.
 */
export function FeedbackLinkCard({ href, inApp = true, className = 'mb-8' }: Props) {
  const { t } = useTranslation('common')
  const cardClass = `flex items-center gap-4 ${CARD_SURFACE} ${className} px-4 py-4 transition-colors hover:bg-surface`
  const Icon = inApp ? MessageSquareText : Mail
  const body = (
    <>
      <Icon aria-hidden="true" strokeWidth={1.7} className="size-8 shrink-0 text-tenant-primary" />
      <div className="min-w-0 flex-1">
        <p className="text-[15px] font-semibold text-ink">
          {inApp ? t('feedback.link.title') : t('feedback.support.title')}
        </p>
        <p className="mt-0.5 text-sm text-ink-muted">
          {inApp ? t('feedback.link.sub') : t('feedback.support.sub', { email: SUPPORT_EMAIL })}
        </p>
      </div>
      <ChevronRight
        aria-hidden="true"
        strokeWidth={1.5}
        className="size-5 shrink-0 text-ink-label"
      />
    </>
  )

  return (
    <>
      <p className="section-label mb-2.5">
        {inApp ? t('feedback.title') : t('feedback.support.section')}
      </p>
      {inApp ? (
        <Link href={href} className={cardClass}>
          {body}
        </Link>
      ) : (
        // A plain <a>: next/link is for routes inside the app, a mailto hands
        // off to the mail client.
        <a href={supportMailto(t('feedback.support.mailSubject'))} className={cardClass}>
          {body}
        </a>
      )}
    </>
  )
}
