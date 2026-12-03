import { redirect, notFound } from 'next/navigation'
import { isEventId } from '@/lib/events/admin-event'
import type { InfoSection } from '@/lib/events/info-sections'
import { createSupabaseServiceClient } from '@/lib/supabase/server'
import { getCurrentUser, getAdminTenant } from '@/lib/auth/tenant'
import EventConfigForm from './_components/event-config-form'
import { canPublish, displayedEventStatus } from '@/lib/events/participant-side'

interface Props {
  params: Promise<{ tenantSlug: string; eventId: string }>
}

interface AdminEventCached {
  event: {
    id: string
    name: string | null
    event_type: string | null
    description: string | null
    location: string | null
    logo_url: string | null
    status: string
    scheduling_granularity_min: number
  } | null
  stages: Array<{
    id: string
    name: string
    stage_type: string
    race_type: string
    start_time: string | null
    end_time: string | null
    venue: string | null
    results_url: string | null
    position: number
  }>
  distances: Array<{ label: string; position: number; stage_id: string | null }>
  info_sections: InfoSection[]
}

export default async function EventConfigPage({ params }: Props) {
  const { tenantSlug, eventId } = await params
  // B38: the layout's 404 does not stop this page from querying.
  if (!isEventId(eventId)) notFound()

  const user = await getCurrentUser()

  if (!user) redirect('/login')

  // Memoised per render pass (F-PERF-07): the layout above already
  // resolved and authorized this tenant, so this reuses that result
  // instead of repeating the GoTrue round trip and the access-context
  // queries. The check still runs for this page — it is not skipped.
  const tenant = await getAdminTenant(tenantSlug)

  if (!tenant) notFound()

  // Read uncached, on purpose. This is an edit screen: after a save the admin
  // must see their own write on the very next render. ADR-0003 put it behind
  // unstable_cache, but that cache is per replica (prod runs 2-3 and has no
  // shared cacheHandler), so updateTag only cleared the replica that handled
  // the write. A router.refresh() landing on another replica got the old
  // payload for up to 60s — a newly added info section did not show until a
  // reload. With ~3 admins per event the cache saved almost nothing here.
  //
  // Still the service-role client and the *_cached RPC: the RPC is SECURITY
  // DEFINER owned by cache_rpc_reader (NOBYPASSRLS), so service_role's own
  // BYPASSRLS never applies inside it, and tenant.id comes from
  // getAdminTenant above, which has already authorized this admin.
  const service = createSupabaseServiceClient()
  const { data, error } = await service.rpc('get_admin_event_cached', {
    p_tenant_id: tenant.id,
    p_event_id: eventId,
  })
  if (error) throw error
  const { event, stages, distances, info_sections } = data as unknown as AdminEventCached

  if (!event) notFound()

  // N36: Standard events always read as Draft (PB11); publishing is Premium
  // and up (PB5). Nothing on this page locks after publishing (PB4).
  const isPublished = displayedEventStatus(event.status, tenant.tier) === 'published'
  const tierAllowsPublish = canPublish(tenant.tier)

  // Build per-stage distances map (stage_id → distances[])
  const distancesByStageId: Record<string, { label: string; position: number }[]> = {}
  for (const d of distances) {
    if (!d.stage_id) continue
    if (!distancesByStageId[d.stage_id]) distancesByStageId[d.stage_id] = []
    distancesByStageId[d.stage_id].push({ label: d.label, position: d.position })
  }

  return (
    <div className="px-4 py-6 md:px-8 md:py-8">
      <EventConfigForm
        tenantSlug={tenantSlug}
        tenantId={tenant.id}
        eventId={event.id}
        initialName={event.name ?? ''}
        initialEventType={event.event_type ?? ''}
        initialDescription={event.description ?? ''}
        initialLocation={event.location ?? ''}
        initialLogoUrl={event.logo_url ?? ''}
        initialGranularity={event.scheduling_granularity_min}
        initialStages={stages.map((s) => ({
          id: s.id,
          name: s.name,
          stage_type: s.stage_type as 'race' | 'non_race',
          race_type: s.race_type as 'distance' | 'time',
          start_time: s.start_time ? s.start_time.slice(0, 16) : null,
          end_time: s.end_time ? s.end_time.slice(0, 16) : null,
          venue: s.venue ?? '',
          results_url: s.results_url ?? null,
          position: s.position,
          distances: distancesByStageId[s.id] ?? [],
        }))}
        initialInfoSections={info_sections}
        isPublished={isPublished}
        tierAllowsPublish={tierAllowsPublish}
        isArchived={event.status === 'archived'}
      />
    </div>
  )
}
