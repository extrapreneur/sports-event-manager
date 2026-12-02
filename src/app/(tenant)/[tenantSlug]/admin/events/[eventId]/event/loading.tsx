import { CARD_SURFACE } from '@/components/ui/card-styles'
import {
  ADMIN_PAGE_PADDING,
  Bone,
  FieldBones,
  LoadingRegion,
  Skeleton,
} from '@/components/ui/skeleton-primitives'

// EVT-02's own loading state: the identity form and the stage list, not the
// dashboard's shape. Nested under [eventId]/loading.tsx, which wraps only its
// own segment's page, so the gates in [eventId]/layout.tsx still answer 404.
export default function Loading() {
  return <EventConfigSkeleton />
}

/** A card's header bar as the stage list and info sections draw it: a
 *  section label on the left, an outlined Add button on the right. */
function CardHeaderBones() {
  return (
    <div className="flex items-center justify-between border-b border-edge px-4 py-3.5">
      <Bone className="h-3 w-28" />
      <Bone className="h-8 w-24 rounded-control" />
    </div>
  )
}

// EVT-02, event configuration. Mirrors event-config-form.tsx: title with the
// status chip and the header buttons, then two columns that wrap below 380px.
// Left: "Identity" over the form card (logo, name, type, description, the
// two locked date fields) and the info sections card. Right: "Schedule setup"
// over the stage list card.
function EventConfigSkeleton() {
  return (
    <LoadingRegion className={ADMIN_PAGE_PADDING}>
      <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <Bone className="h-8 w-56 max-w-[60%]" />
          <Skeleton className="h-6 w-16 rounded-full" />
        </div>
        <div className="flex items-center gap-3">
          <Bone className="h-10 w-24 rounded-control" />
          <Bone className="h-10 w-24 rounded-control" />
          <Bone className="h-10 w-20 rounded-xl" />
        </div>
      </div>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(380px,100%),1fr))] items-start gap-7">
        <div>
          <Bone className="mb-5 h-3 w-20" />
          <div className={`${CARD_SURFACE} card-accent-primary flex flex-col gap-4 p-6`}>
            <div className="flex items-start gap-4">
              <Skeleton className="size-[72px] shrink-0 rounded-[10px]" />
              <div className="flex flex-1 flex-col gap-2">
                <Bone className="h-3.5 w-16" />
                <Bone className="h-8 w-32 rounded-lg" />
              </div>
            </div>
            <FieldBones />
            <FieldBones />
            <div className="flex flex-col gap-2">
              <Bone className="h-3.5 w-24" />
              <Skeleton className="h-24 w-full rounded-xl" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <FieldBones />
              <FieldBones />
            </div>
          </div>

          <div className={`${CARD_SURFACE} card-accent-primary mt-6 overflow-hidden`}>
            <CardHeaderBones />
            <div className="divide-y divide-edge-soft">
              {[0, 1].map((i) => (
                <div key={i} className="flex items-center gap-3 px-3 py-2.5">
                  <Bone className="h-10 w-5" />
                  <div className="flex flex-1 flex-col gap-1.5">
                    <Bone className="h-4 w-1/2" />
                    <Bone className="h-3 w-1/3" />
                  </div>
                  <Bone className="h-3.5 w-20" />
                </div>
              ))}
            </div>
          </div>
        </div>

        <div>
          <Bone className="mb-5 h-3 w-28" />
          <div className={`${CARD_SURFACE} card-accent-primary overflow-hidden`}>
            <CardHeaderBones />
            <div className="divide-y divide-edge-soft">
              {[0, 1, 2].map((i) => (
                <div key={i} className="flex items-start gap-2 px-4 py-4">
                  <Bone className="mt-0.5 size-4 shrink-0" />
                  <div className="flex flex-1 flex-col gap-2">
                    <div className="flex items-center gap-2">
                      <Bone className="h-4 w-36" />
                      <Skeleton className="h-6 w-16 rounded-full" />
                    </div>
                    <Bone className="h-3 w-48 max-w-full" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </LoadingRegion>
  )
}
