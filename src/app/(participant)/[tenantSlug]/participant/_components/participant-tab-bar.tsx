'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useOptimistic, useTransition } from 'react'
import { Bell, House, Info, User, type LucideIcon } from 'lucide-react'
import { useTranslation } from '@/lib/i18n/client'
import {
  participantEventInfoPath,
  participantEventsPath,
  participantPath,
} from '@/lib/events/paths'

interface Props {
  tenantSlug: string
  // The event the Event info tab opens: the one the participant view shows
  // (N85) — their only event, or the one chosen on Home. null only without
  // any event, which falls back to the event list.
  selectedEventId: string | null
}

interface Tab {
  id: string
  href: string
  label: string
  Icon: LucideIcon
  // Path prefix the tab is lit under, when that differs from its href.
  match?: string
}

// N43: the participant counterpart of the official BottomTabBar, with the
// same tap behaviour (the highlight moves on the tap, see the comment there).
// Announcements (ANN-02, N44) is tenant-wide like Home, so it needs no event.
export function ParticipantTabBar({ tenantSlug, selectedEventId }: Props) {
  const pathname = usePathname()
  const router = useRouter()
  const { t } = useTranslation('official')
  const [, startTransition] = useTransition()
  const [shownPath, setShownPath] = useOptimistic(pathname)

  const home = participantPath(tenantSlug)
  const tabs: Tab[] = [
    { id: 'home', href: home, label: t('participant.nav.home'), Icon: House },
    {
      id: 'event-info',
      href: selectedEventId
        ? participantEventInfoPath(tenantSlug, selectedEventId)
        : participantEventsPath(tenantSlug),
      // Lit on every event's info page, however it was reached (an old link
      // to another of the participant's events included).
      match: participantEventsPath(tenantSlug),
      label: t('participant.nav.eventInfo'),
      Icon: Info,
    },
    {
      id: 'announcements',
      href: participantPath(tenantSlug, 'announcements'),
      label: t('participant.nav.announcements'),
      Icon: Bell,
    },
    {
      id: 'account',
      href: participantPath(tenantSlug, 'account'),
      label: t('participant.nav.account'),
      Icon: User,
    },
  ]

  // Home is a prefix of every other participant path, so it matches exactly;
  // the others also match their sub-paths. A tab with its own `match` prefix
  // (Event info) is lit anywhere under it rather than only under its href.
  const isOn = (path: string, id: string, href: string, match?: string) => {
    if (id === 'home') return path === href
    const base = match ?? href
    return path === base || path.startsWith(base + '/')
  }

  return (
    // h-16 for the same reason as the official bar: the layout's pb-16 and the
    // account screen's Save bar both assume it.
    <nav className="fixed bottom-0 inset-x-0 z-40 h-16 border-t border-edge bg-white">
      <div className="flex h-full">
        {tabs.map(({ id, href, label, Icon, match }) => {
          const active = isOn(shownPath, id, href, match)
          const committed = isOn(pathname, id, href, match)
          return (
            <Link
              key={id}
              href={href}
              aria-current={committed ? 'page' : undefined}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
                e.preventDefault()
                startTransition(() => {
                  setShownPath(href)
                  router.push(href)
                })
              }}
              className={`flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 py-2 text-[10px] font-medium transition-colors ${
                active ? 'text-tenant-primary' : 'text-ink-faint hover:text-ink-soft'
              }`}
            >
              <Icon className="size-6" strokeWidth={active ? 2.4 : 1.6} aria-hidden="true" />
              <span className="w-full truncate px-0.5 text-center" title={label}>
                {label}
              </span>
            </Link>
          )
        })}
      </div>
    </nav>
  )
}
