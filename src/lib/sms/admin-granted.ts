/**
 * N84 — the SMS a person gets when they are made tenant admin.
 *
 * Before this, granting the role sent nothing: the new admin only found out
 * if whoever granted it told them. Every path that grants the role ends here —
 * createTenant's first admin, SYS-02's add-by-phone and N27's promote — the
 * latter two through grantTenantAdminRole, and only when the role actually
 * changed (a re-grant of an existing admin is a no-op and sends nothing).
 *
 * Decided by Frida 2026-12-07:
 * - Pinned to English, like the invite and the N16 confirmation (N19).
 * - Not gated by the N24 cost cap, like N16: a role grant that silently goes
 *   unannounced because the month's budget is spent is worse than one more
 *   segment. It is still recorded in sms_usage and counts toward the spend.
 * - The tenant's own sender name (N13), and the roster row's sms_opt_out is
 *   honoured, both as for N16.
 */
import twilio from 'twilio'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'
import { recordSmsUsage } from './usage'
import { toTwilioE164 } from '@/lib/phone'
import { logger } from '@/lib/logger'
import { logQueryError } from '@/lib/db/query-error'
import { buildAppLink } from './app-link'
import { resolveSmsSender } from './sender'

export interface AdminGrantedSmsInput {
  name?: string | null
  tenant: string
  url: string
}

/**
 * ensure_admin_roster_row falls back to the phone number as the name when the
 * auth user has none (20260911130436). "Hi 46701234567" reads like an error,
 * so a name that is only digits counts as no name.
 */
function usableName(name: string | null | undefined): string | null {
  const trimmed = name?.trim()
  if (!trimmed || /^\+?\d+$/.test(trimmed)) return null
  return trimmed
}

export function buildAdminGrantedSms(input: AdminGrantedSmsInput): string {
  const name = usableName(input.name)
  const opening = name ? `Hi ${name}, you are` : 'You are'

  // Plain ASCII only, for the same reason as N16: a curly quote or an en dash
  // forces UCS-2 and cuts the segment from 160 characters to 70. "This number"
  // matters: sign-in is SMS OTP, so the number the message arrived on is the
  // whole credential, and saying so saves a "how do I log in?" call.
  return `${opening} now an admin for ${input.tenant}. Sign in with this phone number: ${input.url}`
}

/**
 * The tenant's admin home. A signed-out recipient is sent to /login by the
 * proxy and then on to their role's landing page, so this works whether or
 * not they have signed in before.
 */
export function buildTenantAdminLink(tenantSlug: string): string | null {
  return buildAppLink(`/${tenantSlug}/admin`)
}

/**
 * Best-effort send. The role grant has already committed by the time this
 * runs, so nothing in here may throw: a missing roster row, an opted-out
 * person, a misconfigured origin or a dead Twilio each end in a return, never
 * in a failed grant.
 */
export async function sendAdminGrantedSms({
  service,
  tenantId,
  userId,
  op,
}: {
  service: SupabaseClient<Database>
  tenantId: string
  userId: string
  op: string
}): Promise<void> {
  try {
    // The roster row, not auth.users: grant_tenant_admin and
    // create_tenant_with_defaults both guarantee one (ensure_admin_roster_row),
    // and it is where the name, the phone and the opt-out all live. Same
    // lookup as ensure_admin_roster_row itself — newest non-removed row.
    const { data: official, error } = await service
      .from('officials')
      .select('name, phone, sms_opt_out')
      .eq('tenant_id', tenantId)
      .eq('user_id', userId)
      .neq('invite_status', 'removed')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    if (error) {
      logQueryError(error, {
        op,
        table: 'officials',
        kind: 'select',
        tenantId,
        extra: { usage: 'admin_granted_sms' },
      })
      return
    }

    if (!official) {
      logger.error('Admin granted SMS skipped: no roster row', undefined, { tenantId })
      return
    }

    if (official.sms_opt_out) return

    // The slug is needed for the link, so unlike N16 a failed read cannot fall
    // back to anything: no tenant, no link, no send.
    const { data: tenant, error: tenantError } = await service
      .from('tenants')
      .select('slug, name, tier, sms_sender_id')
      .eq('id', tenantId)
      .maybeSingle()

    if (tenantError || !tenant) {
      if (tenantError) {
        logQueryError(tenantError, {
          op,
          table: 'tenants',
          kind: 'select',
          tenantId,
          extra: { usage: 'admin_granted_sms' },
        })
      }
      return
    }

    const url = buildTenantAdminLink(tenant.slug)
    // A misconfigured origin would otherwise text a link that cannot work and
    // has already cost a segment. See app-link.ts.
    if (!url) {
      logger.error('Admin granted SMS skipped: no usable app URL', undefined, { tenantId })
      return
    }

    const body = buildAdminGrantedSms({ name: official.name, tenant: tenant.name, url })

    try {
      // Constructed inside the try: twilio() throws synchronously on a non-AC
      // account SID.
      const client = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN)
      const message = await client.messages.create({
        body,
        from: resolveSmsSender(tenant, process.env.TWILIO_PHONE_NUMBER!),
        to: toTwilioE164(official.phone),
      })
      await recordSmsUsage({
        service,
        tenantId,
        kind: 'admin_granted',
        message,
        status: 'sent',
        op,
      })
    } catch (err) {
      // Never the raw error — it echoes the phone number.
      logger.error('Admin granted SMS failed', undefined, {
        code: (err as { code?: number }).code,
        tenantId,
      })
      await recordSmsUsage({
        service,
        tenantId,
        kind: 'admin_granted',
        message: null,
        status: 'failed',
        op,
      })
    }
  } catch (err) {
    // The outer guard: anything unexpected above (a client that throws instead
    // of returning { error }) must still not surface into the grant.
    logger.error('Admin granted SMS: unexpected error', err, { tenantId })
  }
}
