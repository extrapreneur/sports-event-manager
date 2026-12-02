import { CARD_SURFACE } from '@/components/ui/card-styles'
import {
  Bone,
  LoadingRegion,
  SYSTEM_PAGE_PADDING,
  Skeleton,
} from '@/components/ui/skeleton-primitives'

// SYS-02's own loading state: the tenant's sectioned card, not the
// dashboard's shape. An unknown tenant id answered its notFound() under a 200
// behind admin/loading.tsx already, so this boundary changes nothing there;
// the system admin gate is (system)/layout.tsx, outside both.
export default function Loading() {
  return <TenantDetailSkeleton />
}

// SYS-02, one tenant (tenant-detail.tsx and the sections under it): the back
// link, the tenant's name, then one card divided into p-6 sections — each a
// section label over its controls. Activation (a switch) and the feature tier
// (three radio rows) are drawn as such; the SMS and admin sections below as
// plain lines.
function TenantDetailSkeleton() {
  return (
    <LoadingRegion className={SYSTEM_PAGE_PADDING}>
      <Bone className="h-4 w-20" />
      <Bone className="mb-8 mt-3 h-8 w-56" />
      <div className={`${CARD_SURFACE} divide-y divide-edge-soft overflow-hidden`}>
        <div className="p-6">
          <Bone className="mb-4 h-3 w-24" />
          <div className="flex items-center gap-4">
            <Skeleton className="h-6 w-11 rounded-full" />
            <Bone className="h-4 w-16" />
          </div>
        </div>
        <div className="p-6">
          <Bone className="mb-4 h-3 w-28" />
          <div className="flex flex-col gap-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-start gap-3">
                <Skeleton className="mt-0.5 size-4 rounded-full" />
                <div className="flex flex-col gap-1.5">
                  <Bone className="h-3.5 w-24" />
                  <Bone className="h-3 w-56" />
                </div>
              </div>
            ))}
          </div>
        </div>
        {[0, 1].map((i) => (
          <div key={i} className="p-6">
            <Bone className="mb-4 h-3 w-32" />
            <Bone className="h-4 w-2/3" />
            <Bone className="mt-2 h-3 w-1/2" />
          </div>
        ))}
      </div>
    </LoadingRegion>
  )
}
