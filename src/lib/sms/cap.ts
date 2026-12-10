import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'
import { logQueryError } from '@/lib/db/query-error'
import { yearlySmsAllowance } from '@/lib/tiers/features'
import { isUsingFallbackRate, totalUsage } from './cost'
import { currentSmsPeriod, type SmsPeriod } from './period'

/**
 * Enforcing the per-tenant SMS allowance (N24, changed by N88).
 *
 * N11 measures; this stops. One allowance per tenant, a NUMBER of SMS per
 * subscription year, set by the tenant's tier in `YEARLY_SMS_ALLOWANCE`. Until
 * N88 it was a SEK amount per calendar month; it is now counted in billable
 * segments (one SMS = 160 characters of plain text), which is what customers
 * are sold and what sms_usage records, so no price enters the decision. The
 * year starts on the tenant's anniversary of tenants.sms_period_start
 * (period.ts).
 *
 * WHAT IS AND IS NOT STOPPED
 *
 * Stopped: announcements and invites — traffic a tenant chooses to generate,
 * where "you have reached your limit" is a sentence an admin can act on.
 *
 * Never stopped: login OTP, including participants' claim codes. Blocking it locks everyone out of the app,
 * including the admin who needs to get in to see the warning and do something
 * about it. That decision is also forced by where OTP comes from: Supabase
 * Auth sends it through its own Twilio credentials and we never see the call,
 * so it is neither counted nor blockable here — which is also what Peter
 * decided for N88 (question 3): codes are outside the count. A tenant's count
 * is therefore an UNDERCOUNT of its real Twilio traffic.
 *
 * Never stopped: the GDPR inactivity warning. It is a legal obligation under
 * the retention decision (SEC-09/F-SEC-10), sent once per person before their
 * data is anonymised. A spending limit must not cause us to silently skip a
 * notice someone is entitled to receive — the cost is a handful of messages a
 * month and the alternative is a compliance failure to save small change.
 *
 * FAIL OPEN, DELIBERATELY
 *
 * If the usage query fails, sending proceeds. A tenant that cannot be measured
 * is not a tenant that should go silent: the failure mode of blocking on a
 * database error is an event where nobody can reach the officials, and that is
 * far worse than overshooting a provisional cap by one batch. The error is
 * logged so the gap is visible rather than silent (F-REL-10).
 */

/** Message kinds the cap applies to. */
export type CappedSmsKind = 'invite' | 'invite_resend' | 'announcement'

export interface SmsCapStatus {
  /**
   * Billable segments sent this period — "SMS used". Every recorded kind
   * counts, including the uncapped ones (N84's role-grant SMS and N13's
   * own-sender-name messages, question 4): they are sent on the tenant's
   * behalf, so they use its allowance even though they are never stopped by it.
   */
  used: number
  /** The tier's allowance for the period, in segments. */
  allowance: number
  /** Messages Twilio refused. They cost nothing and do not count, but a
   *  tenant generating hundreds of them has a problem worth seeing. */
  failed: number
  /** Whether the allowance has been reached — at or over, not merely
   *  approaching. */
  exceeded: boolean
  /** used / allowance, clamped to 1. For a usage bar. */
  fraction: number
  /** The subscription year being counted. */
  period: SmsPeriod
  /**
   * `used` in SMS_COST_CURRENCY at the configured per-segment rate. For the
   * system admin only, to reconcile against the Twilio invoice: since N88 no
   * money is shown to a tenant admin, and nothing is decided on it.
   */
  estimatedCost: number
  /** True when estimatedCost rests on the built-in per-segment rate rather
   *  than a configured one; see cost.ts. */
  usingFallbackRate: boolean
}

interface ReadArgs {
  service: SupabaseClient<Database>
  tenantId: string
  tier: string
  /** tenants.sms_period_start. Null when the caller could not read it —
   *  treated like unreadable usage: the cap is not enforced. */
  periodStart: string | null
  op: string
  now?: Date
}

function toStatus(
  rows: { segments: number; status: string }[],
  tier: string,
  period: SmsPeriod
): SmsCapStatus {
  const totals = totalUsage(rows)
  const allowance = yearlySmsAllowance(tier)

  return {
    used: totals.segments,
    allowance,
    failed: totals.failed,
    exceeded: totals.segments >= allowance,
    fraction: allowance > 0 ? Math.min(totals.segments / allowance, 1) : 1,
    period,
    estimatedCost: totals.amount,
    usingFallbackRate: isUsingFallbackRate(),
  }
}

/**
 * This period's usage for one tenant, against its allowance.
 *
 * Reads only rows for this tenant since the period start — the
 * `(tenant_id, created_at desc)` index on sms_usage makes that a range scan.
 *
 * Returns null when usage could not be read. Callers treat null as "do not
 * block": see the fail-open note above.
 */
export async function readSmsCapStatus({
  service,
  tenantId,
  tier,
  periodStart,
  op,
  now,
}: ReadArgs): Promise<SmsCapStatus | null> {
  if (!periodStart) return null
  const period = currentSmsPeriod(periodStart, now)

  // Only `sent` rows carry segments, but failed rows are fetched too and
  // discarded by totalUsage — filtering here would mean two different
  // definitions of "this period's usage" in the codebase, and the row count is
  // small enough that the saving is theoretical.
  //
  // Wrapped in try/catch as well as checking `error`, so that a client which
  // throws rather than resolving — a misconfigured service client, a network
  // layer that rejects — fails open like every other unreadable-usage case
  // instead of turning a send into a 500. The whole point of this function is
  // that it can refuse to answer; it must never be the reason a send breaks.
  let data: { segments: number; status: string }[] | null = null

  try {
    const result = await service
      .from('sms_usage')
      .select('segments, status')
      .eq('tenant_id', tenantId)
      .gte('created_at', period.start)

    if (result.error) {
      logQueryError(result.error, {
        op,
        table: 'sms_usage',
        kind: 'select',
        tenantId,
        extra: { consequence: 'cap_not_enforced_send_allowed' },
      })
      return null
    }

    data = result.data
  } catch (err) {
    logQueryError(err as never, {
      op,
      table: 'sms_usage',
      kind: 'select',
      tenantId,
      extra: { consequence: 'cap_not_enforced_send_allowed' },
    })
    return null
  }

  return toStatus(data ?? [], tier, period)
}

/**
 * readSmsCapStatus for a caller that has the tenant's tier but not its period
 * start — EVT-01's dashboard, whose tenant comes from getAdminTenant. Reads
 * the date first, inside the same fail-open handling: an unreadable tenant
 * row gives null, never a throw.
 */
export async function readSmsCapStatusForTenant(
  args: Omit<ReadArgs, 'periodStart'>
): Promise<SmsCapStatus | null> {
  const { service, tenantId, op } = args
  let periodStart: string | null = null

  try {
    const { data, error } = await service
      .from('tenants')
      .select('sms_period_start')
      .eq('id', tenantId)
      .maybeSingle()

    if (error) {
      logQueryError(error, {
        op,
        table: 'tenants',
        kind: 'select',
        tenantId,
        extra: { consequence: 'sms_usage_not_shown' },
      })
      return null
    }

    periodStart = data?.sms_period_start ?? null
  } catch (err) {
    logQueryError(err as never, {
      op,
      table: 'tenants',
      kind: 'select',
      tenantId,
      extra: { consequence: 'sms_usage_not_shown' },
    })
    return null
  }

  return readSmsCapStatus({ ...args, periodStart })
}

/**
 * Whether this tenant may send right now.
 *
 * Resolves to false only when usage was read successfully AND the cap is
 * reached. An unreadable usage table allows the send.
 */
export async function isSmsBlockedByCap(args: ReadArgs): Promise<boolean> {
  const status = await readSmsCapStatus(args)
  return status?.exceeded ?? false
}

export interface TenantSmsUsage extends SmsCapStatus {
  tenantId: string
  tenantName: string
  tier: string
}

interface ReadAllArgs {
  service: SupabaseClient<Database>
  /** The tenants to report on, already read by the caller. */
  tenants: { id: string; name: string; tier: string; sms_period_start: string }[]
  op: string
  now?: Date
}

/**
 * This period's usage for every tenant, for the system-admin overview (N24).
 *
 * Each tenant has its own period (N88), so the one query reads from the
 * EARLIEST period start among them and each tenant's rows are then cut at its
 * own start. With yearly periods that over-reads by at most a year of one
 * small table.
 *
 * One query for all of them rather than one per tenant. Three tenants today
 * makes the difference academic, but the shape of the wrong version — a loop
 * issuing a query each iteration — is the kind that looks fine until it is
 * quietly doing fifty, and this page is precisely where more tenants show up
 * first.
 *
 * Tenants with no usage are still returned, at zero. A system admin scanning
 * for a tenant about to be cut off needs to see every tenant in the list; one
 * that is missing because it has sent nothing reads as a tenant that is
 * missing.
 *
 * Returns null if usage could not be read at all — the caller shows nothing
 * rather than a table of zeroes, which would be indistinguishable from a
 * genuinely quiet period.
 */
export async function readAllTenantSmsUsage({
  service,
  tenants,
  op,
  now,
}: ReadAllArgs): Promise<TenantSmsUsage[] | null> {
  if (tenants.length === 0) return []

  const periods = new Map(tenants.map((t) => [t.id, currentSmsPeriod(t.sms_period_start, now)]))
  // ISO strings in UTC compare correctly as strings.
  const earliest = [...periods.values()].map((p) => p.start).sort()[0]

  let rows: { tenant_id: string; segments: number; status: string; created_at: string }[] | null =
    null

  try {
    const result = await service
      .from('sms_usage')
      .select('tenant_id, segments, status, created_at')
      .in(
        'tenant_id',
        tenants.map((t) => t.id)
      )
      .gte('created_at', earliest)

    if (result.error) {
      logQueryError(result.error, {
        op,
        table: 'sms_usage',
        kind: 'select',
        extra: { consequence: 'sysadmin_usage_overview_unavailable' },
      })
      return null
    }

    rows = result.data
  } catch (err) {
    logQueryError(err as never, {
      op,
      table: 'sms_usage',
      kind: 'select',
      extra: { consequence: 'sysadmin_usage_overview_unavailable' },
    })
    return null
  }

  const byTenant = new Map<string, { segments: number; status: string }[]>()
  for (const row of rows ?? []) {
    // Compared as instants, not strings: PostgREST returns created_at with a
    // +00:00 offset while the period start is a Z-suffixed ISO string.
    if (Date.parse(row.created_at) < Date.parse(periods.get(row.tenant_id)!.start)) continue
    const list = byTenant.get(row.tenant_id)
    if (list) list.push(row)
    else byTenant.set(row.tenant_id, [row])
  }

  return tenants.map((tenant) => ({
    tenantId: tenant.id,
    tenantName: tenant.name,
    tier: tenant.tier,
    ...toStatus(byTenant.get(tenant.id) ?? [], tenant.tier, periods.get(tenant.id)!),
  }))
}
