import { StageGroupedPageSkeleton } from '@/components/ui/page-skeleton'

// The task list's (N72) own loading state: stage cards with a task table
// each, not the dashboard's shape. Nested under [eventId]/loading.tsx, which
// wraps only its own segment's page, so the gates in [eventId]/layout.tsx
// still answer 404.
export default function Loading() {
  return (
    <StageGroupedPageSkeleton
      intro
      // When, assignees (md and up only), done (right-aligned) — tasks-list.tsx.
      columns={[
        { className: 'w-36' },
        { className: 'hidden w-40 md:block' },
        { className: 'w-12', end: true },
      ]}
    />
  )
}
