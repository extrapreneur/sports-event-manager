import { CARD_SURFACE } from '@/components/ui/card-styles'
import {
  ADMIN_PAGE_PADDING,
  Bone,
  LoadingRegion,
  Skeleton,
} from '@/components/ui/skeleton-primitives'

// The participants list's own loading state: filters and a wide table, not
// the dashboard's shape. Nested under [eventId]/loading.tsx, which wraps only
// its own segment's page, so the gates in [eventId]/layout.tsx still answer
// 404. The tier gate (N21) is the page's own and was already behind the
// [eventId] boundary, so this changes nothing for it.
export default function Loading() {
  return <ParticipantsPageSkeleton />
}

// The participants list's columns after bib and name, as participants-list.tsx
// declares them: each bone's width and the breakpoint the real column shows
// from (sm, md or lg), so the skeleton narrows the way the table does.
const PARTICIPANT_COLUMNS = [
  'hidden w-24 sm:block', // category
  'hidden w-32 lg:block', // club
  'hidden w-12 lg:block', // nation
  'hidden w-12 lg:block', // gender
  'hidden w-32 md:block', // phone
]

// N36's participants list. Mirrors participants-list.tsx: title with the
// Premium badge and four header buttons (a 2-column grid on a phone), the
// claim count and the claim-status segmented filter, the stage select and two
// checkboxes, then one card with the table — bib, name with chevron, the
// breakpoint-gated columns, claim status chip, stages, ⋯.
function ParticipantsPageSkeleton() {
  return (
    <LoadingRegion className={ADMIN_PAGE_PADDING}>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Bone className="h-8 w-40" />
          <Skeleton className="h-5 w-16 rounded-full" />
        </div>
        <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto">
          <Bone className="col-span-2 h-10 rounded-xl sm:w-28" />
          <Bone className="col-span-2 h-10 rounded-xl sm:w-28" />
          <Bone className="h-10 rounded-xl sm:w-28" />
          <Bone className="h-10 rounded-xl sm:w-28" />
        </div>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-3">
        <Bone className="h-4 w-40" />
        <Skeleton className="h-9 w-72 max-w-full rounded-control" />
      </div>

      <div className="mb-6 flex flex-wrap items-center gap-4">
        <Skeleton className="h-14 w-full max-w-xs rounded-xl" />
        <Bone className="h-5 w-32" />
        <Bone className="h-5 w-32" />
      </div>

      <div className={`${CARD_SURFACE} card-accent-primary p-4`}>
        <Skeleton className="h-10 w-full rounded-lg" />
        {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
          <div
            key={i}
            className="flex items-center gap-4 border-b border-edge-soft px-3 py-4 last:border-b-0"
          >
            <Bone className="h-4 w-8 shrink-0" />
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Bone className="size-4 shrink-0" />
              <Bone className="h-4 w-40 max-w-[70%]" />
            </div>
            {PARTICIPANT_COLUMNS.map((className, c) => (
              <Bone key={c} className={`h-4 ${className}`} />
            ))}
            <Skeleton className="h-6 w-20 shrink-0 rounded-full" />
            <Bone className="hidden h-4 w-24 md:block" />
            <div className="flex w-10 shrink-0 justify-end">
              <Bone className="size-5" />
            </div>
          </div>
        ))}
      </div>
    </LoadingRegion>
  )
}
