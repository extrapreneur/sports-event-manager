import { AccountFormSkeleton } from '@/app/(official)/[tenantSlug]/account/_components/account-form-skeleton'

// Instant feedback while ACCT-01 renders. The roster-row gate sits in this
// segment's layout.tsx, outside the boundary, so it still answers a real 404.
// The skeleton lives beside AccountForm, which this page shares with the
// official surface.
export default function Loading() {
  return <AccountFormSkeleton layout="desktop" />
}
