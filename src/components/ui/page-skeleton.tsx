'use client'

import { CARD_SURFACE } from './card-styles'
import {
  ADMIN_PAGE_PADDING,
  AdminHeaderBones,
  Bone,
  LoadingRegion,
  SYSTEM_PAGE_PADDING,
  Skeleton,
  TitleWithSubtitleBones,
} from './skeleton-primitives'

// Loading states used in more than one place, or not tied to one screen.
// A skeleton that mirrors a single screen lives in that route's loading.tsx
// instead; the building blocks are in skeleton-primitives.tsx.
//
// AdminPageSkeleton and MobilePageSkeleton are deliberately generic: the
// fallback for a screen that has no shape of its own yet, standing in for "a
// page is coming". They mirror the page padding and the card surface so the
// swap to real content does not jump.

export { SYSTEM_PAGE_PADDING }

// Web-first admin screens (tenant and system admin): page header, a row of
// summary cards, then a list card — the shape of the dashboard and of every
// list screen. `className` carries the page's own padding/width where it
// differs from the tenant admin default (system admin centres at 1240px).
export function AdminPageSkeleton({ className = ADMIN_PAGE_PADDING }: { className?: string }) {
  return (
    <LoadingRegion className={className}>
      <div className="mb-8 flex flex-col gap-3">
        <Bone className="h-8 w-64 max-w-full" />
        <Bone className="h-4 w-40" />
      </div>

      <div className="mb-5 grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr]">
        {[0, 1, 2].map((i) => (
          <div key={i} className={`${CARD_SURFACE} flex flex-col gap-4 p-6`}>
            <Bone className="h-4 w-28" />
            <Bone className="h-8 w-20" />
            <Bone className="h-3 w-full" />
          </div>
        ))}
      </div>

      <div className={`${CARD_SURFACE} flex flex-col gap-5 p-6`}>
        <Bone className="h-5 w-48" />
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="flex items-center gap-4">
            <Skeleton className="size-9 shrink-0 rounded-full" />
            <div className="flex flex-1 flex-col gap-2">
              <Bone className="h-4 w-1/3" />
              <Bone className="h-3 w-1/5" />
            </div>
          </div>
        ))}
      </div>
    </LoadingRegion>
  )
}

/** One column after the name in a stage table: its width, and any breakpoint
 *  it hides below, as the real column's classes say. */
type ColumnBone = { className: string; end?: boolean }

// WS-01 and the task list (N72) share one shape: a card per stage, open, with
// a title row (name, type chip, date, count, accordion chevron), a table of
// that stage's rows, and the "+ Add" link at the foot. Mirrors
// workstations-list.tsx and tasks-list.tsx; `columns` are the table's columns
// after the name, which is always first with its colour dot.
export function StageGroupedPageSkeleton({
  intro = false,
  columns,
}: {
  /** The task list has a line of explanation under its title. */
  intro?: boolean
  columns: ColumnBone[]
}) {
  return (
    <LoadingRegion className={ADMIN_PAGE_PADDING}>
      {intro ? (
        <>
          <Bone className="mb-2 h-8 w-48 max-w-[60%]" />
          <Bone className="mb-6 h-4 w-96 max-w-full" />
        </>
      ) : (
        <AdminHeaderBones buttons={0} />
      )}

      <div className="flex flex-col gap-4">
        {[0, 1, 2].map((stage) => (
          <div key={stage} className={`${CARD_SURFACE} card-accent-primary px-6 py-1`}>
            <div className="flex items-center gap-3 py-4">
              <Bone className="h-5 w-36" />
              <Skeleton className="h-6 w-16 rounded-full" />
              <Bone className="hidden h-3 w-24 sm:block" />
              <Bone className="ml-auto h-3 w-20" />
              <Bone className="size-4" />
            </div>
            <div className="pb-4">
              <Skeleton className="h-10 w-full rounded-lg" />
              {[0, 1, 2].map((row) => (
                <div key={row} className="flex items-center gap-4 px-3 py-4">
                  <div className="flex flex-1 items-center gap-2.5">
                    <Skeleton className="size-2.5 shrink-0 rounded-full" />
                    <Bone className="h-4 w-40 max-w-[60%]" />
                  </div>
                  {columns.map((col, i) => (
                    <div
                      key={i}
                      className={`${col.className} ${col.end ? 'flex justify-end' : ''}`}
                    >
                      <Bone className={col.end ? 'h-4 w-3/4' : 'h-4 w-4/5'} />
                    </div>
                  ))}
                </div>
              ))}
              <div className="mt-2 flex justify-end border-t border-edge pt-3">
                <Bone className="h-4 w-28" />
              </div>
            </div>
          </div>
        ))}
      </div>
    </LoadingRegion>
  )
}

// System status and Backups: title and subtitle over a max-w-3xl stack of
// StatusCards (health/_components/status-card.tsx) — title with a status
// pill, label/value fact rows, a note, and links behind a rule.
export function StatusCardsPageSkeleton({ cards }: { cards: number }) {
  return (
    <LoadingRegion className={SYSTEM_PAGE_PADDING}>
      <TitleWithSubtitleBones />
      <div className="flex max-w-3xl flex-col gap-4">
        {Array.from({ length: cards }, (_, i) => (
          <div key={i} className={`${CARD_SURFACE} p-6`}>
            <div className="flex items-start justify-between gap-4">
              <Bone className="h-5 w-36" />
              <Skeleton className="h-5 w-16 rounded-full" />
            </div>
            <div className="mt-4 flex flex-col gap-2.5">
              {[0, 1].map((f) => (
                <div key={f} className="flex justify-between gap-4">
                  <Bone className="h-3.5 w-28" />
                  <Bone className="h-3.5 w-40" />
                </div>
              ))}
            </div>
            <Bone className="mt-4 h-3 w-3/4" />
            <div className="mt-4 flex gap-4 border-t border-edge-soft pt-3">
              <Bone className="h-3.5 w-32" />
              <Bone className="h-3.5 w-24" />
            </div>
          </div>
        ))}
      </div>
    </LoadingRegion>
  )
}

// MYSCH-01's day content while another day is fetched: only the shift cards,
// not a whole page, because the title, view toggle and day tabs above stay
// where they are — the tabs already show the day being asked for.
export function ShiftListSkeleton() {
  return (
    <LoadingRegion>
      {/* The gap lives on this inner stack, not on LoadingRegion: the region
          wraps its children in an aria-hidden div, so a gap on the outer
          element spaced that one wrapper and left the cards touching. gap-3 is
          the real work-area card list's own spacing. */}
      <div className="flex flex-col gap-3">
        {[0, 1].map((i) => (
          <div key={i} className={`${CARD_SURFACE} flex flex-col gap-3 px-5 py-5`}>
            <Bone className="h-5 w-1/2" />
            <Bone className="h-4 w-1/3" />
            <div className="mt-2 flex flex-col gap-2">
              <Bone className="h-3 w-4/5" />
              <Bone className="h-3 w-3/5" />
            </div>
          </div>
        ))}
      </div>
    </LoadingRegion>
  )
}

// Mobile-first screens (official and participant): page title, then a stack
// of cards — the shape of home, event info, announcements and the schedule
// list.
export function MobilePageSkeleton() {
  return (
    <LoadingRegion className="px-5 pt-10 pb-6">
      <Bone className="mb-6 h-8 w-48" />

      <div className="flex flex-col gap-3">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className={`${CARD_SURFACE} flex items-center gap-4 px-4 py-4`}>
            <Skeleton className="size-12 shrink-0 rounded-large" />
            <div className="flex flex-1 flex-col gap-2">
              <Bone className="h-4 w-2/3" />
              <Bone className="h-3 w-1/3" />
            </div>
          </div>
        ))}
      </div>
    </LoadingRegion>
  )
}
