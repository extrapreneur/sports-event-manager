import { StageGroupedPageSkeleton } from '@/components/ui/page-skeleton'

// WS-01's own loading state: stage cards with a work-area table each, not the
// dashboard's shape. Nested under [eventId]/loading.tsx, which wraps only its
// own segment's page, so the gates in [eventId]/layout.tsx still answer 404.
// In the (list) route group, like admin/(home), so it wraps the list only:
// the work-area detail and new screens are forms, and would otherwise flash
// this list shape too. The URL is unchanged.
export default function Loading() {
  return (
    <StageGroupedPageSkeleton
      // Operating windows, capacity (right-aligned) — workstations-list.tsx.
      columns={[{ className: 'w-48' }, { className: 'w-20', end: true }]}
    />
  )
}
