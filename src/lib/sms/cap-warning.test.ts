import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { capWarningBody, isAtWarningThreshold, sendSmsCapWarnings } from './cap-warning'
import { logger } from '@/lib/logger'

vi.mock('@/lib/db/query-error', () => ({ logQueryError: vi.fn() }))
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

type Result = { data?: unknown; error?: unknown }

interface Call {
  table: string
  /** The first method called on the builder: select, insert, update, delete. */
  op: string
  args: unknown[]
  /** Every filter method called after it, with its arguments. */
  filters: [string, unknown[]][]
}

/**
 * A Supabase client stub that answers by table and operation, and records
 * every call — so a test can both shape what the code reads and check what it
 * wrote.
 */
function fakeService(opts: {
  warned?: string[]
  warnedError?: unknown
  tenants?: { id: string; name: string; tier: string; sms_period_start: string }[]
  /** sms_usage rows, as cap.ts reads them. */
  usage?: { tenant_id: string; segments: number; status: string; created_at: string }[]
  claimError?: { code?: string; message?: string } | null
  roles?: { user_id: string }[]
  phones?: Record<string, string | null>
}) {
  const calls: Call[] = []

  function resultFor(call: Call): Result {
    switch (`${call.table}.${call.op}`) {
      case 'sms_cap_warnings.select':
        return opts.warnedError
          ? { data: null, error: opts.warnedError }
          : {
              data: (opts.warned ?? []).map((tenant_id) => ({ tenant_id, month: '2026-10-01' })),
              error: null,
            }
      case 'sms_cap_warnings.insert':
        return { error: opts.claimError ?? null }
      case 'tenants.select':
        return { data: opts.tenants ?? [], error: null }
      case 'sms_usage.select':
        return { data: opts.usage ?? [], error: null }
      case 'user_roles.select':
        return { data: opts.roles ?? [], error: null }
      default:
        return { error: null }
    }
  }

  const from = vi.fn((table: string) => {
    let call: Call | null = null
    const builder: Record<string, unknown> = {}
    for (const method of ['select', 'insert', 'update', 'delete']) {
      builder[method] = vi.fn((...args: unknown[]) => {
        call = { table, op: method, args, filters: [] }
        calls.push(call)
        return builder
      })
    }
    for (const method of ['eq', 'in', 'gte', 'or', 'range']) {
      builder[method] = vi.fn((...args: unknown[]) => {
        call?.filters.push([method, args])
        return builder
      })
    }
    builder.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(resultFor(call!)).then(resolve, reject)
    return builder
  })

  const getUserById = vi.fn(async (userId: string) => ({
    data: { user: { phone: opts.phones?.[userId] ?? null } },
    error: null,
  }))

  return {
    service: { from, auth: { admin: { getUserById } } } as never,
    calls,
    getUserById,
  }
}

function fakeClient(create = vi.fn().mockResolvedValue({ numSegments: '1' })) {
  return { client: { messages: { create } } as never, create }
}

// The tenant's subscription year starts on 1 October, so on 2026-10-15 the
// period key (sms_cap_warnings.month) is 2026-10-01.
const NOW = new Date('2026-10-15T12:00:00Z')

// Standard: 150 SMS a year, so the 90% warning is at 135.
const STANDARD = { id: 't1', name: 'Viadal', tier: 'standard', sms_period_start: '2025-10-01' }
const usageRows = (tenantId: string, segments: number) =>
  Array.from({ length: segments }, () => ({
    tenant_id: tenantId,
    segments: 1,
    status: 'sent',
    created_at: '2026-10-10T08:00:00+00:00',
  }))

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('SMS_COST_PER_SEGMENT', '1')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('isAtWarningThreshold', () => {
  it('is true from 90% of the allowance', () => {
    expect(isAtWarningThreshold(134, 150)).toBe(false)
    expect(isAtWarningThreshold(135, 150)).toBe(true)
    expect(isAtWarningThreshold(200, 150)).toBe(true)
  })

  it('is never true without an allowance', () => {
    expect(isAtWarningThreshold(0, 0)).toBe(false)
    expect(isAtWarningThreshold(50, 0)).toBe(false)
  })
})

describe('capWarningBody', () => {
  it('names the tenant, the share, the count and when sending resumes', () => {
    expect(
      capWarningBody({
        tenantName: 'Viadal',
        used: 2712,
        allowance: 3000,
        periodEnd: '2027-10-01T00:00:00.000Z',
      })
    ).toBe(
      'Sports Event Manager: Viadal has used 90% of its yearly SMS allowance (2712 of 3000 SMS). ' +
        'At 100%, announcements and invites stop until 2027-10-01.'
    )
  })

  it('stays within one GSM-7 segment for a typical tenant name', () => {
    const body = capWarningBody({
      tenantName: 'Viadal',
      used: 2950,
      allowance: 3000,
      periodEnd: '2027-10-01T00:00:00.000Z',
    })
    // ASCII only: anything else risks UCS-2 and a 70-character segment.
    expect(body).toMatch(/^[\x20-\x7e]*$/)
    expect(body.length).toBeLessThanOrEqual(160)
  })
})

describe('sendSmsCapWarnings', () => {
  it('texts every tenant admin and system admin once a tenant reaches 90%', async () => {
    const { service, calls } = fakeService({
      tenants: [STANDARD],
      usage: usageRows('t1', 135),
      roles: [{ user_id: 'tenant-admin' }, { user_id: 'sys-admin' }],
      phones: { 'tenant-admin': '46701111111', 'sys-admin': '46702222222' },
    })
    const { client, create } = fakeClient()

    const warned = await sendSmsCapWarnings({
      service,
      client,
      fromNumber: '+15550001111',
      now: NOW,
    })

    expect(warned).toBe(1)
    expect(create).toHaveBeenCalledTimes(2)
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ from: '+15550001111', to: '+46701111111' })
    )
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ to: '+46702222222' }))

    // Rule 3: claimed for this tenant and period before sending.
    const claim = calls.find((c) => c.table === 'sms_cap_warnings' && c.op === 'insert')
    expect(claim?.args[0]).toEqual({ tenant_id: 't1', month: '2026-10-01' })

    // Recipients are this tenant's admins plus every system admin.
    const roles = calls.find((c) => c.table === 'user_roles')
    expect(roles?.filters).toContainEqual([
      'or',
      ['role.eq.system_admin,and(role.eq.tenant_admin,tenant_id.eq.t1)'],
    ])

    // Counts recorded on the claim row for reconciliation.
    const record = calls.find((c) => c.table === 'sms_cap_warnings' && c.op === 'update')
    expect(record?.args[0]).toEqual({ sent_count: 2, failed_count: 0, segments: 2 })
  })

  it('does not warn a tenant below 90%', async () => {
    const { service, calls } = fakeService({
      tenants: [STANDARD],
      usage: usageRows('t1', 134),
    })
    const { client, create } = fakeClient()

    expect(await sendSmsCapWarnings({ service, client, fromNumber: '+1', now: NOW })).toBe(0)
    expect(create).not.toHaveBeenCalled()
    expect(calls.some((c) => c.op === 'insert')).toBe(false)
  })

  it('does not warn a tenant already warned this period, nor read its usage', async () => {
    const { service, calls } = fakeService({
      warned: ['t1'],
      tenants: [STANDARD],
      usage: usageRows('t1', 149),
    })
    const { client, create } = fakeClient()

    await sendSmsCapWarnings({ service, client, fromNumber: '+1', now: NOW })

    expect(create).not.toHaveBeenCalled()
    expect(calls.some((c) => c.table === 'sms_usage')).toBe(false)
    const warnedRead = calls.find((c) => c.table === 'sms_cap_warnings' && c.op === 'select')
    expect(warnedRead?.filters).toContainEqual(['gte', ['month', '2026-10-01']])
  })

  // N88: each tenant's period has its own key. A row from the tenant's
  // PREVIOUS period (or N32's calendar-month rows, before N88) is not "warned
  // this period".
  it('warns again in a new period even when an older row exists', async () => {
    const { service } = fakeService({
      warned: ['t1'],
      tenants: [{ ...STANDARD, sms_period_start: '2025-10-05' }],
      usage: usageRows('t1', 140),
      roles: [{ user_id: 'a' }],
      phones: { a: '46701111111' },
    })
    const { client, create } = fakeClient()

    // The stub's warned row is keyed 2026-10-01; this tenant's period now
    // starts 2026-10-05.
    expect(await sendSmsCapWarnings({ service, client, fromNumber: '+1', now: NOW })).toBe(1)
    expect(create).toHaveBeenCalledTimes(1)
  })

  // Rule 4: the allowance stops announcements and invites, never this.
  it('still warns a tenant already past its allowance', async () => {
    const { service } = fakeService({
      tenants: [STANDARD],
      usage: usageRows('t1', 200),
      roles: [{ user_id: 'a' }],
      phones: { a: '46701111111' },
    })
    const { client, create } = fakeClient()

    await sendSmsCapWarnings({ service, client, fromNumber: '+1', now: NOW })

    expect(create).toHaveBeenCalledTimes(1)
  })

  // Rule 5: the warning does not count toward the allowance.
  it('never records the warning in sms_usage', async () => {
    const { service, calls } = fakeService({
      tenants: [STANDARD],
      usage: usageRows('t1', 140),
      roles: [{ user_id: 'a' }],
      phones: { a: '46701111111' },
    })

    await sendSmsCapWarnings({ service, client: fakeClient().client, fromNumber: '+1', now: NOW })

    expect(calls.filter((c) => c.table === 'sms_usage').map((c) => c.op)).toEqual(['select'])
  })

  // Rule 6: recipients come from user_roles + auth, never the officials roster.
  it('never reads officials, so sms_opt_out cannot exclude an admin', async () => {
    const { service, calls } = fakeService({
      tenants: [STANDARD],
      usage: usageRows('t1', 140),
      roles: [{ user_id: 'a' }],
      phones: { a: '46701111111' },
    })

    await sendSmsCapWarnings({ service, client: fakeClient().client, fromNumber: '+1', now: NOW })

    expect(calls.some((c) => c.table === 'officials')).toBe(false)
  })

  it('sends one SMS per person even when they hold several admin rows', async () => {
    const { service, getUserById } = fakeService({
      tenants: [STANDARD],
      usage: usageRows('t1', 140),
      roles: [{ user_id: 'a' }, { user_id: 'a' }, { user_id: 'b' }],
      phones: { a: '46701111111', b: '46702222222' },
    })
    const { client, create } = fakeClient()

    await sendSmsCapWarnings({ service, client, fromNumber: '+1', now: NOW })

    expect(getUserById).toHaveBeenCalledTimes(2)
    expect(create).toHaveBeenCalledTimes(2)
  })

  it('skips the send when another tick already claimed the tenant', async () => {
    const { service } = fakeService({
      tenants: [STANDARD],
      usage: usageRows('t1', 140),
      claimError: { code: '23505', message: 'duplicate key' },
      roles: [{ user_id: 'a' }],
      phones: { a: '46701111111' },
    })
    const { client, create } = fakeClient()

    expect(await sendSmsCapWarnings({ service, client, fromNumber: '+1', now: NOW })).toBe(0)
    expect(create).not.toHaveBeenCalled()
  })

  it('releases the claim when every send failed, so the next tick retries', async () => {
    const { service, calls } = fakeService({
      tenants: [STANDARD],
      usage: usageRows('t1', 140),
      roles: [{ user_id: 'a' }],
      phones: { a: '46701111111' },
    })
    const { client } = fakeClient(vi.fn().mockRejectedValue({ code: 20003 }))

    expect(await sendSmsCapWarnings({ service, client, fromNumber: '+1', now: NOW })).toBe(0)

    const release = calls.find((c) => c.table === 'sms_cap_warnings' && c.op === 'delete')
    expect(release?.filters).toEqual([
      ['eq', ['tenant_id', 't1']],
      ['eq', ['month', '2026-10-01']],
    ])
  })

  it('keeps the claim when some sends succeeded', async () => {
    const { service, calls } = fakeService({
      tenants: [STANDARD],
      usage: usageRows('t1', 140),
      roles: [{ user_id: 'a' }, { user_id: 'b' }],
      phones: { a: '46701111111', b: '46702222222' },
    })
    const create = vi
      .fn()
      .mockResolvedValueOnce({ numSegments: '1' })
      .mockRejectedValueOnce({ code: 21211 })

    await sendSmsCapWarnings({
      service,
      client: fakeClient(create).client,
      fromNumber: '+1',
      now: NOW,
    })

    expect(calls.some((c) => c.op === 'delete')).toBe(false)
    const record = calls.find((c) => c.table === 'sms_cap_warnings' && c.op === 'update')
    expect(record?.args[0]).toEqual({ sent_count: 1, failed_count: 1, segments: 1 })
  })

  it('does nothing when the warned list cannot be read', async () => {
    const { service, calls } = fakeService({
      warnedError: { message: 'boom' },
      tenants: [STANDARD],
      usage: usageRows('t1', 140),
    })
    const { client, create } = fakeClient()

    expect(await sendSmsCapWarnings({ service, client, fromNumber: '+1', now: NOW })).toBe(0)
    expect(create).not.toHaveBeenCalled()
    expect(calls.some((c) => c.table === 'sms_usage')).toBe(false)
  })

  it('never throws, so the worker tick survives a broken client', async () => {
    const service = {
      from: vi.fn(() => {
        throw new Error('client exploded')
      }),
    } as never

    await expect(
      sendSmsCapWarnings({ service, client: fakeClient().client, fromNumber: '+1', now: NOW })
    ).resolves.toBe(0)
    expect(logger.error).toHaveBeenCalled()
  })
})
