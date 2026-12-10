import { redirect, notFound } from 'next/navigation'
import { isEventId } from '@/lib/events/admin-event'

import { createSupabaseServerClient } from '@/lib/supabase/server'
import { getCurrentUser, getAdminTenant } from '@/lib/auth/tenant'
import { checkReadCeiling } from '@/lib/db/bounded-read'
import { logQueryError } from '@/lib/db/query-error'
import { hasFeature } from '@/lib/tiers/features'
import { parsePageParam, pageRange } from '@/lib/pagination'
import { parseRaceResultsEventId } from '@/lib/race-results/parse-url'
import { isParticipantSideOpen } from '@/lib/events/participant-side'
import { fetchIceContactsByUserId } from '@/lib/ice-contact-read'
import { claimStatusOf, fetchClaimCounts, parseClaimFilter } from '@/lib/participants/claim-status'

import ParticipantsList from './_components/participants-list'

interface Props {
  params: Promise<{ tenantSlug: string; eventId: string }>
  searchParams: Promise<{
    page?: string
    stage?: string
    withdrawn?: string
    hidden?: string
    claim?: string
  }>
}

/**
 * PAGINATED, not merely capped — the one place this page deliberately
 * departs from the officials roster it otherwise mirrors.
 *
 * OFF-01 uses checkReadCeiling with a ceiling of 500 and justifies it by a
 * confirmed 10-15 officials per tenant. Participants are a different order
 * of magnitude (42 for Viadal today, with no ceiling in principle), and
 * checkReadCeiling's own docstring says it is not pagination. So the page
 * pages, and keeps the ceiling as a backstop above it.
 */
const PARTICIPANTS_PAGE_SIZE = 50
const PARTICIPANTS_CEILING = 2000

export default async function ParticipantsPage({ params, searchParams }: Props) {
  const { tenantSlug, eventId } = await params
  // B38: the layout's 404 does not stop this page from querying.
  if (!isEventId(eventId)) notFound()
  const {
    page: pageParam,
    stage: stageParam,
    withdrawn: withdrawnParam,
    hidden: hiddenParam,
    claim: claimParam,
  } = await searchParams

  const user = await getCurrentUser()
  if (!user) redirect('/login')

  // Memoised per render pass (F-PERF-07): the layout already resolved and
  // authorised this tenant.
  const tenant = await getAdminTenant(tenantSlug)
  if (!tenant) notFound()

  // The tier gate. notFound() rather than a "please upgrade" page: on
  // Standard this screen does not exist, which is also what the sidebar
  // says by omitting the link. The server actions carry the same gate
  // independently — this one only hides the page.
  if (!hasFeature(tenant.tier, 'participants')) notFound()

  const supabase = await createSupabaseServerClient()

  const page = parsePageParam(pageParam)
  const { from, to } = pageRange(page, PARTICIPANTS_PAGE_SIZE)
  const showWithdrawn = withdrawnParam === '1'
  const showHidden = hiddenParam === '1'
  const claimFilter = parseClaimFilter(claimParam)

  // Race stages, for the stage filter and for the import dialog. Which of
  // them actually has a Race Results link decides what can be imported, so
  // that is resolved here rather than in the client: the dialog can then
  // say "no link on this stage" instead of offering an import that cannot
  // run.
  //
  // B48: these three do not depend on each other or on the filters, so they
  // go out together — every filter click re-runs this page, and they were
  // three sequential round trips before the participants query could start.
  // N39 (PB6): the claim link and QR code are offered in every state, so they
  // can be printed before publishing. Whether the list behind the link is
  // open is the shared N36 check, shown as a notice while it is closed.
  const [
    { data: stageRows, error: stagesError },
    { data: eventRow, error: eventError },
    claimCounts,
  ] = await Promise.all([
    supabase
      .from('event_stages')
      .select('id, name, stage_type, results_url, position')
      .eq('tenant_id', tenant.id)
      .eq('event_id', eventId)
      .eq('stage_type', 'race')
      .order('position', { ascending: true }),
    supabase
      .from('events')
      .select('name, status, claim_token')
      .eq('tenant_id', tenant.id)
      .eq('id', eventId)
      .maybeSingle(),
    fetchClaimCounts(supabase, { tenantId: tenant.id, eventId, op: 'admin/participants' }),
  ])

  if (stagesError) {
    logQueryError(stagesError, {
      op: 'admin/participants',
      table: 'event_stages',
      kind: 'select',
      tenantId: tenant.id,
    })
    throw stagesError
  }

  const stages = (stageRows ?? []).map((s) => ({
    id: s.id,
    name: s.name,
    hasResultsLink: parseRaceResultsEventId(s.results_url) !== null,
  }))

  const selectedStageId = stages.some((s) => s.id === stageParam) ? stageParam : undefined

  if (eventError) {
    logQueryError(eventError, {
      op: 'admin/participants',
      table: 'events',
      kind: 'select',
      tenantId: tenant.id,
    })
    throw eventError
  }
  if (!eventRow) notFound()

  const claimList = {
    path: `/claim/${eventRow.claim_token}`,
    eventName: eventRow.name,
    isOpen: isParticipantSideOpen({ status: eventRow.status }, tenant.tier),
  }

  // Everything rendered per row comes from THIS query. OFF-01 fetches its
  // expanded detail with a Promise.all over the whole roster and says in a
  // comment that this is only defensible at 10-15 rows; a participant list
  // is larger, so that pattern is deliberately not copied.
  //
  // The stage filter goes through the link table with an inner join, which
  // is also why participant_stages carries its own tenant_id.
  //
  // N42: pending claimants ride along the same way, embedded per row (admin-
  // only through RLS). The Conflict filter makes that embed an inner join, so
  // only rows with someone waiting come back.
  const stagesEmbed = selectedStageId
    ? 'participant_stages!inner(stage_id)'
    : 'participant_stages(stage_id)'
  const conflictsEmbed =
    claimFilter === 'conflict'
      ? 'participant_claim_conflicts!inner(id, phone, created_at)'
      : 'participant_claim_conflicts(id, phone, created_at)'
  let query = supabase
    .from('participants')
    .select(
      `id, name, bib, category, club, nation, gender, phone, source, extra, withdrawn_at, hidden_at, user_id, privacy_accepted_at, ${stagesEmbed}, ${conflictsEmbed}`
    )
    .eq('tenant_id', tenant.id)
    // N23: this event's participants.
    .eq('event_id', eventId)

  if (selectedStageId) {
    query = query.eq('participant_stages.stage_id', selectedStageId)
  }

  // Withdrawn participants are hidden by default — they are the exception,
  // and a roster that shows struck entries alongside active ones invites
  // staffing decisions against people who are no longer racing.
  if (!showWithdrawn) {
    query = query.is('withdrawn_at', null)
  }

  // N34: hidden by an admin. A separate filter from withdrawn because the two
  // mean different things — withdrawn is the import saying "no longer on the
  // start list", hidden is an admin tidying the view of someone who is still
  // racing.
  if (!showHidden) {
    query = query.is('hidden_at', null)
  }

  // N41 (L25): claim status, from participants.user_id. A conflict row is a
  // claimed row (claim-status.ts), so Claimed includes it and Conflict adds
  // the inner embed above on top of the same filter.
  if (claimFilter === 'claimed' || claimFilter === 'conflict') {
    query = query.not('user_id', 'is', null)
  } else if (claimFilter === 'unclaimed') query = query.is('user_id', null)

  const { data: participantRows, error } = await query
    .order('bib', { ascending: true, nullsFirst: false })
    .order('name', { ascending: true })
    .range(from, to)

  if (error) {
    logQueryError(error, {
      op: 'admin/participants',
      table: 'participants',
      kind: 'select',
      tenantId: tenant.id,
      extra: { page, stageId: selectedStageId ?? null },
    })
    throw error
  }

  const fetched = participantRows ?? []
  // pageRange asks for one row past the page's end; it is never rendered,
  // it only answers "is there a next page" without a second count query.
  const hasMore = fetched.length > PARTICIPANTS_PAGE_SIZE
  const pageRows = hasMore ? fetched.slice(0, PARTICIPANTS_PAGE_SIZE) : fetched

  checkReadCeiling(fetched, {
    ceiling: PARTICIPANTS_CEILING,
    page: 'admin/participants',
    message: 'Participants list hit its read ceiling — the list is truncated',
    context: { tenantId: tenant.id },
  })

  const participants = pageRows.map((p) => {
    // Oldest first: the first person to ask is the first one listed.
    const pending = (
      (p.participant_claim_conflicts ?? []) as Array<{
        id: string
        phone: string | null
        created_at: string
      }>
    )
      .map((c) => ({ id: c.id, phone: c.phone, triedAt: c.created_at }))
      .sort((a, b) => a.triedAt.localeCompare(b.triedAt))
    const claimed = p.user_id !== null
    return {
      id: p.id,
      name: p.name,
      bib: p.bib,
      category: p.category,
      club: p.club,
      nation: p.nation,
      gender: p.gender,
      phone: p.phone,
      source: p.source,
      extra: (p.extra ?? {}) as Record<string, string>,
      withdrawnAt: p.withdrawn_at,
      hiddenAt: p.hidden_at,
      claimed,
      claimStatus: claimStatusOf({ claimed, pendingClaims: pending.length }),
      // When the current claimant claimed: complete_participant_claim sets
      // privacy_accepted_at in the same transaction as the link.
      claimedAt: claimed ? p.privacy_accepted_at : null,
      // N42: only ever the conflict id, never the claimant's user id.
      pendingClaims: claimed ? pending : [],
      stageIds: ((p.participant_stages ?? []) as unknown as Array<{ stage_id: string }>).map(
        (link) => link.stage_id
      ),
    }
  })

  // N41 (R5c, L27): ICE contacts for the claimed rows on THIS page only —
  // one query for at most PARTICIPANTS_PAGE_SIZE ids, never the whole list.
  // RLS (can_read_ice_contact) decides what comes back; the claim gave the
  // runner a participant role in this tenant, which is what lets an admin
  // read it. Keyed by participant id so the client never sees user ids.
  const claimedRows = pageRows.filter((p) => p.user_id !== null)
  const iceByUserId = await fetchIceContactsByUserId(
    supabase,
    claimedRows.map((p) => p.user_id as string),
    { op: 'admin/participants', tenantId: tenant.id }
  )
  const iceContacts = Object.fromEntries(
    claimedRows.flatMap((p) => {
      const ice = iceByUserId[p.user_id as string]
      return ice ? [[p.id, ice]] : []
    })
  )

  return (
    <div className="px-4 py-6 md:px-8 md:py-8">
      <ParticipantsList
        tenantSlug={tenantSlug}
        tenantId={tenant.id}
        eventId={eventId}
        participants={participants}
        stages={stages}
        page={page}
        hasMore={hasMore}
        selectedStageId={selectedStageId ?? null}
        showWithdrawn={showWithdrawn}
        showHidden={showHidden}
        claimFilter={claimFilter}
        claimCounts={claimCounts}
        iceContacts={iceContacts}
        claimList={claimList}
      />
    </div>
  )
}
