import { CARD_SURFACE } from '@/components/ui/card-styles'
import { Bone, LoadingRegion, SYSTEM_PAGE_PADDING } from '@/components/ui/skeleton-primitives'

// The system admins list in its card, not the dashboard's shape. The system
// admin gate is (system)/layout.tsx, outside this boundary.
export default function Loading() {
  return <SystemAdminsSkeleton />
}

// System admins (system-admins-section.tsx): title, then one card holding
// the hint, a divided list of admins (name over phone, ⋯) and Add.
function SystemAdminsSkeleton() {
  return (
    <LoadingRegion className={SYSTEM_PAGE_PADDING}>
      <Bone className="mb-8 h-8 w-48" />
      <div className={`${CARD_SURFACE} p-6`}>
        <Bone className="mb-4 h-3.5 w-80 max-w-full" />
        <div className="divide-y divide-edge-soft">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center justify-between gap-4 py-3">
              <div className="flex flex-col gap-1.5">
                <Bone className="h-4 w-40" />
                <Bone className="h-3 w-28" />
              </div>
              <Bone className="size-5" />
            </div>
          ))}
        </div>
        <Bone className="mt-4 h-10 w-full rounded-xl sm:w-40" />
      </div>
    </LoadingRegion>
  )
}
