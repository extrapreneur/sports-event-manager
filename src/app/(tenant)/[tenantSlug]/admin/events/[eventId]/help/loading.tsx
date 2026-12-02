import { CARD_SURFACE } from '@/components/ui/card-styles'
import {
  ADMIN_PAGE_PADDING,
  AdminHeaderBones,
  Bone,
  LoadingRegion,
  Skeleton,
} from '@/components/ui/skeleton-primitives'

// B22's help page: the onboarding guide and the glossary, not the dashboard's
// shape. Nested under [eventId]/loading.tsx, which wraps only its own
// segment's page, so the gates in [eventId]/layout.tsx still answer 404.
export default function Loading() {
  return <HelpPageSkeleton />
}

// The guide's five steps and the glossary's six terms, as onboarding-guide.tsx
// (and admin-guide-progress.ts) lists them.
const STEPS = 5
const TERMS = 6

// Mirrors help-guide.tsx through OnboardingGuideLayout: the title, then two
// columns from lg (2fr / 1fr). Left: the guide card — title and intro, the
// progress line and bar, then a row per step with its round number marker,
// title and status chip, description, and action. Right: the glossary card.
function HelpPageSkeleton() {
  return (
    <LoadingRegion className={ADMIN_PAGE_PADDING}>
      <AdminHeaderBones buttons={0} />

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(18rem,1fr)]">
        <div>
          <Bone className="mb-3 h-3 w-24" />
          <div className={`${CARD_SURFACE} card-accent-primary p-5 md:p-6`}>
            <Bone className="h-6 w-56 max-w-full" />
            <Bone className="mt-2.5 h-3.5 w-full" />
            <Bone className="mt-2 h-3.5 w-3/4" />

            <div className="mb-4 mt-5 flex justify-between">
              <Bone className="h-3.5 w-32" />
              <Bone className="h-3.5 w-8" />
            </div>
            <Skeleton className="mb-5 h-2.5 w-full rounded-full" />

            <div className="divide-y divide-edge-soft">
              {Array.from({ length: STEPS }, (_, i) => (
                <div
                  key={i}
                  className="flex flex-col gap-3 py-4 first:pt-0 sm:flex-row sm:items-start"
                >
                  <Skeleton className="size-10 shrink-0 rounded-full" />
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <div className="flex items-center gap-2">
                      <Bone className="h-4 w-36" />
                      <Skeleton className="h-6 w-20 rounded-full" />
                    </div>
                    <Bone className="h-3.5 w-full" />
                    <Bone className="h-3.5 w-2/3" />
                  </div>
                  <Bone className="h-9 w-28 shrink-0 rounded-control sm:self-center" />
                </div>
              ))}
            </div>
          </div>
        </div>

        <div>
          <Bone className="mb-3 h-3 w-20" />
          <div className={`${CARD_SURFACE} card-accent-primary flex flex-col gap-4 p-5 md:p-6`}>
            {Array.from({ length: TERMS }, (_, i) => (
              <div key={i} className="flex flex-col gap-1.5">
                <Bone className="h-4 w-28" />
                <Bone className="h-3 w-full" />
                <Bone className="h-3 w-4/5" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </LoadingRegion>
  )
}
