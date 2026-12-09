import { cache } from 'react'
import { cookies } from 'next/headers'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { getParticipantTenant } from '@/lib/auth/tenant'
import { participantEventIds } from '@/lib/participants/participant-event-ids'
import { selectParticipantEvent } from '@/lib/participants/select-participant-event'

// N85: the participant view shows one event at a time. The choice is kept in
// a cookie scoped to the tenant's participant paths, so each tenant has its
// own and nothing tenant-specific sits in the name or value. It holds only an
// event id; whatever it says is checked against the caller's own entries
// before use, here and in the action that sets it.
export const PARTICIPANT_EVENT_COOKIE = 'participant_event'

export function participantEventCookieOptions(tenantSlug: string) {
  return {
    path: `/${tenantSlug}/participant`,
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    maxAge: 60 * 60 * 24 * 365,
  }
}

// The event the participant view shows, for the layout (Event info tab), the
// home page and the event list redirect alike, so they cannot disagree.
// Memoised per request. null only when the caller has no event here.
export const getSelectedParticipantEventId = cache(
  async (tenantSlug: string): Promise<string | null> => {
    const tenant = await getParticipantTenant(tenantSlug)
    if (!tenant) return null

    const eventIds = participantEventIds(tenant.entries)
    if (eventIds.length <= 1) return eventIds[0] ?? null

    // A stored choice that matches one of the caller's own entries wins before
    // any date is read (see selectParticipantEvent), so skip the dates query.
    const stored = (await cookies()).get(PARTICIPANT_EVENT_COOKIE)?.value ?? null
    if (stored && eventIds.includes(stored)) return stored

    // A participant reads the events row of events they are entered in
    // (event_participant_read_events, N35). Errors are thrown, never read as
    // "no dates" (F-REL-10).
    const supabase = await createSupabaseServerClient()
    const { data, error } = await supabase
      .from('events')
      .select('id, start_date, end_date')
      .in('id', eventIds)
    if (error) throw error

    const datesById = new Map(data.map((e) => [e.id, e]))
    const events = eventIds.map((id) => ({
      id,
      startDate: datesById.get(id)?.start_date ?? null,
      endDate: datesById.get(id)?.end_date ?? null,
    }))

    // Wall-clock UTC, the project's timestamp convention.
    const today = new Date().toISOString().slice(0, 10)

    return selectParticipantEvent(stored, events, today)
  }
)
