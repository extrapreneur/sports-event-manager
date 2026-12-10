import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  readSmsCapStatus,
  readSmsCapStatusForTenant,
  isSmsBlockedByCap,
  readAllTenantSmsUsage,
} from './cap'

vi.mock('@/lib/db/query-error', () => ({ logQueryError: vi.fn() }))

/**
 * A Supabase client stub narrowed to the one query cap.ts makes:
 *   .from('sms_usage').select(...).eq(...).gte(...)
 * The chain resolves to whatever `result` holds.
 */
function serviceStub(result: { data?: unknown[]; error?: unknown }) {
  const gte = vi.fn().mockResolvedValue({ data: result.data ?? null, error: result.error ?? null })
  const eq = vi.fn(() => ({ gte }))
  const select = vi.fn(() => ({ eq }))
  const from = vi.fn(() => ({ select }))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { client: { from } as any, from, select, eq, gte }
}

const row = (segments: number, status = 'sent') => ({ segments, status })

// A fixed clock and anchor, so the period is known: 2026-03-15 → 2027-03-15.
const NOW = new Date('2026-07-01T12:00:00Z')
const PERIOD_START = '2025-03-15'
const PERIOD = { start: '2026-03-15T00:00:00.000Z', end: '2027-03-15T00:00:00.000Z' }

const args = (overrides = {}) => ({
  tenantId: 't1',
  tier: 'standard',
  periodStart: PERIOD_START,
  op: 'test',
  now: NOW,
  ...overrides,
})

beforeEach(() => {
  // A known rate, so the cost assertion below is about the arithmetic rather
  // than about whatever the placeholder happens to be.
  vi.stubEnv('SMS_COST_PER_SEGMENT', '1')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('readSmsCapStatus', () => {
  it('reports SMS used this period against the tier allowance', async () => {
    const { client } = serviceStub({ data: [row(10), row(5)] })

    const status = await readSmsCapStatus({ service: client, ...args() })

    expect(status).toEqual({
      used: 15,
      allowance: 150,
      failed: 0,
      exceeded: false,
      fraction: 0.1,
      period: PERIOD,
      estimatedCost: 15,
      usingFallbackRate: false,
    })
  })

  it('counts segments, not messages', async () => {
    // One SMS is 160 characters (N88 question 1): a three-segment message
    // uses three of the allowance.
    const { client } = serviceStub({ data: [row(3)] })

    const status = await readSmsCapStatus({ service: client, ...args() })

    expect(status?.used).toBe(3)
  })

  it('uses the tier to pick the allowance', async () => {
    const { client } = serviceStub({ data: [] })

    const professional = await readSmsCapStatus({
      service: client,
      ...args({ tier: 'professional' }),
    })

    expect(professional?.allowance).toBe(3000)
  })

  it('treats an unrecognised tier as the lowest allowance, not as unlimited', async () => {
    const { client } = serviceStub({ data: [] })

    const status = await readSmsCapStatus({ service: client, ...args({ tier: 'enterprise-typo' }) })

    expect(status?.allowance).toBe(150)
  })

  it('does not count failed sends', async () => {
    // Twilio does not charge for a message it refused.
    const { client } = serviceStub({ data: [row(10), row(900, 'failed')] })

    const status = await readSmsCapStatus({ service: client, ...args() })

    expect(status?.used).toBe(10)
    expect(status?.failed).toBe(1)
    expect(status?.exceeded).toBe(false)
  })

  it('is exceeded exactly at the allowance, not only past it', async () => {
    const { client } = serviceStub({ data: [row(150)] })

    const status = await readSmsCapStatus({ service: client, ...args() })

    expect(status?.exceeded).toBe(true)
  })

  it('clamps fraction to 1 when usage is over the allowance', async () => {
    const { client } = serviceStub({ data: [row(400)] })

    const status = await readSmsCapStatus({ service: client, ...args() })

    expect(status?.fraction).toBe(1)
  })

  it('queries only this tenant, and only since the start of its period', async () => {
    const { client, eq, gte } = serviceStub({ data: [] })

    await readSmsCapStatus({ service: client, ...args() })

    expect(eq).toHaveBeenCalledWith('tenant_id', 't1')
    expect(gte).toHaveBeenCalledWith('created_at', PERIOD.start)
  })

  // N88: "a new period starts at zero". Nothing is reset — the read simply
  // starts from the new anniversary, so last period's rows are not fetched.
  it('starts counting from the new anniversary once a period ends', async () => {
    const { client, gte } = serviceStub({ data: [] })

    await readSmsCapStatus({
      service: client,
      ...args({ now: new Date('2027-03-15T00:00:00Z') }),
    })

    expect(gte).toHaveBeenCalledWith('created_at', '2027-03-15T00:00:00.000Z')
  })

  it('returns null without querying when the period start is unknown', async () => {
    const { client, from } = serviceStub({ data: [] })

    const status = await readSmsCapStatus({ service: client, ...args({ periodStart: null }) })

    expect(status).toBeNull()
    expect(from).not.toHaveBeenCalled()
  })

  it('returns null when the client throws rather than resolving', async () => {
    // A misconfigured service client, or a network layer that rejects. This
    // function must never be the reason a send turns into a 500.
    const client = {
      from: () => {
        throw new TypeError('service.from is not a function')
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any

    const status = await readSmsCapStatus({ service: client, ...args() })

    expect(status).toBeNull()
  })

  it('returns null when usage cannot be read', async () => {
    const { client } = serviceStub({ error: { message: 'boom' } })

    const status = await readSmsCapStatus({ service: client, ...args() })

    expect(status).toBeNull()
  })
})

describe('readSmsCapStatusForTenant', () => {
  function tenantThenUsage(tenant: { data?: unknown; error?: unknown }, usageRows: unknown[]) {
    const usage = serviceStub({ data: usageRows })
    const maybeSingle = vi
      .fn()
      .mockResolvedValue({ data: tenant.data ?? null, error: tenant.error ?? null })
    const from = vi.fn((table: string) =>
      table === 'tenants' ? { select: () => ({ eq: () => ({ maybeSingle }) }) } : usage.from()
    )
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { client: { from } as any, gte: usage.gte }
  }

  it('reads the period start and then the usage', async () => {
    const { client, gte } = tenantThenUsage({ data: { sms_period_start: PERIOD_START } }, [row(7)])

    const { periodStart: _, ...rest } = args()
    const status = await readSmsCapStatusForTenant({ service: client, ...rest })

    expect(status?.used).toBe(7)
    expect(gte).toHaveBeenCalledWith('created_at', PERIOD.start)
  })

  it('returns null when the tenant row cannot be read', async () => {
    const { client } = tenantThenUsage({ error: { message: 'boom' } }, [])

    const { periodStart: _, ...rest } = args()
    await expect(readSmsCapStatusForTenant({ service: client, ...rest })).resolves.toBeNull()
  })

  it('returns null rather than throwing when the client is unusable', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = { rpc: vi.fn() } as any

    const { periodStart: _, ...rest } = args()
    await expect(readSmsCapStatusForTenant({ service: client, ...rest })).resolves.toBeNull()
  })
})

describe('isSmsBlockedByCap', () => {
  it('blocks when the allowance is reached', async () => {
    const { client } = serviceStub({ data: [row(150)] })

    await expect(isSmsBlockedByCap({ service: client, ...args() })).resolves.toBe(true)
  })

  it('allows when under the allowance', async () => {
    const { client } = serviceStub({ data: [row(1)] })

    await expect(isSmsBlockedByCap({ service: client, ...args() })).resolves.toBe(false)
  })

  it('FAILS OPEN: allows sending when usage cannot be read', async () => {
    // A tenant that cannot be measured must not go silent. An event where
    // nobody can reach the officials is worse than overshooting the
    // allowance by one batch.
    const { client } = serviceStub({ error: { message: 'db down' } })

    await expect(isSmsBlockedByCap({ service: client, ...args() })).resolves.toBe(false)
  })

  it('FAILS OPEN: allows sending when the period start is unknown', async () => {
    const { client } = serviceStub({ data: [row(10_000)] })

    await expect(
      isSmsBlockedByCap({ service: client, ...args({ periodStart: null }) })
    ).resolves.toBe(false)
  })
})

describe('readAllTenantSmsUsage', () => {
  function multiStub(result: { data?: unknown[]; error?: unknown }) {
    const gte = vi
      .fn()
      .mockResolvedValue({ data: result.data ?? null, error: result.error ?? null })
    const inFn = vi.fn(() => ({ gte }))
    const select = vi.fn(() => ({ in: inFn }))
    const from = vi.fn(() => ({ select }))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { client: { from } as any, from, inFn, gte }
  }

  // Three different anchors, so each tenant has its own period.
  const TENANTS = [
    { id: 't1', name: 'Viadal', tier: 'professional', sms_period_start: '2025-03-15' },
    { id: 't2', name: 'Micke testar', tier: 'premium', sms_period_start: '2026-06-01' },
    { id: 't3', name: 'Eddo testar', tier: 'standard', sms_period_start: '2025-01-10' },
  ]

  const usage = (tenant_id: string, segments: number, created_at: string) => ({
    tenant_id,
    segments,
    status: 'sent',
    created_at,
  })

  it('reads every tenant in ONE query, from the earliest period start', async () => {
    // The point of this function. A loop issuing a query per tenant looks
    // fine at three and is quietly doing fifty later.
    const { client, from, inFn, gte } = multiStub({ data: [] })

    await readAllTenantSmsUsage({ service: client, tenants: TENANTS, op: 'test', now: NOW })

    expect(from).toHaveBeenCalledTimes(1)
    expect(inFn).toHaveBeenCalledWith('tenant_id', ['t1', 't2', 't3'])
    // t3's period (from 2026-01-10) starts first.
    expect(gte).toHaveBeenCalledWith('created_at', '2026-01-10T00:00:00.000Z')
  })

  it('cuts each tenant at its own period start and applies its own tier allowance', async () => {
    const { client } = multiStub({
      data: [
        usage('t1', 10, '2026-04-01T10:00:00+00:00'),
        // Before t1's period (2026-03-15): fetched because of t3, not counted.
        usage('t1', 99, '2026-02-01T10:00:00+00:00'),
        usage('t1', 5, '2026-06-01T10:00:00+00:00'),
        // Before t2's period (2026-06-01).
        usage('t2', 40, '2026-05-31T23:59:59+00:00'),
        usage('t3', 150, '2026-02-01T10:00:00+00:00'),
      ],
    })

    const rows = await readAllTenantSmsUsage({
      service: client,
      tenants: TENANTS,
      op: 'test',
      now: NOW,
    })

    expect(rows).toHaveLength(3)
    const [viadal, micke, eddo] = rows!

    expect(viadal).toMatchObject({ tenantId: 't1', used: 15, allowance: 3000, exceeded: false })
    expect(micke).toMatchObject({ tenantId: 't2', used: 0, allowance: 1000, exceeded: false })
    expect(eddo).toMatchObject({ tenantId: 't3', used: 150, allowance: 150, exceeded: true })
    expect(micke.period.start).toBe('2026-06-01T00:00:00.000Z')
  })

  it('returns tenants with no usage at zero rather than omitting them', async () => {
    // A tenant missing from the list reads as a tenant that is missing, not
    // as one that has sent nothing.
    const { client } = multiStub({ data: [usage('t1', 1, '2026-04-01T00:00:00+00:00')] })

    const rows = await readAllTenantSmsUsage({
      service: client,
      tenants: TENANTS,
      op: 'test',
      now: NOW,
    })

    expect(rows!.map((r) => r.tenantId)).toEqual(['t1', 't2', 't3'])
    expect(rows!.filter((r) => r.used === 0)).toHaveLength(2)
  })

  it('returns null when usage cannot be read, rather than a table of zeroes', async () => {
    // Zeroes would be indistinguishable from a genuinely quiet period.
    const { client } = multiStub({ error: { message: 'boom' } })

    await expect(
      readAllTenantSmsUsage({ service: client, tenants: TENANTS, op: 'test', now: NOW })
    ).resolves.toBeNull()
  })

  it('does not query at all for an empty tenant list', async () => {
    const { client, from } = multiStub({ data: [] })

    await expect(
      readAllTenantSmsUsage({ service: client, tenants: [], op: 'test' })
    ).resolves.toEqual([])
    expect(from).not.toHaveBeenCalled()
  })
})
