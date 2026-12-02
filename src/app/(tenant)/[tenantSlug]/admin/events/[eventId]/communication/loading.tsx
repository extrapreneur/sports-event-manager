import { CARD_SURFACE } from '@/components/ui/card-styles'
import {
  ADMIN_PAGE_PADDING,
  AdminHeaderBones,
  Bone,
  LoadingRegion,
  Skeleton,
} from '@/components/ui/skeleton-primitives'

// COMM-01's own loading state: composer and announcement cards, not the
// dashboard's shape. Nested under [eventId]/loading.tsx, which wraps only its
// own segment's page, so the gates in [eventId]/layout.tsx still answer 404.
export default function Loading() {
  return <CommunicationPageSkeleton />
}

// COMM-01. Mirrors communication-panel.tsx in its max-w-2xl column: title,
// the channel pills, the composer card (label, textarea, SMS note and
// Publish), then the timeline label and announcements as separate cards with
// the left accent edge.
function CommunicationPageSkeleton() {
  return (
    <LoadingRegion className={ADMIN_PAGE_PADDING}>
      <div className="max-w-2xl">
        <AdminHeaderBones buttons={0} />

        <div className="mb-6 flex items-center gap-3">
          <Bone className="h-4 w-14" />
          <Skeleton className="h-8 w-28 rounded-full" />
          <Skeleton className="h-8 w-28 rounded-full" />
        </div>

        <div className={`${CARD_SURFACE} card-accent-primary mb-6 p-5`}>
          <Bone className="mb-3 h-3 w-36" />
          <Skeleton className="h-28 w-full rounded-xl" />
          <div className="mt-3 flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <Bone className="h-3 w-56 max-w-full" />
            <Bone className="h-10 w-full rounded-xl sm:w-28" />
          </div>
        </div>

        <Bone className="mb-3 h-3 w-32" />
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className={`${CARD_SURFACE} card-accent-left flex flex-col gap-2 px-5 py-4`}
            >
              <Bone className="h-4 w-full" />
              <Bone className="h-4 w-2/3" />
              <Bone className="mt-1 h-3 w-28" />
            </div>
          ))}
        </div>
      </div>
    </LoadingRegion>
  )
}
