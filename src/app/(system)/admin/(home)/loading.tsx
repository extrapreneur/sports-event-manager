import { CARD_SURFACE } from '@/components/ui/card-styles'
import {
  AdminHeaderBones,
  Bone,
  LoadingRegion,
  SYSTEM_PAGE_PADDING,
  Skeleton,
} from '@/components/ui/skeleton-primitives'

// SYS-01's own loading state: the tenant table, not the dashboard's shape. In
// the (home) route group so it wraps the list alone, not the other system
// admin screens below admin/, which have loading states of their own. The URL
// is unchanged, and the system admin gate in (system)/layout.tsx stays
// outside every boundary.
export default function Loading() {
  return <TenantListSkeleton />
}

// SYS-01, the system admin's tenant list. Mirrors tenant-list.tsx in its
// centred 1240px column: title and Create tenant, then one card with the
// table — name over slug, status chip, tier, SMS (from sm), activate (from
// md). Rows are taller than the tenant admin tables (py-5, per the handoff).
function TenantListSkeleton() {
  return (
    <LoadingRegion className={SYSTEM_PAGE_PADDING}>
      <AdminHeaderBones />

      <div className={`${CARD_SURFACE} p-2 sm:p-4`}>
        <Skeleton className="h-10 w-full rounded-lg" />
        {[0, 1, 2, 3, 4].map((i) => (
          <div
            key={i}
            className="flex items-center gap-4 border-b border-edge-soft px-2 py-5 last:border-b-0 sm:px-3"
          >
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <Bone className="h-4 w-40 max-w-full" />
              <Bone className="h-3 w-24" />
            </div>
            <Skeleton className="h-6 w-16 shrink-0 rounded-full" />
            <Bone className="h-4 w-20 shrink-0" />
            <Bone className="hidden h-4 w-24 sm:block" />
            <Bone className="hidden h-4 w-20 md:block" />
          </div>
        ))}
      </div>
    </LoadingRegion>
  )
}
