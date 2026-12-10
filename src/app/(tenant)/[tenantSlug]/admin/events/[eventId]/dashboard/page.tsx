import { redirect, notFound } from 'next/navigation'
import { createSupabaseServerClient, createSupabaseServiceClient } from '@/lib/supabase/server'
import { getCurrentUser, getAdminTenant } from '@/lib/auth/tenant'
import { getServerTranslation } from '@/lib/i18n/server'
import { getUserLanguage } from '@/lib/i18n/user-language'
import { getAdminDashboardCached } from '@/lib/events/admin-dashboard-cached'
import { isEventId } from '@/lib/events/admin-event'
import { DashboardHeader } from './_components/dashboard-header'
import { PublishSection } from './_components/publish-section'
import { AdminOnboardingGuide } from './_components/admin-onboarding-guide'
import { OfficialsCard } from './_components/officials-card'
import { ParticipantsCard } from './_components/participants-card'
import { hasFeature } from '@/lib/tiers/features'
import { fetchClaimCounts } from '@/lib/participants/claim-status'
import { SchedulingWarningsCard } from './_components/scheduling-warnings-card'
import { SmsUsageCard } from './_components/sms-usage-card'
import { AdminAreasGrid } from './_components/admin-areas-grid'
import { formatCount, formatDay } from '@/lib/i18n/date-locale'
import { readSmsCapStatusForTenant } from '@/lib/sms/cap'
import { adminEventPath } from '@/lib/events/paths'
import { formatDateRange } from '@/lib/i18n/date-range'
import {
  canPublish as tierAllowsPublishing,
  displayedEventStatus,
} from '@/lib/events/participant-side'
import { fetchAdminGuideCounts } from '@/lib/onboarding/admin-guide-counts'
import { fetchAdminGuideDismissed } from '@/lib/onboarding/admin-guide-dismissal'

interface Props {
  params: Promise<{ tenantSlug: string; eventId: string }>
}

export default async function DashboardPage({ params }: Props) {
  const { tenantSlug, eventId } = await params
  // See isEventId: the layout's 404 does not stop this page from querying.
  if (!isEventId(eventId)) notFound()
  const language = await getUserLanguage()
  const t = await getServerTranslation(language, 'admin')

  const user = await getCurrentUser()
  if (!user) redirect('/login')

  // Memoised per render pass (F-PERF-07): the layout above already
  // resolved and authorized this tenant, so this reuses that result
  // instead of repeating the GoTrue round trip and the access-context
  // queries. The check still runs for this page — it is not skipped.
  const tenant = await getAdminTenant(tenantSlug)

  if (!tenant) notFound()

  // PERF-06 / F-PERF-04 Phase 3: one cached RPC — see
  // getAdminDashboardCached for why it runs on the service-role client.
  const {
    event,
    officials_invited: officialsInvited,
    officials_confirmed: officialsConfirmed,
    race_stage_count: raceStageCount,
    over_capacity: overCapacity,
    double_booked: doubleBooked,
    time_off_clash: timeOffClash,
    earliest_day: earliestDay,
    earliest_stage_id: earliestStageId,
  } = await getAdminDashboardCached(tenant.id, eventId)

  // N24/N88: this subscription year's SMS against the tenant's allowance.
  //
  // Read OUTSIDE getAdminDashboardCached on purpose. That cache holds for 60
  // seconds, which is right for counts that only change when an admin edits
  // something — but this figure is the explanation for why sending just
  // stopped, and a minute-old "you have room left" next to invites that are
  // failing is worse than no card at all. One indexed range scan per
  // dashboard load is a fair price for it being true.
  //
  // Returns null if usage can't be read; the card is then omitted rather than
  // shown with a figure nobody can stand behind. Sending is unaffected either
  // way — cap.ts fails open.
  //
  // ForTenant: getAdminTenant does not carry the SMS period start, and only
  // this card needs it, so the reader fetches it alongside the usage.
  const smsCap = await readSmsCapStatusForTenant({
    service: createSupabaseServiceClient(),
    tenantId: tenant.id,
    tier: tenant.tier,
    op: 'GET /[tenantSlug]/admin/dashboard',
  })

  // N41 (L21): claimed participants, beside the officials counts. Like the
  // SMS figure above, read OUTSIDE the 60-second cache — through the same
  // fetchClaimCounts PART-01's header uses, so the two always match, also
  // right after an unlink or a Keep current / Switch to new (N42, which adds
  // the conflict count to the same read). Premium and up, as PART-01 itself; a failed read
  // leaves the card out rather than showing "0 of 0".
  const claimCounts = hasFeature(tenant.tier, 'participants')
    ? await fetchClaimCounts(await createSupabaseServerClient(), {
        tenantId: tenant.id,
        eventId,
        op: 'GET /[tenantSlug]/admin/dashboard',
      })
    : null

  const hasName = Boolean(event?.name?.trim())
  const hasRaceStage = raceStageCount > 0
  const canPublish = hasName && hasRaceStage
  // N36: Standard events always read as Draft (PB11), and publishing is
  // Premium and up (PB5).
  const tierAllowsPublish = tierAllowsPublishing(tenant.tier)
  const isPublished =
    event != null && displayedEventStatus(event.status, tenant.tier) === 'published'

  // Jump straight to where the earliest warning is, rather than the grid's
  // own default (getCurrentStage/today) — otherwise an admin has to hunt for
  // the flagged stage and day manually.
  let reviewHref = adminEventPath(tenantSlug, eventId, 'scheduling')
  if (earliestDay && earliestStageId) {
    const params = new URLSearchParams({
      day: earliestDay,
      stage: earliestStageId,
    })
    reviewHref = adminEventPath(tenantSlug, eventId, `scheduling?${params.toString()}`)
  }
  const totalWarnings = overCapacity + doubleBooked + timeOffClash

  const tenantId = tenant.id
  const guideClient = await createSupabaseServerClient()
  const [guideCounts, guideDismissed] = event
    ? await Promise.all([
        fetchAdminGuideCounts(guideClient, tenant.id, event.id),
        fetchAdminGuideDismissed(guideClient, user.id, event.id),
      ])
    : [{ workAreaCount: 0, assignedShiftCount: 0 }, false]

  const dateRange = event ? formatDateRange(event.start_date, event.end_date, language) : null
  const eventName = event?.name?.trim() || t('dashboard.eventName')
  const eventType = event?.event_type?.trim() || null
  const subtitle = [
    eventType ?? t('dashboard.typeNotSet'),
    dateRange ?? t('dashboard.datesNotSet'),
  ].join(' · ')

  return (
    <div className="px-4 py-6 md:px-8 md:py-8">
      <DashboardHeader
        logoUrl={event?.logo_url ?? null}
        eventName={eventName}
        subtitle={subtitle}
        isPublished={isPublished}
        publishedLabel={t('dashboard.published')}
        draftLabel={t('dashboard.draft')}
      />

      <AdminOnboardingGuide
        tenantSlug={tenantSlug}
        eventId={eventId}
        initiallyDismissed={guideDismissed}
        eventConfigComplete={hasName && hasRaceStage}
        workAreaCount={guideCounts.workAreaCount}
        confirmedOfficialCount={officialsConfirmed}
        assignedShiftCount={guideCounts.assignedShiftCount}
        isPublished={isPublished}
        tierAllowsPublish={tierAllowsPublish}
      />

      {/* One row of three on wide screens: publish status beside the two
          stat cards. Stacking the stat cards next to publish stretched the
          publish card to double height, leaving it mostly empty. Between md
          and lg, publish takes the full width and the stat cards share the
          row below. On a phone, everything is one column. */}
      <div
        className={`grid grid-cols-1 gap-5 mb-5 md:grid-cols-2 ${
          claimCounts ? 'lg:grid-cols-[2fr_1fr_1fr]' : 'lg:grid-cols-[2fr_1fr]'
        }`}
      >
        <div className="md:col-span-2 lg:col-span-1 [&>*]:h-full">
          <div id="publish-status" className="[&>*]:h-full">
            <PublishSection
              tierAllowsPublish={tierAllowsPublish}
              canPublish={canPublish}
              isPublished={isPublished}
              hasName={hasName}
              hasRaceStage={hasRaceStage}
              tenantSlug={tenantSlug}
              tenantId={tenantId}
              eventId={event?.id ?? null}
            />
          </div>
        </div>
        <div className={`[&>*]:h-full ${claimCounts ? '' : 'md:col-span-2 lg:col-span-1'}`}>
          <OfficialsCard
            title={t('dashboard.officials')}
            invited={officialsInvited}
            invitedLabel={t('dashboard.invited')}
            confirmed={officialsConfirmed}
            confirmedLabel={t('dashboard.confirmed')}
          />
        </div>
        {claimCounts && (
          <ParticipantsCard
            title={t('dashboard.participants')}
            claimed={claimCounts.claimed}
            total={claimCounts.total}
            claimedLabel={t('dashboard.participantsClaimed', {
              claimed: claimCounts.claimed,
              total: claimCounts.total,
            })}
            conflictsLabel={
              claimCounts.conflicts > 0
                ? t('dashboard.participantsConflicts', { count: claimCounts.conflicts })
                : null
            }
            href={adminEventPath(tenantSlug, eventId, 'participants')}
          />
        )}
      </div>

      <div className="mb-5">
        <SchedulingWarningsCard
          title={t('dashboard.schedulingWarnings')}
          overCapacity={overCapacity}
          overCapacityLabel={t('dashboard.overCapacity')}
          doubleBooked={doubleBooked}
          doubleBookedLabel={t('dashboard.doubleBooked')}
          timeOffClash={timeOffClash}
          timeOffClashLabel={t('dashboard.timeOffClash')}
          allClearLabel={t('dashboard.allClear')}
          issuesLabel={t('dashboard.issues', { count: totalWarnings })}
          reviewHref={reviewHref}
          reviewLabel={t('dashboard.reviewInScheduling')}
        />
      </div>

      {smsCap && (
        <div className="mb-5">
          <SmsUsageCard
            title={t('dashboard.smsUsage')}
            fraction={smsCap.fraction}
            exceeded={smsCap.exceeded}
            amountLabel={t('dashboard.smsUsageAmount', {
              used: formatCount(smsCap.used, language),
              allowance: formatCount(smsCap.allowance, language),
            })}
            okLabel={t('dashboard.smsUsageOk')}
            approachingLabel={t('dashboard.smsUsageApproaching')}
            reachedLabel={t('dashboard.smsUsageReached')}
            blockedExplanation={t('dashboard.smsUsageBlocked', {
              date: formatDay(smsCap.period.end, language),
            })}
            unitNote={t('dashboard.smsUsageUnit', {
              date: formatDay(smsCap.period.end, language),
            })}
          />
        </div>
      )}

      <AdminAreasGrid
        title={t('dashboard.adminAreas')}
        tiles={[
          {
            href: adminEventPath(tenantSlug, eventId, 'event'),
            title: t('navigation.eventConfig'),
          },
          {
            href: adminEventPath(tenantSlug, eventId, 'workstations'),
            title: t('navigation.workstations'),
          },
          {
            href: adminEventPath(tenantSlug, eventId, 'officials'),
            title: t('navigation.officials'),
          },
          {
            href: adminEventPath(tenantSlug, eventId, 'scheduling'),
            title: t('navigation.scheduling'),
          },
          {
            href: adminEventPath(tenantSlug, eventId, 'communication'),
            title: t('navigation.communication'),
          },
          { href: `/${tenantSlug}/admin/account`, title: t('navigation.account') },
        ]}
      />
    </div>
  )
}
