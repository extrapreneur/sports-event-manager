import { NextRequest, NextResponse } from 'next/server'
import twilio from 'twilio'
import { createSupabaseServiceClient } from '@/lib/supabase/server'
import { toTwilioE164 } from '@/lib/phone'
import { logger } from '@/lib/logger'
import { logQueryError } from '@/lib/db/query-error'
import { recordSmsUsage } from '@/lib/sms/usage'
import { resolveSmsSender } from '@/lib/sms/sender'
import { removeExpiredAvatars } from '@/lib/gdpr/avatar-cleanup'
import { removeExpiredFeedback } from '@/lib/gdpr/feedback-cleanup'
import { checkBackupFreshness } from '@/lib/backup/check-freshness'
import { hasBearerSecret } from '@/lib/auth/bearer-secret'

// SEC-09: triggered daily by the gdpr-warning-sms-trigger pg_cron job (migration
// 0029) via pg_net. Sends the 23-month inactivity warning SMS to officials and
// participants, and marks them so the same warning isn't re-sent every day.
// Never called directly by a browser — CRON_SECRET is the only guard, so an
// unset/mismatched secret must fail closed (401), not "no auth configured, proceed".
//
// B18: the same daily tick also removes the profile photos of everyone due for
// anonymization (src/lib/gdpr/avatar-cleanup.ts). It runs first, before any
// SMS configuration check, so a Twilio problem cannot keep a photo past the
// retention limit. Its failures are logged and retried on the next tick; they
// never stop the warnings.
//
// N80: likewise, the same tick deletes the feedback (rows and images) of
// everyone inactive for 24+ months (src/lib/gdpr/feedback-cleanup.ts). Same
// placement and failure handling as the photos, for the same reason.
//
// N46: the same tick also checks that the weekly prod backup is still landing
// (src/lib/backup/check-freshness.ts). It has nothing to do with GDPR — it is
// here because this is the app's one daily job, and a second pg_cron job and
// route for one HTTP call would be more to keep running, not less. Like the
// avatars it runs before the SMS checks and never throws, so neither concern
// can block the other.
export async function POST(request: NextRequest) {
  if (!hasBearerSecret(request.headers.get('Authorization'), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const avatars = await removeExpiredAvatars(createSupabaseServiceClient())
  const feedback = await removeExpiredFeedback(createSupabaseServiceClient())
  const backup = await checkBackupFreshness()

  const fromNumber = process.env.TWILIO_PHONE_NUMBER
  if (!fromNumber) {
    logger.error('GDPR warning SMS blocked: TWILIO_PHONE_NUMBER is not set')
    return NextResponse.json({ error: 'SMS is not configured' }, { status: 500 })
  }

  let client: ReturnType<typeof twilio>
  try {
    client = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN)
  } catch (err) {
    logger.error('GDPR warning SMS blocked: Twilio client could not be constructed', err)
    return NextResponse.json({ error: 'SMS is not configured' }, { status: 500 })
  }

  const service = createSupabaseServiceClient()

  // Candidates: not already anonymized (user_id still set), not opted out of SMS,
  // and not already warned. Inactivity itself (last_sign_in_at) lives on auth.users,
  // so it's checked per-row below via get_last_sign_in_at rather than in this query.
  const [
    { data: officials, error: officialsError },
    { data: participants, error: participantsError },
  ] = await Promise.all([
    service
      .from('officials')
      .select('id, tenant_id, name, phone, user_id, sms_opt_out')
      .not('user_id', 'is', null)
      .is('gdpr_warning_sent_at', null)
      .eq('sms_opt_out', false),
    // participants.phone is nullable since migration 20261026084206 (N21) —
    // a participant imported from Race Results has no number. There is
    // nowhere to send a warning for such a row, so it is excluded here
    // rather than failing mid-loop. (`user_id is not null` already excludes
    // every imported row today, since participant login does not exist yet;
    // this filter is what keeps that true once it does.)
    service
      .from('participants')
      .select('id, tenant_id, name, phone, user_id, sms_opt_out')
      .not('user_id', 'is', null)
      .not('phone', 'is', null)
      .is('gdpr_warning_sent_at', null)
      .eq('sms_opt_out', false),
  ])

  // Fail the tick rather than proceed with one cohort missing. `if (!rows)
  // continue` below treats a failed read exactly like "nobody is due", so a
  // broken read here would silently stop GDPR warnings going out — and
  // because pg_cron just gets its 200, nothing would ever say so. Warnings
  // are time-based, so the next tick picks up whoever was due.
  if (officialsError || participantsError) {
    logQueryError(officialsError ?? participantsError, {
      op: 'GET /api/cron/gdpr-warning',
      table: officialsError ? 'officials' : 'participants',
      kind: 'select',
      extra: { stage: 'candidate_cohort' },
    })
    return NextResponse.json({ error: 'Failed to read warning candidates' }, { status: 500 })
  }

  // N13: each warning goes out from its own tenant's sender. One read for
  // every tenant in the cohorts rather than one per person.
  //
  // Logged, not fatal: a sender that cannot be resolved falls back to the
  // platform number, and a GDPR warning from the wrong sender is far better
  // than one that never goes out.
  const tenantIds = [
    ...new Set([...(officials ?? []), ...(participants ?? [])].map((row) => row.tenant_id)),
  ]
  const tenantById = new Map<string, { tier: string; sms_sender_id: string | null }>()

  if (tenantIds.length > 0) {
    const { data: tenantRows, error: tenantsError } = await service
      .from('tenants')
      .select('id, tier, sms_sender_id')
      .in('id', tenantIds)

    if (tenantsError) {
      logQueryError(tenantsError, {
        op: 'GET /api/cron/gdpr-warning',
        table: 'tenants',
        kind: 'select',
        extra: { usage: 'sms_sender', consequence: 'platform_sender_used' },
      })
    }

    for (const tenant of tenantRows ?? []) tenantById.set(tenant.id, tenant)
  }

  const warningCutoff = Date.now() - 23 * 30 * 24 * 60 * 60 * 1000

  let sent = 0
  let failed = 0
  // Warned successfully but not marked as warned — these will be warned again
  // next tick. Surfaced in the response so a run is not reported as clean.
  let unmarked = 0

  for (const table of ['officials', 'participants'] as const) {
    const rows = table === 'officials' ? officials : participants
    if (!rows) continue

    for (const row of rows) {
      const { data: lastSignInAt, error: lastSignInError } = await service.rpc(
        'get_last_sign_in_at',
        { p_user_id: row.user_id as string }
      )
      // Skipping is the right action either way — never warn someone whose
      // activity we could not establish — but a failing RPC would otherwise
      // look exactly like a cohort nobody in is due yet.
      if (lastSignInError) {
        logQueryError(lastSignInError, {
          op: 'GET /api/cron/gdpr-warning',
          table: 'get_last_sign_in_at',
          kind: 'rpc',
          tenantId: row.tenant_id,
          extra: { table, rowId: row.id },
        })
        continue
      }
      if (!lastSignInAt || new Date(lastSignInAt).getTime() > warningCutoff) continue

      // participants.phone is nullable since N21 and the query above filters
      // nulls out, so this is unreachable today. It is a `continue` rather
      // than a non-null assertion because the alternative — asserting — would
      // turn a dropped filter into a thrown TypeError mid-tick, which aborts
      // the whole cohort and leaves everyone after this row unwarned.
      if (row.phone === null) continue

      try {
        const message = await client.messages.create({
          body: `Hi ${row.name}, you haven't logged in for a while. If you don't log in again, your account will be automatically removed in about a month.`,
          from: resolveSmsSender(tenantById.get(row.tenant_id), fromNumber),
          to: toTwilioE164(row.phone),
        })
        await recordSmsUsage({
          service,
          tenantId: row.tenant_id,
          kind: 'gdpr_warning',
          message,
          status: 'sent',
          op: 'GET /api/cron/gdpr-warning',
        })
        sent += 1
      } catch (err) {
        failed += 1
        await recordSmsUsage({
          service,
          tenantId: row.tenant_id,
          kind: 'gdpr_warning',
          message: null,
          status: 'failed',
          op: 'GET /api/cron/gdpr-warning',
        })
        // Log the DB-generated id and Twilio's numeric code only — never the raw
        // error, which can echo the phone number back into the logs.
        const code = (err as { code?: unknown } | null)?.code
        logger.error(`GDPR warning SMS failed for ${table} ${row.id}`, undefined, {
          twilioCode: code ?? 'none',
        })
        continue
      }

      // The SMS has already gone out. This write is what stops it going out
      // again: the candidate query filters on `gdpr_warning_sent_at is null`,
      // so a silent failure here means the same person is warned again on
      // every tick until it starts working. Cannot be rolled back (the
      // message is sent), so log and count it rather than failing the tick.
      const { error: markError } = await service
        .from(table)
        .update({ gdpr_warning_sent_at: new Date().toISOString() })
        .eq('id', row.id)
        .eq('tenant_id', row.tenant_id)

      if (markError) {
        unmarked += 1
        logQueryError(markError, {
          op: 'GET /api/cron/gdpr-warning',
          table,
          kind: 'update',
          tenantId: row.tenant_id,
          extra: { rowId: row.id, consequence: 'warning_will_resend_next_tick' },
        })
      }
    }
  }

  return NextResponse.json({ ok: true, sent, failed, unmarked, avatars, feedback, backup })
}
