import { redirect, notFound } from 'next/navigation'
import { listMemberEvents } from '@/lib/events/official-event'
import { getServerTranslation } from '@/lib/i18n/server'
import { getUserLanguage } from '@/lib/i18n/user-language'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { getCurrentUser, getOfficialTenant, getOwnTenantSurfaces } from '@/lib/auth/tenant'
import { toOwnTenantLinks } from '@/lib/navigation/own-tenant-links'
import AccountForm from './_components/account-form'
import { countOfficialShifts } from '@/lib/scheduling/shift-count'
import { fetchOwnIceContact } from '@/lib/ice-contact-read'
import { hasFeature } from '@/lib/tiers/features'

interface Props {
  params: Promise<{ tenantSlug: string }>
}

export default async function OfficialAccountPage({ params }: Props) {
  const { tenantSlug } = await params
  const language = await getUserLanguage()
  const t = await getServerTranslation(language, 'official')

  const supabase = await createSupabaseServerClient()
  const user = await getCurrentUser()

  if (!user) redirect('/login')

  // Memoised per render pass (F-PERF-07): shares one auth resolution and one
  // access check with the layout above instead of repeating both.
  const tenant = await getOfficialTenant(tenantSlug)

  if (!tenant) notFound()

  // Confirmed rows only, newest first: a re-invited official also has the old
  // soft-deleted ('removed') row on this (user_id, tenant_id), and maybeSingle() would
  // error on the pair and send a real official to notFound(). user_id is only ever set
  // at confirm time, so this filter excludes exactly the removed rows.
  const { data: official } = await supabase
    .from('officials')
    .select('id, name, phone, sms_opt_out, avatar_url')
    .eq('user_id', user.id)
    .eq('tenant_id', tenant.id)
    .eq('invite_status', 'confirmed')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (!official) notFound()

  // Shifts, not slots: one `assignments` row is one grid slot, and the head
  // count this used to do reported hours. See `countOfficialShifts`.
  const shiftCount = await countOfficialShifts(supabase, {
    tenantId: tenant.id,
    officialId: official.id,
  })

  const hasSeveralEvents = (await listMemberEvents(tenantSlug)).length > 1

  // B20: the user's other tenants, so someone who is an official in two clubs
  // can reach the second without typing its URL — which the home-screen app
  // cannot do at all. Their own roles only; this tenant left out.
  const otherOrganisations = toOwnTenantLinks(await getOwnTenantSurfaces(), tenantSlug)

  // N37: the user's own row, read through RLS like everything else here.
  const iceContact = await fetchOwnIceContact(supabase, user.id, 'official/account')

  return (
    <div>
      {/* page-title like every other heading in the app. This was the one
          screen still using a local text-2xl/700, which rendered it 4px
          smaller and a weight lighter than the titles on Event info and
          Announcements right next to it in the tab bar.

          pb-0: AccountForm opens with its own pt-10, and the two used to
          stack into a band of empty space under the title that appeared
          nowhere else. */}
      <div className="px-5 pt-10">
        <h1 className="page-title">{t('account.title')}</h1>
      </div>
      <AccountForm
        name={official.name}
        avatarUrl={official.avatar_url}
        phone={official.phone}
        smsOptOut={official.sms_opt_out}
        tenantId={tenant.id}
        tenantSlug={tenantSlug}
        shiftCount={shiftCount}
        i18nNamespace="official"
        changeEventHref={hasSeveralEvents ? `/${tenantSlug}/events` : null}
        otherOrganisations={otherOrganisations}
        language={language}
        // N31: read at request time and handed down, rather than a
        // NEXT_PUBLIC_ variable. Those are baked in at build time and need a
        // Dockerfile ARG plus a build-arg in every deploy workflow; a runtime
        // env var on the Container App needs neither.
        vapidPublicKey={process.env.VAPID_PUBLIC_KEY ?? null}
        announcementSms={hasFeature(tenant.tier, 'announcementSms')}
        iceContact={iceContact}
        feedbackHref={`/${tenantSlug}/feedback`}
        feedbackInApp={hasFeature(tenant.tier, 'feedback')}
      />
    </div>
  )
}
