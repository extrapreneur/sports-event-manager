'use client'

import { Skeleton } from '@heroui/react'
import { useTranslation } from '@/lib/i18n/client'

// The building blocks of every route-level loading state. Without one a tap
// on a nav link left the previous screen standing, untouched, until the next
// one had rendered on the server, and the app read as frozen rather than busy.
//
// The shapes themselves live next to the screens they mirror, in each
// route's loading.tsx: a skeleton is a copy of one screen's layout, and kept
// beside it is where it gets updated when that layout changes. The shared
// and generic ones are in page-skeleton.tsx.
//
// A client module so the screen-reader label can come from the client i18n
// instance already on the page. A server component would have to await the
// user's language first, and a fallback that waits on the database is not
// instant anymore. The loading.tsx files stay server components; they only
// compose these.
//
// The bones are aria-hidden; the region announces itself once as busy.

// Re-exported so a loading.tsx draws its round and pill shapes from here too,
// with one import, rather than reaching into HeroUI beside Bone.
export { Skeleton }

export function LoadingRegion({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  const { t } = useTranslation('common')
  return (
    <div role="status" aria-busy="true" className={className}>
      <span className="sr-only">{t('common.loading')}</span>
      <div aria-hidden="true">{children}</div>
    </div>
  )
}

/** A rectangular placeholder with the default corner; size it with classes. */
export function Bone({ className }: { className: string }) {
  return <Skeleton className={`rounded-md ${className}`} />
}

// Admin padding, which every tenant admin screen uses.
export const ADMIN_PAGE_PADDING = 'px-4 py-6 md:px-8 md:py-8'

// System admin pages centre at 1240px with their own padding.
export const SYSTEM_PAGE_PADDING = 'mx-auto max-w-[1240px] px-4 pb-16 pt-8 md:px-10'

// The admin page header every list screen opens with: the page title on the
// left, the page's own buttons on the right. h-8 is page-title's 28px at its
// 1.15 line height; h-10 is HeroUI's default button.
export function AdminHeaderBones({ buttons = 1 }: { buttons?: number }) {
  return (
    <div className="mb-6 flex items-center justify-between">
      <Bone className="h-8 w-48 max-w-[60%]" />
      {buttons > 0 && (
        <div className="flex items-center gap-3">
          {Array.from({ length: buttons }, (_, i) => (
            // A square on a phone, where the real buttons go icon-only.
            <Bone key={i} className="h-10 w-10 rounded-xl sm:w-36" />
          ))}
        </div>
      )}
    </div>
  )
}

/** A labelled input: HeroUI's outside label over a field. */
export function FieldBones({ className = '' }: { className?: string }) {
  return (
    <div className={`flex flex-col gap-2 ${className}`}>
      <Bone className="h-3.5 w-20" />
      <Skeleton className="h-10 w-full rounded-xl" />
    </div>
  )
}

/** Title plus a subtitle line, as the system admin status pages open. */
export function TitleWithSubtitleBones({ className = 'mb-6' }: { className?: string }) {
  return (
    <div className={`flex flex-col gap-3 ${className}`}>
      <Bone className="h-8 w-48" />
      <Bone className="h-4 w-96 max-w-full" />
    </div>
  )
}
