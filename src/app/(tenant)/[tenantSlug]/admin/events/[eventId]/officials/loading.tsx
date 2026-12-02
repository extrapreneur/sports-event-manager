import { CARD_SURFACE } from '@/components/ui/card-styles'
import {
  ADMIN_PAGE_PADDING,
  AdminHeaderBones,
  Bone,
  LoadingRegion,
  Skeleton,
} from '@/components/ui/skeleton-primitives'

// OFF-01's own loading state, so the roster does not flash the dashboard's
// shape on its way in. Nested under [eventId]/loading.tsx: a loading.tsx wraps
// only its own segment's page, so the tenant and event gates in
// [eventId]/layout.tsx still resolve first and still answer a real 404.
export default function Loading() {
  return <OfficialsPageSkeleton />
}

// OFF-01: the officials roster. Its own shape rather than AdminPageSkeleton's
// summary cards, which made every event screen look like the dashboard while
// it loaded. Mirrors officials-list.tsx: header with two buttons, the admin
// cap hint, then one card holding the table (name with chevron and avatar,
// phone, status chip, ⋯). Phone and status drop below sm as the real columns
// do.
function OfficialsPageSkeleton() {
  return (
    <LoadingRegion className={ADMIN_PAGE_PADDING}>
      <AdminHeaderBones buttons={2} />
      <Bone className="-mt-3 mb-4 h-4 w-72 max-w-full" />

      <div className={`${CARD_SURFACE} card-accent-primary p-4`}>
        <Skeleton className="h-10 w-full rounded-lg" />
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div
            key={i}
            className="flex items-center gap-3 border-b border-edge-soft px-3 py-4 last:border-b-0"
          >
            <div className="flex flex-1 items-center gap-3">
              <Bone className="size-4 shrink-0" />
              <Skeleton className="size-9 shrink-0 rounded-full" />
              <Bone className="h-4 w-40 max-w-[50%]" />
            </div>
            <Bone className="hidden h-4 w-32 sm:block" />
            <div className="hidden w-28 sm:block">
              <Skeleton className="h-6 w-20 rounded-full" />
            </div>
            <div className="flex w-10 justify-end">
              <Bone className="size-5" />
            </div>
          </div>
        ))}
      </div>
    </LoadingRegion>
  )
}
