import { CARD_SURFACE } from '@/components/ui/card-styles'
import { Bone, LoadingRegion, Skeleton } from '@/components/ui/skeleton-primitives'

// SCHED-01's own loading state: the toolbar and an hour grid on desktop, the
// coverage cards on a phone, not the dashboard's shape. Nested under
// [eventId]/loading.tsx, which wraps only its own segment's page, so the gates
// in [eventId]/layout.tsx still answer 404.
export default function Loading() {
  return <SchedulingPageSkeleton />
}

// SCHED-01. The page renders two views from one route and swaps them at md
// with CSS, so the skeleton does the same. Desktop mirrors scheduling-
// toolbar.tsx (title, stage dropdown, day stepper, print), the view toggle row
// and by-work-area-grid.tsx: a w-44 work-area column, then one column per
// hour of h-10 cells. Phone mirrors mobile-coverage-view.tsx: title and
// subtitle, the day chips, a card per work area.
const GRID_HOURS = 10
const GRID_ROWS = 6

function SchedulingPageSkeleton() {
  return (
    <LoadingRegion>
      <div className="px-4 py-6 md:hidden">
        <div className="mb-5 flex flex-col gap-2">
          <Bone className="h-7 w-40" />
          <Bone className="h-4 w-56 max-w-full" />
        </div>
        <div className="mb-5 flex gap-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-8 w-24 rounded-full" />
          ))}
        </div>
        <div className="flex flex-col gap-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className={`${CARD_SURFACE} flex flex-col gap-3 p-4`}>
              <div className="flex items-center gap-2.5">
                <Skeleton className="size-3 shrink-0 rounded-full" />
                <Bone className="h-4 w-1/2" />
                <Bone className="ml-auto h-3 w-10" />
              </div>
              <Bone className="h-3 w-4/5" />
              <Bone className="h-3 w-3/5" />
            </div>
          ))}
        </div>
      </div>

      <div className="hidden px-8 py-8 md:block">
        <div className="mb-6 flex items-center gap-4">
          <Bone className="h-8 w-40" />
          <div className="flex-1" />
          <Bone className="h-8 w-32 rounded-lg" />
          <div className="flex items-center gap-1">
            <Bone className="size-8 rounded-lg" />
            <Bone className="h-8 w-[200px] rounded-lg" />
            <Bone className="size-8 rounded-lg" />
          </div>
          <Bone className="h-8 w-20 rounded-lg" />
        </div>

        <div className="mb-5 flex items-center gap-6">
          <Skeleton className="h-9 w-56 rounded-control" />
          <Bone className="h-4 w-28" />
        </div>

        <div className={`${CARD_SURFACE} overflow-hidden`}>
          {/* Ten hour columns: Tailwind needs the count literal, so it is
              spelled out here and GRID_HOURS must match it. */}
          <div className="grid grid-cols-[11rem_repeat(10,minmax(0,1fr))]">
            <div className="border-b border-edge py-3 pl-4 pr-5">
              <Bone className="h-3 w-20" />
            </div>
            {Array.from({ length: GRID_HOURS }, (_, h) => (
              <div key={h} className="flex justify-center border-b border-edge-soft px-1 py-3">
                <Bone className="h-3 w-10" />
              </div>
            ))}
            {Array.from({ length: GRID_ROWS }, (_, r) => (
              <div key={r} className="contents">
                <div className="flex items-center gap-2 border-b border-edge-soft py-3 pl-3 pr-5">
                  <Bone className="size-4 shrink-0" />
                  <Skeleton className="size-2.5 shrink-0 rounded-full" />
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <Bone className="h-3.5 w-4/5" />
                    <Bone className="h-3 w-1/2" />
                  </div>
                </div>
                {Array.from({ length: GRID_HOURS }, (_, h) => (
                  <div key={h} className="border-b border-edge-soft px-1 py-2">
                    <Bone className="h-10 w-full" />
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    </LoadingRegion>
  )
}
