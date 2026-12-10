import { redirect, notFound } from 'next/navigation'
import { isEventId } from '@/lib/events/admin-event'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { getCurrentUser, getAdminTenant } from '@/lib/auth/tenant'
import { parsePageParam, pageRange, splitPage } from '@/lib/pagination'
import { canPublish, isParticipantSideOpen } from '@/lib/events/participant-side'
import { hasFeature } from '@/lib/tiers/features'
import { CommunicationPanel, type ParticipantChannelState } from './_components/communication-panel'

interface Props {
  params: Promise<{ tenantSlug: string; eventId: string }>
  searchParams: Promise<{ page?: string }>
}

const ANNOUNCEMENT_FIELDS =
  'id, tenant_id, event_id, channel, body, sms_sent, published_at, created_at'

export default async function CommunicationPage({ params, searchParams }: Props) {
  const { tenantSlug, eventId } = await params
  // B38: the layout's 404 does not stop this page from querying.
  if (!isEventId(eventId)) notFound()
  const { page: pageParam } = await searchParams
  const page = parsePageParam(pageParam)

  const supabase = await createSupabaseServerClient()
  const user = await getCurrentUser()

  if (!user) redirect('/login')

  // Memoised per render pass (F-PERF-07): the layout above already
  // resolved and authorized this tenant, so this reuses that result
  // instead of repeating the GoTrue round trip and the access-context
  // queries. The check still runs for this page — it is not skipped.
  const tenant = await getAdminTenant(tenantSlug)

  if (!tenant) notFound()

  // Paged rather than capped (PERF-06): announcements only accumulate, and a
  // bare row ceiling would silently hide the oldest ones. Each range asks for
  // one row past the page so `hasMore` needs no second count query.
  //
  // One query per channel, not one for both: the panel's channel toggle is
  // local state, so a single paged query over the mixed list could return a
  // page of nothing but participants announcements and leave the officials
  // timeline looking empty while older ones exist. Two bounded reads keep the
  // toggle instant — no navigation, no SSR render per click, which matters
  // because PERF-01 found SSR CPU to be the binding constraint.
  const { from, to } = pageRange(page)

  const channelQuery = (channel: 'participants' | 'officials') =>
    supabase
      .from('announcements')
      .select(ANNOUNCEMENT_FIELDS)
      .eq('tenant_id', tenant.id)
      .eq('event_id', eventId)
      .eq('channel', channel)
      .order('published_at', { ascending: false })
      .range(from, to)

  // N44 (PB7, PB9): the participant channel is open only while the event's
  // participant side is (N36). The route refuses to post otherwise; this
  // decides how COMM-01 says so.
  const eventQuery = supabase
    .from('events')
    .select('status')
    .eq('tenant_id', tenant.id)
    .eq('id', eventId)
    .maybeSingle()

  const [participantsResult, officialsResult, eventResult] = await Promise.all([
    channelQuery('participants'),
    channelQuery('officials'),
    eventQuery,
  ])

  const queryError = participantsResult.error ?? officialsResult.error ?? eventResult.error
  if (queryError) throw queryError
  if (!eventResult.data) notFound()

  const participantChannel: ParticipantChannelState = isParticipantSideOpen(
    eventResult.data,
    tenant.tier
  )
    ? 'open'
    : canPublish(tenant.tier)
      ? 'unpublished'
      : 'tier'

  const participants = splitPage(participantsResult.data ?? [])
  const officials = splitPage(officialsResult.data ?? [])

  return (
    <div className="px-4 py-6 md:px-8 md:py-8">
      <CommunicationPanel
        tenantId={tenant.id}
        eventId={eventId}
        page={page}
        participantChannel={participantChannel}
        sendsSms={hasFeature(tenant.tier, 'announcementSms')}
        announcements={{ participants: participants.items, officials: officials.items }}
        hasMore={{ participants: participants.hasMore, officials: officials.hasMore }}
      />
    </div>
  )
}
