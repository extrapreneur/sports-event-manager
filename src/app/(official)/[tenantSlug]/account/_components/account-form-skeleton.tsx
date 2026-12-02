import { CARD_SURFACE } from '@/components/ui/card-styles'
import {
  ADMIN_PAGE_PADDING,
  AdminHeaderBones,
  Bone,
  FieldBones,
  LoadingRegion,
  Skeleton,
} from '@/components/ui/skeleton-primitives'

// ACCT-01's loading state, for both surfaces that render AccountForm: the
// official's account (layout "mobile") and the admin's (layout "desktop").
// Beside account-form.tsx rather than in either loading.tsx, because it copies
// that one form's layout and both routes use it — a change to the form's
// sections or spacing belongs here too.
//
// What differs by layout is what account-form.tsx switches on isDesktop:
// the page padding and title, the section rhythm (mb-14 / mb-10 / mb-3.5 on
// desktop, mb-12 / mb-8 / mb-2.5 on a phone), the max-w-lg column, and the
// Schedule row, which only the admin gets. Avatar, name, phone and the ICE
// contact are the same on both. The rows further down (other organisations,
// privacy, log out) sit below the fold and are left out.

type Layout = 'mobile' | 'desktop'

const SPACING = {
  desktop: { avatar: 'mb-14', section: 'mb-10', label: 'mb-3.5' },
  mobile: { avatar: 'mb-12', section: 'mb-8', label: 'mb-2.5' },
} as const

/** A card row as ACCT-01 draws them: two lines of text and a trailing
 *  control (a switch), or with a leading icon and a chevron for a link row. */
function SettingRowBones({ icon = false, className }: { icon?: boolean; className: string }) {
  return (
    <div className={`${CARD_SURFACE} ${className} flex items-center gap-4 px-4 py-4`}>
      {icon && <Bone className="size-8 shrink-0" />}
      <div className="flex flex-1 flex-col gap-2">
        <Bone className="h-4 w-1/3" />
        <Bone className="h-3 w-1/2" />
      </div>
      <Skeleton className={icon ? 'size-5 rounded-md' : 'h-7 w-12 rounded-full'} />
    </div>
  )
}

export function AccountFormSkeleton({ layout }: { layout: Layout }) {
  const isDesktop = layout === 'desktop'
  const s = SPACING[layout]

  return (
    <LoadingRegion className={isDesktop ? ADMIN_PAGE_PADDING : undefined}>
      {/* The official page puts its title in its own px-5 pt-10 band above
          the form (account/page.tsx); the admin one has it in the form's
          header row. */}
      {isDesktop ? (
        <AdminHeaderBones buttons={0} />
      ) : (
        <div className="px-5 pt-10">
          <Bone className="h-8 w-32" />
        </div>
      )}

      <div className={isDesktop ? 'max-w-lg' : 'px-5 pt-6 pb-8'}>
        <div className={`${s.avatar} flex justify-center`}>
          <Skeleton className="size-28 rounded-full" />
        </div>
        <FieldBones className={s.section} />
        <FieldBones className={s.section} />

        <Bone className={`${s.label} h-3 w-28`} />
        <FieldBones className="mb-3" />
        <div className={`${s.section} grid grid-cols-2 gap-3`}>
          <FieldBones />
          <FieldBones />
        </div>

        {/* Notifications and Language. */}
        {[0, 1].map((i) => (
          <div key={i}>
            <Bone className={`${s.label} h-3 w-24`} />
            <SettingRowBones className={s.section} />
          </div>
        ))}

        {isDesktop && (
          <>
            <Bone className={`${s.label} h-3 w-20`} />
            <SettingRowBones icon className={s.section} />
          </>
        )}
      </div>
    </LoadingRegion>
  )
}
