import { AdminPageSkeleton, SYSTEM_PAGE_PADDING } from '@/components/ui/page-skeleton'

// Instant feedback while a system admin screen renders. The system admin gate
// is (system)/layout.tsx, two segments up and outside this boundary, so a
// non-system-admin still gets a real 404. An unknown tenant id on [tenantId]
// answers its notFound() under a 200 — reachable only by a system admin.
//
// The fallback of last resort: the tenant list, tenant detail, status,
// backups, feedback and system admins screens each have a loading.tsx of
// their own shape, so today this one shows only for the backup restore
// preview, and for any new screen until it gets one.
export default function Loading() {
  return <AdminPageSkeleton className={SYSTEM_PAGE_PADDING} />
}
