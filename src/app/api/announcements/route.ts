import { NextRequest, NextResponse, after } from 'next/server'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { requireTenantAdmin } from '@/lib/auth/tenant'
import { logger } from '@/lib/logger'
import { logAuditEvent } from '@/lib/audit/log-audit-event'
import type { AuditActorRole } from '@/types/app'
import { z } from 'zod'
import { logQueryError } from '@/lib/db/query-error'
import { resolveRequestEventId } from '@/lib/events/request-event'
import { sendAnnouncementPush } from '@/lib/push/send'
import { isParticipantSideOpen } from '@/lib/events/participant-side'
import { hasFeature } from '@/lib/tiers/features'

const publishSchema = z.object({
  tenantId: z.guid(),
  // N23: the event whose officials or participants receive it. Optional only
  // for clients loaded before the event moved into the URL; see
  // resolveRequestEventId.
  eventId: z.guid().optional(),
  channel: z.enum(['officials', 'participants']),
  body: z.string().min(1).max(1600),
})

// PERF-02's proposed baseline caps a single announcement audience at 500
// recipients. The limit is enforced here, not just assumed, so the recipient
// query can never grow unbounded with tenant size (F-SEC-04/PERF-06).
const MAX_ANNOUNCEMENT_RECIPIENTS = 500

export async function POST(request: NextRequest) {
  // Validate body first so we have tenantId for the auth check
  const json = await request.json()
  const parsed = publishSchema.safeParse(json)
  if (!parsed.success) {
    return NextResponse.json({ error: z.flattenError(parsed.error) }, { status: 400 })
  }

  const { tenantId, eventId: requestedEventId, channel, body } = parsed.data

  // Auth + tenant authorization in one call
  const auth = await requireTenantAdmin(tenantId)
  if ('error' in auth) return auth.error

  // ...rest of the handler unchanged (fetch recipients, insert announcement, send SMS)
  const supabase = await createSupabaseServerClient()

  const eventId = await resolveRequestEventId(supabase, tenantId, requestedEventId)
  if (!eventId) {
    return NextResponse.json({ error: 'Unknown or ambiguous event' }, { status: 400 })
  }

  // N88 (P6): Standard includes SMS for official invitations only. Its
  // announcements are still published — officials read them in the app and
  // get them as push — but nothing is queued for SMS, so none counts against
  // the allowance either. Read here rather than in the worker so a Standard
  // announcement never reaches sms_queue at all.
  //
  // An unreadable tier fails the publish (500) rather than guessing: guessing
  // "no SMS" silently drops a Premium tenant's texts, and guessing "SMS"
  // bills a Standard tenant for what its tier excludes.
  const { data: tenantRow, error: tenantError } = await supabase
    .from('tenants')
    .select('tier')
    .eq('id', tenantId)
    .maybeSingle()

  if (tenantError || !tenantRow) {
    if (tenantError) {
      logQueryError(tenantError, {
        op: 'POST /api/announcements',
        table: 'tenants',
        kind: 'select',
        tenantId,
        extra: { usage: 'announcement_sms_tier' },
      })
    }
    return NextResponse.json({ error: 'Failed to read the tenant' }, { status: 500 })
  }

  const sendsSms = hasFeature(tenantRow.tier, 'announcementSms')

  // N44 (PB7, PB9): the participant channel is open only while the event's
  // participant side is — published, on Premium or up (N36). COMM-01 greys
  // the channel out in that state; this is the server half, so a stale tab or
  // a hand-made request cannot post to runners of a draft event.
  if (channel === 'participants') {
    const { data: eventRow, error: eventError } = await supabase
      .from('events')
      .select('status, tenants!inner(tier)')
      .eq('tenant_id', tenantId)
      .eq('id', eventId)
      .maybeSingle()

    if (eventError) {
      logQueryError(eventError, {
        op: 'POST /api/announcements',
        table: 'events',
        kind: 'select',
        tenantId,
        extra: { channel },
      })
      return NextResponse.json({ error: 'Failed to read the event' }, { status: 500 })
    }

    if (!eventRow || !isParticipantSideOpen(eventRow, eventRow.tenants.tier)) {
      return NextResponse.json(
        { error: 'The participant channel opens when the event is published.' },
        { status: 409 }
      )
    }
  }

  // Officials keep their row (and phone number) after being removed, so the
  // officials channel must also exclude anyone who isn't a confirmed
  // official — otherwise a removed official (or a re-invited one on the
  // same number) still receives announcement SMS. Participants have no
  // such status. Branching on `channel` (rather than a shared `table`
  // variable) keeps each query's column types scoped to its own table.
  const { data: recipients, error } =
    channel === 'officials'
      ? await supabase
          .from('officials')
          // N23: the event's officials only. An official of another event in
          // the same tenant must not receive this event's announcements.
          .select('phone, official_events!inner(event_id)')
          .eq('tenant_id', tenantId)
          .eq('official_events.event_id', eventId)
          .eq('sms_opt_out', false)
          .eq('invite_status', 'confirmed')
          .limit(MAX_ANNOUNCEMENT_RECIPIENTS)
      : // `.not('phone', 'is', null)` is required, not defensive: since
        // migration 20261026084206 (N21) participants.phone is nullable,
        // and a participant imported from Race Results has no phone number
        // at all — the API does not expose one. Without this filter the
        // sms_queue insert below fails on its own NOT NULL column, and
        // because that insert is a single statement the whole announcement
        // is dropped, including the messages to participants who DO have a
        // number.
        //
        // N44: claimed participants only (user_id set). An unclaimed record
        // is a start-list row nobody has confirmed as theirs, and a phone an
        // admin typed onto it is not a consent to SMS. Hidden and withdrawn
        // records are left out too: the runner is no longer in the race,
        // and can still read the announcement in the app.
        await supabase
          .from('participants')
          .select('phone')
          .eq('tenant_id', tenantId)
          .eq('event_id', eventId)
          .eq('sms_opt_out', false)
          .not('user_id', 'is', null)
          .not('phone', 'is', null)
          .is('hidden_at', null)
          .is('withdrawn_at', null)
          .limit(MAX_ANNOUNCEMENT_RECIPIENTS)

  if (error) {
    logQueryError(error, {
      op: 'POST /api/announcements',
      table: channel === 'officials' ? 'officials' : 'participants',
      kind: 'select',
      tenantId,
      extra: { channel },
    })
    return NextResponse.json({ error: 'Failed to fetch recipients' }, { status: 500 })
  }

  if (recipients && recipients.length === MAX_ANNOUNCEMENT_RECIPIENTS) {
    try {
      logger.warn(
        'Announcement recipient count hit the cap — some recipients were silently excluded',
        {
          tenantId,
          channel,
          cap: MAX_ANNOUNCEMENT_RECIPIENTS,
        }
      )
    } catch {
      // Logging must never be able to change the response - see the send loop below.
    }
  }

  const { data: announcement, error: insertError } = await supabase
    .from('announcements')
    .insert({
      tenant_id: tenantId,
      event_id: eventId,
      channel,
      body,
      sms_sent: false,
      published_at: new Date().toISOString(),
    })
    .select('id')
    .single()

  if (insertError || !announcement) {
    logger.error('Failed to record announcement', insertError, { tenantId })
    return NextResponse.json({ error: 'Failed to publish announcement' }, { status: 500 })
  }

  // PERF-04: sending is no longer done inline. Enqueue one sms_queue row per
  // recipient and return immediately — the sms-queue-worker-trigger pg_cron
  // job (migration 0030) drains the queue every minute with bounded
  // concurrency and retry. The unique (announcement_id, recipient_phone)
  // constraint makes this insert idempotent if the client ever retries the
  // publish request.
  //
  // The announcements row above is deliberately left in place even if the
  // enqueue below fails partially or fully: it was written with
  // sms_sent: false, which the worker will correct once messages actually
  // go out. Rolling it back would need a transaction the rest of this
  // handler does not have.
  let queueError: { message: string } | null = null
  const queued = sendsSms ? (recipients?.length ?? 0) : 0
  if (sendsSms && recipients && recipients.length > 0) {
    // The `.not('phone', 'is', null)` filter above already excludes rows
    // without a number, but that is a runtime guarantee PostgREST makes and
    // the generated type still says `string | null` (participants.phone is
    // nullable since N21). Narrow it here rather than asserting, so a future
    // change that drops the filter fails this map instead of the database.
    const result = await supabase.from('sms_queue').insert(
      recipients
        .map(({ phone }) => phone)
        .filter((phone): phone is string => phone !== null)
        .map((phone) => ({
          tenant_id: tenantId,
          announcement_id: announcement.id,
          recipient_phone: phone,
        }))
    )
    queueError = result.error

    if (queueError) {
      logger.error('Failed to enqueue announcement SMS', queueError, {
        tenantId,
        announcementId: announcement.id,
      })
    }
  }

  // Logged right after the announcement row commits (mirrors
  // officials/route.ts), regardless of enqueue outcome — the announcements
  // row is kept even when enqueue fails (see above), so the audit trail must
  // reflect that real persisted state rather than skip it. `queued` records
  // whether the enqueue step actually succeeded.
  await logAuditEvent({
    tenantId,
    actorUserId: auth.user.id,
    // requireTenantAdmin only ever returns 'system_admin' | 'tenant_admin',
    // though its type is the broader shared TenantRole.
    actorRole: auth.role as AuditActorRole,
    action: 'announcement_published',
    targetType: 'announcement',
    targetId: announcement.id,
    detail: {
      channel,
      recipientCount: recipients?.length ?? 0,
      queued: !queueError,
      // N88: false on Standard, where announcements are not sent as SMS.
      sms: sendsSms,
    },
  })

  if (queueError) {
    return NextResponse.json({ error: 'Failed to queue SMS delivery' }, { status: 500 })
  }

  // N31: push to the devices of this event's officials, in addition to the
  // SMS queued above (on Standard, instead of it — N88). Only once the queue write succeeded: on a 500 the admin
  // retries, which publishes a second announcement, and that one pushes.
  // after() sends it once the response has gone, so the publish never waits
  // on a push service; sendAnnouncementPush never throws.
  if (channel === 'officials') {
    after(() => sendAnnouncementPush({ tenantId, eventId, body }))
  }

  return NextResponse.json({ announcementId: announcement.id, queued }, { status: 202 })
}
