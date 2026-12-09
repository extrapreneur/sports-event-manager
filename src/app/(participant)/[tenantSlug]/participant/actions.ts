'use server'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { z } from 'zod'

import { getCurrentUser, getParticipantTenant } from '@/lib/auth/tenant'
import { logger } from '@/lib/logger'
import { translateActionError as tError } from '@/lib/actions/action-error'
import {
  PARTICIPANT_EVENT_COOKIE,
  participantEventCookieOptions,
} from '@/lib/participants/selected-event'

const eventIdSchema = z.guid()

export interface SelectEventResult {
  /** Already translated; safe to render. */
  error?: string
}

/**
 * N85: the participant picks which of their events the participant view
 * shows. Stored in a cookie, which makes Next re-render the page and its
 * layouts, so Home and the Event info tab change together.
 *
 * The event must be among the caller's own entries. The resolver checks the
 * cookie again on every read, so a forged cookie shows nothing it should not;
 * this check keeps one from being written in the first place.
 */
export async function setSelectedParticipantEvent(input: {
  tenantSlug: string
  eventId: string
}): Promise<SelectEventResult> {
  const user = await getCurrentUser()
  if (!user) redirect('/login')

  const eventId = eventIdSchema.safeParse(input.eventId)
  if (!eventId.success) return { error: await tError('actionErrors.invalidRequest') }

  const tenant = await getParticipantTenant(input.tenantSlug)
  if (!tenant) return { error: await tError('actionErrors.notAuthorized') }

  if (!tenant.entries.some((e) => e.eventId === eventId.data)) {
    logger.warn('setSelectedParticipantEvent: event is not among the caller’s entries', {
      tenantId: tenant.id,
      eventId: eventId.data,
    })
    return { error: await tError('actionErrors.notAuthorized') }
  }

  const cookieStore = await cookies()
  cookieStore.set(
    PARTICIPANT_EVENT_COOKIE,
    eventId.data,
    participantEventCookieOptions(input.tenantSlug)
  )
  return {}
}
