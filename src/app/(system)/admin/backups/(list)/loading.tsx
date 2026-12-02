import { StatusCardsPageSkeleton } from '@/components/ui/page-skeleton'

// Backups: coverage, restore previews and the restore card. In the (list)
// route group so it wraps this page alone, not the restore preview under
// backups/preview/, which has a shape of its own. The URL is unchanged.
export default function Loading() {
  return <StatusCardsPageSkeleton cards={3} />
}
