import { CARD_SURFACE } from '@/components/ui/card-styles'
import {
  Bone,
  LoadingRegion,
  SYSTEM_PAGE_PADDING,
  Skeleton,
  TitleWithSubtitleBones,
} from '@/components/ui/skeleton-primitives'

// N71's triage board: a column per feedback type, not the dashboard's shape.
// The system admin gate is (system)/layout.tsx, outside this boundary.
export default function Loading() {
  return <FeedbackBoardSkeleton />
}

// N71's triage board (feedback-board.tsx): title and intro, the open/closed
// filter, then a column per feedback type (three from lg) of cards — title and
// status chip, the message, sender/event/page meta behind a rule, the status
// select.
function FeedbackBoardSkeleton() {
  return (
    <LoadingRegion className={SYSTEM_PAGE_PADDING}>
      <TitleWithSubtitleBones className="mb-8" />
      <Skeleton className="mb-6 h-9 w-48 rounded-control" />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {[0, 1, 2].map((col) => (
          <div key={col} className="min-w-0">
            <div className="mb-3 flex items-center gap-2">
              <Bone className="size-4" />
              <Bone className="h-3 w-20" />
              <Skeleton className="ml-auto h-5 w-7 rounded-full" />
            </div>
            <div className="space-y-3">
              {[0, 1].map((card) => (
                <div key={card} className={`${CARD_SURFACE} p-4`}>
                  <div className="flex items-start justify-between gap-3">
                    <Bone className="h-4 w-1/2" />
                    <Skeleton className="h-5 w-16 rounded-full" />
                  </div>
                  <Bone className="mt-3 h-3 w-full" />
                  <Bone className="mt-2 h-3 w-4/5" />
                  <div className="mt-3 flex flex-col gap-1.5 border-t border-edge-soft pt-3">
                    <Bone className="h-3 w-2/3" />
                    <Bone className="h-3 w-1/2" />
                  </div>
                  <Bone className="mt-3 h-8 w-36 rounded-control" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </LoadingRegion>
  )
}
