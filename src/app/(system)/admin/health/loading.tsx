import { StatusCardsPageSkeleton } from '@/components/ui/page-skeleton'

// System status: its stack of status cards, not the dashboard's shape. Six on
// a hosted stack (Supabase, backups, Twilio, Sentry, Azure, GitHub Actions).
// The system admin gate is (system)/layout.tsx, outside this boundary.
export default function Loading() {
  return <StatusCardsPageSkeleton cards={6} />
}
