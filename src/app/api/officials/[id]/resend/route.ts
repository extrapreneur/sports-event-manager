import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import { createSupabaseServerClient, createSupabaseServiceClient } from '@/lib/supabase/server'
import { requireTenantAdmin } from '@/lib/auth/tenant'
import { stripE164Plus, toTwilioE164 } from '@/lib/phone'
import { logger } from '@/lib/logger'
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
import { buildAppLink, hasUsableAppOrigin } from '@/lib/sms/app-link'

const resendSchema = z.object({
  tenantId: z.guid(),
})

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const json = await request.json()

  const parsed = resendSchema.safeParse(json)
  if (!parsed.success) {
    return NextResponse.json({ error: z.flattenError(parsed.error) }, { status: 400 })
  }

  const auth = await requireTenantAdmin(parsed.data.tenantId)
  if ('error' in auth) return auth.error

  const supabase = await createSupabaseServerClient()

  const { data: official, error: officialError } = await supabase
    .from('officials')
    .select('id, name, phone, invite_status')
    .eq('id', id)
    .eq('tenant_id', parsed.data.tenantId)
    .single()

  if (!official) {
    // A failed read and a genuinely absent official both produced this 404.
    // PGRST116 is `.single()` matching no row — the real not-found — so
    // anything else here is a query failure wearing a 404.
    if (officialError && officialError.code !== 'PGRST116') {
      logQueryError(officialError, {
        op: 'POST /api/officials/[id]/resend',
        table: 'officials',
        kind: 'select',
        tenantId: parsed.data.tenantId,
        extra: { officialId: id },
      })
    }
    return NextResponse.json({ error: 'Official not found' }, { status: 404 })
  }

  // Canonicalized once so it matches the key create used (route.ts) — the rate-limit
  // key is a plain string with no normalization of its own (see rate-limit.ts).
  const rateLimitPhone = stripE164Plus(official.phone)

  if (official.invite_status !== 'invited') {
    return NextResponse.json(
      { error: 'Can only resend invite to invited officials' },
      { status: 400 }
    )
  }

  // Both SMS configuration faults are checked here, before the token rotation below, and
  // both answer 500 rather than the 502 the send itself returns: a missing sender number
  // or a malformed TWILIO_ACCOUNT_SID is our own deployment being wrong, not Twilio
  // rejecting the message. The distinction is not cosmetic. 502 reads as transient and
  // invites the admin to retry, but these two faults are total and permanent, and every
  // retry rotates the invite token again - burning the official's still-valid link over
  // and over while no SMS can possibly go out. Failing here leaves the existing link
  // intact and tells the operator this needs escalation, not another click.
  const fromNumber = process.env.TWILIO_PHONE_NUMBER
  if (!fromNumber) {
    try {
      logger.error('Invite SMS resend blocked: TWILIO_PHONE_NUMBER is not set')
    } catch {
      // Logging must never be able to change the response - see the send catch below.
    }
    return NextResponse.json({ error: 'SMS is not configured' }, { status: 500 })
  }

  // twilio() throws synchronously when TWILIO_ACCOUNT_SID is unset or does not start with
  // 'AC'. It is constructed here, outside the send try, precisely so that throw can still
  // be told apart from a provider rejection instead of being folded into the 502.
  let client: ReturnType<typeof twilio>
  try {
    client = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN)
  } catch {
    // The caught error is never logged: the Twilio constructor quotes the offending
    // credential back in its own message.
    try {
      logger.error('Invite SMS resend blocked: Twilio client could not be constructed')
    } catch {
      // Logging must never be able to change the response - see the send catch below.
    }
    return NextResponse.json({ error: 'SMS is not configured' }, { status: 500 })
  }

  // The third configuration fault checked before the rotation, and for exactly the
  // reason given above: NEXT_PUBLIC_APP_URL is what the invite link is built from, so
  // a missing or non-https origin produces an SMS reading
  // "...Confirm within 7 days: undefined/invite/<uuid>" — already paid for, impossible
  // to act on. Worse here than on the create route, because the rotation below has by
  // then revoked the official's previous link to replace it with a dead one.
  //
  // Not a 502 for the same reason as the two above: this is our deployment being wrong,
  // and it is permanent. NEXT_PUBLIC_* is inlined at BUILD time, so no runtime
  // configuration change can fix it — only a rebuild — and every retry would burn
  // another token for a send that cannot work.
  if (!hasUsableAppOrigin()) {
    try {
      logger.error('Invite SMS resend blocked: NEXT_PUBLIC_APP_URL is unset or not https')
    } catch {
      // Logging must never be able to change the response - see the send catch below.
    }
    return NextResponse.json({ error: 'SMS is not configured' }, { status: 500 })
  }

  let rateLimit: RateLimitResult
  try {
    rateLimit = await checkInviteRateLimit(parsed.data.tenantId, rateLimitPhone, auth.user.id)
  } catch (err) {
    // Log the DB-generated id and the underlying DB error message only — never the raw
    // phone number, which the rate limit keys embed.
    //
    // One pre-formatted string, and never an undefined argument: console patching by
    // editor extensions can throw on those, and a throw here would escape this catch
    // and turn a handled rate-limit failure back into an unhandled 500.
    const cause =
      err instanceof Error ? (err.cause as { message?: unknown } | undefined)?.message : undefined
    try {
      logger.error('Invite rate limit check failed', undefined, {
        officialId: official.id,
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

  // Read BEFORE the token is rotated, because the N24 cap check below depends
  // on it and must run before the rotation — see why there. `name` (the SMS
  // copy) and `sms_sender_id` (N13's sender) are only needed later, but
  // reading them here keeps it to one query.
  const { data: tenant, error: tenantError } = await supabase
    .from('tenants')
    .select('name, tier, sms_sender_id')
    .eq('id', parsed.data.tenantId)
    .single()

  // Cosmetic for the copy (the SMS falls back to 'an event') and fail-open for
  // the cap, so this must not fail the resend on its own.
  if (tenantError) {
    logQueryError(tenantError, {
      op: 'POST /api/officials/[id]/resend',
      table: 'tenants',
      kind: 'select',
      tenantId: parsed.data.tenantId,
      extra: { usage: 'invite_sms_copy_and_sms_cap_tier' },
    })
  }

  // N24: the monthly SMS spend cap, checked BEFORE the token is rotated.
  //
  // Position matters more here than anywhere else the cap is enforced. The
  // rotation below deliberately kills the previous invite link, and that
  // cannot be undone. Blocking after it would leave the official with a dead
  // link and no replacement — strictly worse than if the admin had never
  // pressed resend. Checked here, a capped resend changes nothing at all: the
  // existing link keeps working until the month rolls over.
  const capStatus = await readSmsCapStatus({
    service: createSupabaseServiceClient(),
    tenantId: parsed.data.tenantId,
    tier: tenant?.tier ?? '',
    op: 'POST /api/officials/[id]/resend',
  })

  if (capStatus?.exceeded) {
    // 429, not 502: nothing failed. The send was refused on purpose, and the
    // condition clears on its own at the start of next month — which is what
    // 429 means and 502 does not.
    await releaseInviteRateLimit(parsed.data.tenantId, rateLimitPhone)
    logger.warn(
      `Invite resend blocked by N24 monthly cap: tenant=${parsed.data.tenantId} ` +
        `spent=${capStatus.spentAmount} cap=${capStatus.capAmount}` +
        (capStatus.usingFallbackRate
          ? ' (built-in per-segment rate, SMS_COST_PER_SEGMENT unset)'
          : '')
    )
    return NextResponse.json({ error: 'Monthly SMS limit reached' }, { status: 429 })
  }

  // Regenerate the token as well as the expiry, so the old link is genuinely revoked
  // rather than extended: resend is the only tool an admin has when a link has gone to
  // the wrong number or leaked, and reusing the token would hand that URL another seven
  // days instead of retiring it. Scoped to tenant_id as well as id — the id is a
  // server-side PK and the select above already verified the tenant, but every other
  // write in this codebase carries both, and a single unscoped filter is what an
  // audit has to stop and reason about.
  const tokenExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
  const { data: updated, error: updateError } = await supabase
    .from('officials')
    .update({ invite_token: randomUUID(), invite_token_expires_at: tokenExpiresAt })
    .eq('id', id)
    .eq('tenant_id', parsed.data.tenantId)
    .select('invite_token')
    .single()

  if (!updated?.invite_token) {
    // Worth logging loudly: this is the destructive edge described above. If
    // the rotation half-applied, the admin's old link may already be dead
    // while they only see 'Failed to refresh invite token'.
    logQueryError(updateError, {
      op: 'POST /api/officials/[id]/resend',
      table: 'officials',
      kind: 'update',
      tenantId: parsed.data.tenantId,
      extra: { officialId: id, reason: updateError ? 'update_error' : 'no_row_returned' },
    })
    await releaseInviteRateLimit(parsed.data.tenantId, rateLimitPhone)
    return NextResponse.json({ error: 'Failed to refresh invite token' }, { status: 500 })
  }

  // Non-null: the same origin was validated before the rotation above, and nothing
  // between here and there can change an inlined build-time constant.
  const inviteUrl = buildAppLink(`/invite/${updated.invite_token}`)!

  // Same language rule as the create route: pinned to English rather than
  // following the admin (N19). See the comment there for why.
  const t = await getServerTranslation('en', 'auth')
  const smsBody = t('confirmation.inviteSms.body', {
    name: official.name,
    tenant: tenant?.name ?? t('confirmation.inviteSms.fallbackTenant'),
    url: inviteUrl,
  })

  // The token above has already been regenerated and the old link revoked - that cannot
  // be rolled back here even if the send below fails, because the whole point of the
  // rotation is that the old token is gone. A failed send is therefore destructive rather
  // than a no-op: if the previous invite had been delivered and the official had not yet
  // clicked it, that working link is now dead and no replacement reached them, leaving the
  // official worse off than if the admin had never pressed resend at all. Returning an
  // error status (rather than a 200) is what surfaces the officials.resendError toast,
  // which is where that consequence is spelled out - resending is the only recovery, and
  // only once the send itself starts working.
  //
  // Only the send is inside this try. The client and the sender number were resolved
  // above, so nothing that reaches the catch below is a fault of our own configuration.
  try {
    const message = await client.messages.create({
      body: smsBody,
      from: resolveSmsSender(tenant, fromNumber),
      to: toTwilioE164(official.phone),
    })
    // N11 usage accounting. sms_usage is revoked from `authenticated`, so this
    // needs the service client even though the rest of the route is RLS-scoped
    // — the tenant was already authorised by requireTenantAdmin above.
    await recordSmsUsage({
      service: createSupabaseServiceClient(),
      tenantId: parsed.data.tenantId,
      kind: 'invite_resend',
      message,
      status: 'sent',
      op: 'POST /api/officials/[id]/resend',
    })
  } catch (err) {
    await recordSmsUsage({
      service: createSupabaseServiceClient(),
      tenantId: parsed.data.tenantId,
      kind: 'invite_resend',
      message: null,
      status: 'failed',
      op: 'POST /api/officials/[id]/resend',
    })
    // Log the DB-generated id and Twilio's numeric code only - never the raw error,
    // which can echo the submitted phone number back into the logs.
    //
    // One pre-formatted string, and never an undefined argument: console patching by
    // editor extensions can throw on those, and a throw here would escape this catch
    // and turn a handled SMS failure into an unhandled 500.
    const code = (err as { code?: unknown } | null)?.code
    try {
      logger.error('Invite SMS resend failed', undefined, {
        officialId: official.id,
        twilioCode: code ?? 'none',
      })
    } catch {
      // A throw here would escape the outer catch. Logging must never be able to
      // change the response.
    }

    // Unlike create, a failed resend carries no duplicate-row hazard: retrying just
    // regenerates the token again and tries the send again. So this returns an error
    // status instead of the create route's 200-with-flag. 502 is accurate here and only
    // here: everything still reaching this catch is a rejection from Twilio, because the
    // two configuration faults that used to land in it - a non-AC account SID and an
    // unset sender number - are now answered with a 500 before the token is touched.
    await releaseInviteRateLimit(parsed.data.tenantId, rateLimitPhone)
    return NextResponse.json({ error: 'Failed to send invite SMS' }, { status: 502 })
  }

  return NextResponse.json({ ok: true })
}
