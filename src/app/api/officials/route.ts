import { NextRequest, NextResponse } from 'next/server'
import { revalidateTag } from 'next/cache'
import { createSupabaseServerClient, createSupabaseServiceClient } from '@/lib/supabase/server'
import { requireTenantAdmin } from '@/lib/auth/tenant'
import { normalizePhoneToE164, PHONE_COUNTRIES, stripE164Plus, toTwilioE164 } from '@/lib/phone'
import { logger } from '@/lib/logger'
import { logAuditEvent } from '@/lib/audit/log-audit-event'
import { adminDashboardCacheTag } from '@/lib/cache/tags'
import type { AuditActorRole } from '@/types/app'
import twilio from 'twilio'
import { z } from 'zod'
import {
  checkInviteRateLimit,
  releaseInviteRateLimit,
  type RateLimitResult,
} from '@/lib/rate-limit'
import { logQueryError } from '@/lib/db/query-error'
import { recordSmsUsage } from '@/lib/sms/usage'
import { readSmsCapStatus } from '@/lib/sms/cap'
import { resolveSmsSender } from '@/lib/sms/sender'
import { getServerTranslation } from '@/lib/i18n/server'
import { buildAppLink } from '@/lib/sms/app-link'
import { resolveRequestEventId } from '@/lib/events/request-event'
import type { Official } from '@/types/app'

const PHONE_COUNTRY_CODES = PHONE_COUNTRIES.map((c) => c.code)

const inviteSchema = z.object({
  tenantId: z.guid(),
  // N23: the event the official is invited into. Optional only for clients
  // loaded before the event moved into the URL; see resolveRequestEventId.
  eventId: z.guid().optional(),
  name: z.string().min(1),
  phone: z.string().min(1),
  phoneCountry: z.enum(PHONE_COUNTRY_CODES as [string, ...string[]]),
})

export async function POST(request: NextRequest) {
  const json = await request.json()
  const parsed = inviteSchema.safeParse(json)
  if (!parsed.success) {
    return NextResponse.json({ error: z.flattenError(parsed.error) }, { status: 400 })
  }

  const { tenantId, eventId: requestedEventId, name, phoneCountry } = parsed.data
  const phone = normalizePhoneToE164(
    parsed.data.phone,
    phoneCountry as (typeof PHONE_COUNTRY_CODES)[number]
  )
  if (!phone) {
    return NextResponse.json(
      { error: 'Invalid phone number for the selected country', code: 'invalid_phone' },
      { status: 400 }
    )
  }

  const auth = await requireTenantAdmin(tenantId)
  if ('error' in auth) return auth.error

  let rateLimit: RateLimitResult
  try {
    rateLimit = await checkInviteRateLimit(tenantId, stripE164Plus(phone), auth.user.id)
  } catch (err) {
    // Log the tenant id and the underlying DB error message only — never the raw
    // phone number, which the rate limit keys embed.
    //
    // One pre-formatted string, and never an undefined argument: console patching by
    // editor extensions can throw on those, and a throw here would escape this catch
    // and turn a handled rate-limit failure back into an unhandled 500.
    const cause =
      err instanceof Error ? (err.cause as { message?: unknown } | undefined)?.message : undefined
    try {
      logger.error('Invite rate limit check failed', undefined, {
        tenantId,
        cause: cause ?? 'unknown',
      })
    } catch {
      // Logging must never be able to change the response - see the send catch below.
    }
    return NextResponse.json({ error: 'Rate limit check failed' }, { status: 503 })
  }
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { error: 'Too many invite attempts' },
      { status: 429, headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) } }
    )
  }

  const supabase = await createSupabaseServerClient()

  const eventId = await resolveRequestEventId(supabase, tenantId, requestedEventId)
  if (!eventId) {
    await releaseInviteRateLimit(tenantId, stripE164Plus(phone))
    return NextResponse.json({ error: 'Unknown or ambiguous event' }, { status: 400 })
  }

  const tokenExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()

  // Officials in one tenant may share a name but not a phone number — the phone is
  // what invite confirmation binds against (0017/0018). Checked here as well as by the
  // partial unique index from 0020 so the rule still holds if a database is behind on
  // migrations; the index is what makes it race-proof, handled below.
  const { data: duplicate, error: duplicateError } = await supabase
    .from('officials')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('phone', phone)
    .neq('invite_status', 'removed')
    .limit(1)
    .maybeSingle()

  // A failed check is not "no duplicate", but it must not fail the invite
  // either: the partial unique index from 0020 is the race-proof guarantee and
  // still turns a real duplicate into the 409 below. So log and continue —
  // this read going dark would otherwise be invisible until the index started
  // catching everything.
  if (duplicateError) {
    logQueryError(duplicateError, {
      op: 'POST /api/officials',
      table: 'officials',
      kind: 'select',
      tenantId,
      extra: { check: 'duplicate_phone_precheck' },
    })
  }

  if (duplicate) {
    await releaseInviteRateLimit(tenantId, stripE164Plus(phone))
    return NextResponse.json(
      { error: 'An official with this phone number already exists', code: 'duplicate_phone' },
      { status: 409 }
    )
  }

  // auth.admin.* has no RLS-based equivalent — stays on the service client
  // (row #15 in docs/security/service-role-audit.md).
  const service = createSupabaseServiceClient()

  // The auth.users row is created here, at invite time, rather than lazily via
  // signInWithOtp's default shouldCreateUser:true when the invitee later logs in.
  // That lets "Allow new users to sign up" stay disabled in Supabase Auth settings —
  // otherwise any phone number could self-register just by requesting an OTP.
  const { data: created, error: createUserError } = await service.auth.admin.createUser({
    phone,
    phone_confirm: true,
  })

  let officialUserId: string
  if (createUserError) {
    // phone_exists: the number already has an auth.users row (e.g. official at another
    // tenant, or a tenant admin). Reuse that account rather than failing the invite.
    if (createUserError.code === 'phone_exists') {
      const { data: existingUserId, error: lookupError } = await service.rpc(
        'get_user_id_by_phone',
        { p_phone: phone }
      )
      if (lookupError || !existingUserId) {
        logQueryError(lookupError, {
          op: 'POST /api/officials',
          table: 'get_user_id_by_phone',
          kind: 'rpc',
          tenantId,
          // phone_exists said the auth row is there, so an empty result is a
          // real inconsistency rather than an ordinary miss.
          extra: { reason: lookupError ? 'rpc_error' : 'no_user_for_existing_phone' },
        })
        await releaseInviteRateLimit(tenantId, stripE164Plus(phone))
        return NextResponse.json({ error: 'Failed to create official' }, { status: 500 })
      }
      officialUserId = existingUserId
    } else {
      logQueryError(createUserError, {
        op: 'POST /api/officials',
        table: 'auth.users',
        kind: 'insert',
        tenantId,
      })
      await releaseInviteRateLimit(tenantId, stripE164Plus(phone))
      return NextResponse.json({ error: 'Failed to create official' }, { status: 500 })
    }
  } else {
    officialUserId = created.user.id
  }

  // N23: the official and their membership in this event, in one
  // transaction (REL-01) — see migration 20261028141228.
  const { data: inserted, error } = await supabase.rpc('create_official_in_event', {
    p_tenant_id: tenantId,
    p_event_id: eventId,
    p_user_id: officialUserId,
    p_name: name,
    p_phone: phone,
    p_invite_token_expires_at: tokenExpiresAt,
  })
  const official = inserted as unknown as Official | null

  // Two concurrent requests can both pass the check above; the unique index is the
  // real guarantee, so translate its violation into the same 409 rather than a 500.
  if (error?.code === '23505') {
    // Only clean up the auth user if we just created it — not if it was an existing
    // account we reused (phone_exists branch above), which must survive this request.
    if (!createUserError) await service.auth.admin.deleteUser(officialUserId)
    await releaseInviteRateLimit(tenantId, stripE164Plus(phone))
    return NextResponse.json(
      { error: 'An official with this phone number already exists', code: 'duplicate_phone' },
      { status: 409 }
    )
  }

  if (error || !official) {
    // pgCode only, no message/details: this insert carries `phone`, and a
    // constraint violation on it quotes the value back in `details` — the same
    // reason the Twilio catch below logs the numeric code alone. The 23505 case
    // is already handled above, so anything reaching here is unexpected.
    logQueryError(
      { code: error?.code ?? 'none' },
      {
        op: 'POST /api/officials',
        table: 'officials',
        kind: 'insert',
        tenantId,
        extra: { reason: error ? 'insert_error' : 'no_row_returned' },
      }
    )
    if (!createUserError) await service.auth.admin.deleteUser(officialUserId)
    await releaseInviteRateLimit(tenantId, stripE164Plus(phone))
    return NextResponse.json({ error: 'Failed to create official' }, { status: 500 })
  }

  await logAuditEvent({
    tenantId,
    actorUserId: auth.user.id,
    // requireTenantAdmin only ever returns 'system_admin' | 'tenant_admin',
    // though its type is the broader shared TenantRole.
    actorRole: auth.role as AuditActorRole,
    action: 'official_invited',
    targetType: 'official',
    targetId: official.id,
    detail: { phoneLast4: phone.slice(-4) },
  })

  // PERF-06 / F-PERF-04 Phase 3: the row is already committed at this point
  // (see the comment on the SMS try/catch below) — the dashboard's cached
  // invited-officials count is stale from here regardless of whether the SMS
  // send below succeeds. { expire: 0 } (immediate), not the docs' recommended
  // profile="max": updateTag isn't available — this is a Route Handler, not a
  // Server Action.
  revalidateTag(adminDashboardCacheTag(tenantId), { expire: 0 })

  // `tier` for the N24 spending cap below; `name` for the SMS copy;
  // `sms_sender_id` (with `tier`) for N13's sender.
  const { data: tenant, error: tenantError } = await supabase
    .from('tenants')
    .select('name, tier, sms_sender_id')
    .eq('id', tenantId)
    .single()

  // Cosmetic only — the SMS falls back to 'an event' — so this must not fail
  // the invite. Logged because a tenant row that cannot be read is a signal
  // even when the copy degrades gracefully.
  if (tenantError) {
    logQueryError(tenantError, {
      op: 'POST /api/officials',
      table: 'tenants',
      kind: 'select',
      tenantId,
      extra: { usage: 'invite_sms_copy' },
    })
  }

  // B9: null when NEXT_PUBLIC_APP_URL is unset or not https. Unlike the resend
  // route, this one cannot refuse the request — the official row is already
  // committed above — so the bad origin is handled below alongside the cap,
  // as a send that does not happen rather than a create that fails.
  const inviteUrl = buildAppLink(`/invite/${official.invite_token}`)

  // Segment budget, re-measured against prod 2026-10-26 (B11). The fixed
  // English copy is 61 GSM-7 characters and `/invite/<uuid>` another 44, so
  // with an 11-character tenant name 44 are left for the origin and the
  // official's name before this tips from one 160-character segment into two.
  //
  // Prod runs the custom domain https://app.viadalevent.se (26), which leaves
  // roughly 17-18 characters for the NAME: "Anna Svensson" is one segment,
  // "Anna-Karin Johansson" is two. A thin margin, not a hard ceiling.
  //
  // THE EARLIER VERSION OF THIS COMMENT WAS WRONG and is corrected here. It
  // said every prod invite is two segments regardless of wording, on the
  // assumption that prod serves the 87-character default Azure Container Apps
  // hostname. That stopped being true when the custom domain landed on
  // 2026-10-22, and the one real invite sent in prod since (2026-10-24) is
  // recorded in sms_usage as segments=1 — Twilio's own count via N11, not a
  // calculation. Do not treat two segments as the floor.
  //
  // Shortening the copy barely moves this; shortening the invite URL would
  // end it (the uuid is 36 of the path's 44 characters), and is its own change
  // with migration and token-collision implications. See B11.
  //
  // Pinned to English, not the inviting admin's language (N19, decided by
  // Peter 2026-10-16). This reverses #219, which followed the admin on the
  // reasoning that a Swedish-speaking admin invites Swedish-speaking
  // officials. The argument for pinning was that the recipient has no
  // language of their own yet either way, and the landing page this links to
  // offers both languages, so the invitee picks their own one tap later.
  //
  // ONE OF THE ORIGINAL REASONS WAS WRONG (corrected 2026-10-22). This comment
  // also claimed Swedish copy forces the message from GSM-7 to UCS-2 and
  // doubles the cost. It does not: å, ä and ö are in the GSM-7 alphabet. The
  // current Swedish body measures 144 characters against the same 160-character
  // limit as the English one — a single segment either way.
  //
  // So the cost argument for pinning does not hold, and only the
  // recipient-has-no-language-yet argument remains. Worth re-raising with
  // Peter: the decision may still be right, but it should rest on a true
  // premise. What WOULD force UCS-2 is typographic punctuation (–, ’, ”, …),
  // in either language.
  const t = await getServerTranslation('en', 'auth')
  const smsBody = t('confirmation.inviteSms.body', {
    name,
    tenant: tenant?.name ?? t('confirmation.inviteSms.fallbackTenant'),
    url: inviteUrl ?? '',
  })

  // N24: the tenant's monthly SMS spend cap.
  //
  // Checked before the send, and handled with a branch rather than by throwing
  // into the catch below: a capped send is NOT a failed send. It never reached
  // Twilio, so it must not be recorded as a failed message — that would make a
  // blocked tenant's usage keep growing against its own cap — and it must not
  // be logged as a Twilio fault.
  //
  // An unreadable usage table allows the send; see cap.ts on failing open.
  const capStatus = await readSmsCapStatus({
    service,
    tenantId,
    tier: tenant?.tier ?? '',
    op: 'POST /api/officials',
  })

  // The row is already committed at this point. A failed send must not be reported as a
  // failed create, or the admin retries and we accumulate duplicate invited officials.
  // The row stays `invited`, which is exactly the state the resend endpoint accepts —
  // so a capped invite can simply be resent once the month rolls over.
  let smsSent = true

  if (!inviteUrl) {
    // No link, no send: an SMS reading "...Confirm within 7 days:
    // undefined/invite/<uuid>" costs a segment and can never be acted on, and
    // nothing downstream would report a problem — Twilio and sms_usage would
    // both record a successful send.
    //
    // Ordered before the cap check because this is the more fundamental fault
    // and the one worth seeing in the logs; a capped tenant with a broken
    // origin has two problems, and this is the one a rebuild fixes.
    smsSent = false
    await releaseInviteRateLimit(tenantId, stripE164Plus(phone))
    try {
      logger.error('Invite SMS skipped: NEXT_PUBLIC_APP_URL is unset or not https', undefined, {
        officialId: official.id,
      })
    } catch {
      // Logging must never be able to change the response — see the send catch below.
    }
  } else if (capStatus?.exceeded) {
    smsSent = false
    // The invite never went out, so the rate-limit slot it reserved is released,
    // same as the Twilio-failure path below.
    await releaseInviteRateLimit(tenantId, stripE164Plus(phone))
    logger.warn(
      `Invite SMS blocked by N24 monthly cap: tenant=${tenantId} ` +
        `spent=${capStatus.spentAmount} cap=${capStatus.capAmount}` +
        (capStatus.usingFallbackRate
          ? ' (built-in per-segment rate, SMS_COST_PER_SEGMENT unset)'
          : '')
    )
  } else {
    // The client is constructed inside the try on purpose: twilio() throws synchronously
    // when TWILIO_ACCOUNT_SID is set to a non-AC value, so building it outside would
    // escape this handler entirely and still surface as a 500.
    try {
      const client = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN)
      const message = await client.messages.create({
        body: smsBody,
        from: resolveSmsSender(tenant, process.env.TWILIO_PHONE_NUMBER!),
        to: toTwilioE164(phone),
      })
      await recordSmsUsage({
        service,
        tenantId,
        kind: 'invite',
        message,
        status: 'sent',
        op: 'POST /api/officials',
      })
    } catch (err) {
      smsSent = false
      await recordSmsUsage({
        service,
        tenantId,
        kind: 'invite',
        message: null,
        status: 'failed',
        op: 'POST /api/officials',
      })
      await releaseInviteRateLimit(tenantId, stripE164Plus(phone))
      // Log the DB-generated id and Twilio's numeric code only — never the raw error,
      // which can echo the submitted phone number back into the logs.
      //
      // One pre-formatted string, and never an undefined argument: console patching by
      // editor extensions can throw on those, and a throw here would escape this catch
      // and turn a handled SMS failure back into a 500.
      const code = (err as { code?: unknown } | null)?.code
      try {
        logger.error('Invite SMS failed', undefined, {
          officialId: official.id,
          twilioCode: code ?? 'none',
        })
      } catch {
        // A throw here would escape the outer catch and turn a handled SMS failure back
        // into a 500. Editor extensions that patch console can throw; logging must never
        // be able to change the response.
      }
    }
  }

  const {
    invite_token: _inviteToken,
    invite_token_expires_at: _inviteTokenExpiresAt,
    ...officialForClient
  } = official

  return NextResponse.json({ official: officialForClient, smsSent })
}
