import { NextRequest, NextResponse } from 'next/server'
import { revalidateTag } from 'next/cache'
import { createSupabaseServerClient, createSupabaseServiceClient } from '@/lib/supabase/server'
import { logAuthEvent } from '@/lib/audit/log-auth-event'
import { officialHomeCacheTag, adminDashboardCacheTag } from '@/lib/cache/tags'
import { z } from 'zod'
import { logQueryError } from '@/lib/db/query-error'
import { locales } from '@/lib/i18n/config'
import { sendAvailabilityConfirmSms } from '@/lib/sms/availability-confirm'
import { iceContactInputSchema, isIceContactEmpty, normalizeIceContact } from '@/lib/ice-contact'

const confirmSchema = z.object({
  token: z.guid(),
  name: z.string().min(1),
  privacyAccepted: z.literal(true),
  // The language the invitee read the invite page in. Optional: an older
  // client that does not send it still confirms, and that user simply has no
  // stored preference yet.
  language: z.enum(locales).optional(),
  // N37: the optional ICE contact entered on the invite form. Absent from an
  // older client, and from anyone who left all three fields empty.
  ice: iceContactInputSchema.optional(),
})

export async function POST(request: NextRequest) {
  const json = await request.json()
  const parsed = confirmSchema.safeParse(json)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }

  const { token, name, privacyAccepted, language } = parsed.data

  // Validated before anything is confirmed, so a bad ICE phone is something
  // the invitee can still correct on the form rather than a contact that is
  // silently dropped after their invite has gone through. The form checks the
  // same thing first; this is the server's own copy of that rule.
  const ice = parsed.data.ice ? normalizeIceContact(parsed.data.ice) : null
  if (ice && !ice.ok) {
    return NextResponse.json(
      { error: 'Invalid ICE phone number', code: 'invalid_ice_phone' },
      { status: 400 }
    )
  }

  // User must be authenticated (OTP verified) before we confirm the invite.
  // Accept Bearer token from the Authorization header (set by the invite form
  // immediately after verifyOtp) to avoid relying on cookie propagation timing.
  const supabase = await createSupabaseServerClient()
  const authHeader = request.headers.get('Authorization')
  let user = null
  let authError = null

  if (authHeader?.startsWith('Bearer ')) {
    const bearerToken = authHeader.slice(7)
    const { data, error } = await supabase.auth.getUser(bearerToken)
    user = data.user
    authError = error
  } else {
    const { data, error } = await supabase.auth.getUser()
    user = data.user
    authError = error
  }

  // An expired or malformed token is the ordinary path to the 401 below and is
  // not logged — that is a user with a stale session, not a defect. Anything
  // else (Auth unreachable, a 5xx from GoTrue) would otherwise be
  // indistinguishable from it, and the invitee just sees "Unauthorized".
  if (authError && authError.status !== undefined && authError.status >= 500) {
    logQueryError(authError, {
      op: 'POST /api/officials/confirm',
      table: 'auth.users',
      kind: 'select',
      extra: { via: authHeader?.startsWith('Bearer ') ? 'bearer' : 'cookie' },
    })
  }

  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (!user.phone) {
    return NextResponse.json(
      { error: 'No verified phone on account', code: 'phone_mismatch' },
      { status: 403 }
    )
  }

  const service = await createSupabaseServiceClient()

  // SEC-04: confirm_official_invite (migration 0017) does the phone-match
  // check and the whole read-check-update-upsert atomically in one
  // transaction, so concurrent confirm attempts can't both succeed.
  const { data, error } = await service.rpc('confirm_official_invite', {
    p_token: token,
    p_user_id: user.id,
    p_user_phone: user.phone,
    p_name: name,
    p_privacy_accepted: privacyAccepted,
  })

  if (error) {
    switch (error.message) {
      case 'not_found':
      case 'expired':
        return NextResponse.json(
          { error: 'Invite not found or expired', code: 'not_found' },
          { status: 404 }
        )
      case 'already_confirmed':
        return NextResponse.json(
          { error: 'Invite already confirmed', code: 'already_confirmed' },
          { status: 409 }
        )
      case 'phone_mismatch':
        return NextResponse.json(
          { error: 'Phone number does not match the invitation', code: 'phone_mismatch' },
          { status: 403 }
        )
      case 'privacy_not_accepted':
        return NextResponse.json(
          { error: 'Privacy policy must be accepted', code: 'privacy_not_accepted' },
          { status: 400 }
        )
      default:
        // The named cases above are the RPC's deliberate business-rule
        // signals (migration 0017) and are not defects. Reaching here means
        // something else went wrong — a schema change, an RLS regression, a
        // renamed raise — and this is the branch that used to 500 silently.
        logQueryError(error, {
          op: 'POST /api/officials/confirm',
          table: 'confirm_official_invite',
          kind: 'rpc',
        })
        return NextResponse.json({ error: 'Unexpected error' }, { status: 500 })
    }
  }

  const { tenant_id: tenantId, role_granted: roleGranted } = data as unknown as {
    tenant_id: string
    role_granted: boolean
  }

  // PERF-06 / F-PERF-04 Phase 1: this confirm just flipped invite_status to
  // 'confirmed' and set officials.name — HOME-01's cached read (migration
  // 0050) would otherwise keep serving the stale pre-confirm shape (no name,
  // treated as not-yet-confirmed) for up to the 60s revalidate window.
  // { expire: 0 } (immediate), not the docs' recommended profile="max": this
  // route redirects straight to /home right after, and "max" would still
  // serve the stale pre-confirm shape on that very next load — the opposite
  // of what invalidating here is for. updateTag isn't available — this is a
  // Route Handler, not a Server Action.
  revalidateTag(officialHomeCacheTag(tenantId, user.id), { expire: 0 })

  // PERF-06 / F-PERF-04 Phase 3: this confirm just moved one official from
  // invited to confirmed on the dashboard's officials counts. Same
  // { expire: 0 } / Route-Handler reasoning as the HOME-01 tag above.
  revalidateTag(adminDashboardCacheTag(tenantId), { expire: 0 })

  // SEC-07: only log when the RPC actually inserted a user_roles row.
  // confirm_official_invite's insert is `on conflict do nothing`, so a
  // successful call does not always mean a grant happened (migration 0043).
  // Fire-and-forget, not awaited: logAuthEvent is already fail-safe
  // internally (try/catch, logs via logger.error), so there is nothing
  // useful to await here — awaiting it would couple this route's latency
  // to auth_events' write latency and let a hypothetical future throw
  // inside logAuthEvent turn a successful confirmation into a 500.
  if (roleGranted) {
    void logAuthEvent({
      phone: user.phone,
      event: 'role_granted_via_invite_confirmation',
      actorUserId: user.id,
      tenantId,
      detail: { role: 'official' },
    })
  }

  // Carry the language chosen on the invite page into the user's profile.
  // Without this the invitee reads the whole invite in their own language,
  // then lands on a home screen in the default one — the choice would appear
  // to be forgotten at the exact moment they signed in.
  //
  // After the confirm, not before: user_preferences references auth.users,
  // and this is the first point where the row is certain to exist and the
  // invite is known to be valid. A failure here must not fail the request —
  // the confirmation has already committed, and a missing preference
  // degrades to the default locale rather than breaking the sign-in.
  if (language) {
    const { error: languageError } = await service.from('user_preferences').upsert(
      { user_id: user.id, language, updated_at: new Date().toISOString() },
      {
        onConflict: 'user_id',
      }
    )

    if (languageError) {
      logQueryError(languageError, {
        op: 'POST /api/officials/confirm',
        table: 'user_preferences',
        kind: 'update',
        tenantId,
        extra: { usage: 'invite_language_carryover' },
      })
    }
  }

  // N37: store the ICE contact, under the same rules as the language above —
  // after the confirm, when the auth user is certain to exist, and never
  // failing a confirmation that has already committed. A failure leaves the
  // official without an ICE contact, which they can add on ACCT-01.
  //
  // service_role, not the RLS client: this request is often authenticated by
  // the Bearer token alone, before the session cookie exists, so the cookie
  // client would have no auth.uid() for the own-row policy to match. user.id
  // comes from that verified token, so the row is still the caller's own.
  if (ice?.ok && !isIceContactEmpty(ice.contact)) {
    const { error: iceError } = await service
      .from('user_ice_contacts')
      .upsert(
        { user_id: user.id, ...ice.contact, updated_at: new Date().toISOString() },
        { onConflict: 'user_id' }
      )

    if (iceError) {
      logQueryError(iceError, {
        op: 'POST /api/officials/confirm',
        table: 'user_ice_contacts',
        kind: 'update',
        tenantId,
        extra: { usage: 'invite_ice_contact' },
      })
    }
  }

  const { data: tenant, error: tenantError } = await service
    .from('tenants')
    .select('slug')
    .eq('id', tenantId)
    .maybeSingle()

  // N16: a confirmation SMS whose value is not what it does on arrival — the
  // recipient is signed in and looking at this very page — but that the link
  // sits in their message history afterwards, so they reopen the app from
  // their SMS thread instead of typing a URL.
  //
  // Everything below is best-effort: the confirmation has already committed,
  // so neither a missing slug, an opted-out official nor a dead Twilio may
  // turn a successful confirmation into a failed request.
  await sendAvailabilityConfirmSms({
    service,
    tenantId,
    tenantSlug: tenant?.slug,
    phone: user.phone,
    name,
    op: 'POST /api/officials/confirm',
  })

  // The confirmation itself already committed, so this must not fail the
  // request — but a missing slug drops the caller's post-confirm redirect, so
  // it should not be silent either.
  if (tenantError) {
    logQueryError(tenantError, {
      op: 'POST /api/officials/confirm',
      table: 'tenants',
      kind: 'select',
      tenantId,
      extra: { usage: 'post_confirm_redirect' },
    })
  }

  return NextResponse.json({ ok: true, tenantSlug: tenant?.slug })
}
