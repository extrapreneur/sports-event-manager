import { CARD_SURFACE } from '@/components/ui/card-styles'
import {
  ADMIN_PAGE_PADDING,
  Bone,
  LoadingRegion,
  Skeleton,
} from '@/components/ui/skeleton-primitives'

// Instant feedback for the events list. In a route group so the boundary wraps
// this page alone: one at admin/ would also wrap events/[eventId]/layout.tsx,
// whose notFound() for a foreign event must stay a real 404 (see
// events/[eventId]/loading.tsx).
export default function Loading() {
  return <EventsListSkeleton />
}

// TEN-01, the tenant's events list. Mirrors admin/(home)/page.tsx and
// event-card.tsx: header (title, active-of-cap line, Create button) above a
// rule, the status filter pills, then event cards two to a row from lg — name,
// date and status, the ⋯ menu, and three figures.
function EventsListSkeleton() {
  return (
    <LoadingRegion className={ADMIN_PAGE_PADDING}>
      <div className="mb-6 flex items-start justify-between gap-4 border-b border-edge pb-5">
        <div className="flex flex-col gap-2.5">
          <Bone className="h-8 w-48" />
          <Bone className="h-4 w-36" />
        </div>
        <Bone className="h-10 w-10 rounded-xl sm:w-36" />
      </div>

      <div className="mb-5 flex flex-wrap gap-2">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-8 w-20 rounded-full" />
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className={`${CARD_SURFACE} card-accent-left p-6 pl-7`}>
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <Bone className="h-5 w-1/2" />
                <Bone className="h-3.5 w-40" />
              </div>
              <Bone className="size-5" />
            </div>
            <div className="mt-6 flex gap-10">
              {[0, 1, 2].map((s) => (
                <div key={s} className="flex flex-col gap-2">
                  <Bone className="h-6 w-10" />
                  <Bone className="h-3 w-16" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </LoadingRegion>
  )
}
