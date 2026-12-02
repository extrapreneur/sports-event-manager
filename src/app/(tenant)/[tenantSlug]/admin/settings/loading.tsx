import { CARD_SURFACE } from '@/components/ui/card-styles'
import {
  ADMIN_PAGE_PADDING,
  Bone,
  LoadingRegion,
  Skeleton,
} from '@/components/ui/skeleton-primitives'

// Instant feedback while settings render. The admin gate is the parent layout's,
// which this boundary does not wrap.
export default function Loading() {
  return <SettingsPageSkeleton />
}

// Tenant settings. Mirrors settings/page.tsx and color-theme-form.tsx: title
// and subtitle above a rule, then in a max-w-xl column the "Appearance"
// label and one card with the palette swatches (one per TENANT_PALETTES
// entry, three today) and Save.
function SettingsPageSkeleton() {
  return (
    <LoadingRegion className={ADMIN_PAGE_PADDING}>
      <div className="mb-8 flex flex-col gap-2.5 border-b border-edge pb-5">
        <Bone className="h-8 w-48" />
        <Bone className="h-4 w-72 max-w-full" />
      </div>

      <div className="max-w-xl">
        <Bone className="mb-5 h-3 w-24" />
        <div className={`${CARD_SURFACE} card-accent-primary flex flex-col gap-5 p-6`}>
          <div className="flex flex-col gap-2">
            <Bone className="h-4 w-28" />
            <div className="flex items-center gap-3">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-[68px] w-20 rounded-lg" />
              ))}
            </div>
          </div>
          <div className="flex justify-end">
            <Bone className="h-10 w-24 rounded-xl" />
          </div>
        </div>
      </div>
    </LoadingRegion>
  )
}
