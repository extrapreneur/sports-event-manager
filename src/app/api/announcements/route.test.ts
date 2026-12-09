import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest, after } from 'next/server'
import { POST } from './route'
import { requireTenantAdmin } from '@/lib/auth/tenant'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { logAuditEvent } from '@/lib/audit/log-audit-event'
import { resolveRequestEventId } from '@/lib/events/request-event'
import { sendAnnouncementPush } from '@/lib/push/send'

vi.mock('@/lib/auth/tenant', () => ({
  requireTenantAdmin: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createSupabaseServerClient: vi.fn(),
}))

// N23: the event is resolveRequestEventId's job; here it is the one the
// request names.
vi.mock('@/lib/events/request-event', () => ({
  resolveRequestEventId: vi.fn(async () => 'event-1'),
}))

vi.mock('@/lib/audit/log-audit-event', () => ({
  logAuditEvent: vi.fn(),
}))

// after() needs a live request scope that a unit test does not have, so it is
// captured instead: a test runs the scheduled callback itself to see what it
// would send.
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: vi.fn(),
}))

vi.mock('@/lib/push/send', () => ({
  sendAnnouncementPush: vi.fn(),
}))

async function runScheduledWork() {
  for (const [task] of vi.mocked(after).mock.calls) {
    if (typeof task === 'function') await task()
  }
}

function chain(result: unknown) {
  const builder: Record<string, unknown> = {}
  builder.select = vi.fn(() => builder)
  builder.eq = vi.fn(() => builder)
  builder.insert = vi.fn(() => builder)
  builder.update = vi.fn(() => builder)
  builder.limit = vi.fn(() => builder)
  builder.not = vi.fn(() => builder)
  builder.is = vi.fn(() => builder)
  builder.maybeSingle = vi.fn(() => Promise.resolve(result))
  builder.single = vi.fn(() => Promise.resolve(result))
  builder.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject)
  return builder
}

function makeRequest(body: unknown) {
  return new NextRequest('http://localhost/api/announcements', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

const TENANT_ID = '11111111-1111-1111-1111-111111111111'

// N44: the participant channel first reads the event's status and the
// tenant's tier. A published event on Premium is open.
function openEvent(status = 'published', tier = 'premium') {
  return chain({ data: { status, tenants: { tier } }, error: null })
}

// N88: the route reads the tenant's tier before anything else, to decide
// whether announcements go out as SMS. Answered here rather than in every
// test's positional from() queue, so those queues — and their NthCalledWith
// assertions — stay about the tables each test is about. Premium by default:
// the tier that sends SMS.
let tenantTier: string | null = 'premium'
let tenantReadError: unknown = null
function withTenant(fromMock: (table: string) => unknown) {
  return (table: string) =>
    table === 'tenants'
      ? chain({
          data: tenantTier === null ? null : { tier: tenantTier },
          error: tenantReadError,
        })
      : fromMock(table)
}

// Registered by the tests that stub console.error, and always undone in afterEach: an
// assertion that fails mid-test must not leave console stubbed for every test after it.
let restoreConsoleError: (() => void) | undefined

beforeEach(() => {
  vi.clearAllMocks()
  tenantTier = 'premium'
  tenantReadError = null
})

afterEach(() => {
  restoreConsoleError?.()
  restoreConsoleError = undefined
})

describe('POST /api/announcements', () => {
  it('returns 400 for an invalid tenantId, channel, or empty body', async () => {
    const res = await POST(makeRequest({ tenantId: 'not-a-uuid', channel: 'bogus', body: '' }))

    expect(res.status).toBe(400)
    expect(requireTenantAdmin).not.toHaveBeenCalled()
  })

  it('returns 400 when the message body exceeds 1600 characters', async () => {
    const res = await POST(
      makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'x'.repeat(1601) })
    )

    expect(res.status).toBe(400)
    expect(requireTenantAdmin).not.toHaveBeenCalled()
  })

  it('returns the tenant admin auth error without fetching recipients or enqueueing sms', async () => {
    const errorResponse = { status: 403 }
    vi.mocked(requireTenantAdmin).mockResolvedValue({ error: errorResponse } as never)

    const res = await POST(makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'Hej!' }))

    expect(res).toBe(errorResponse)
    expect(createSupabaseServerClient).not.toHaveBeenCalled()
  })

  it('queries the officials table scoped to tenant_id for the officials channel', async () => {
    vi.mocked(requireTenantAdmin).mockResolvedValue({
      user: { id: 'admin-1' },
      role: 'tenant_admin',
    } as never)
    const recipientsBuilder = chain({ data: [], error: null })
    const insertBuilder = chain({ data: { id: 'ann-1' }, error: null })
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(recipientsBuilder)
      .mockReturnValueOnce(insertBuilder)
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ from: withTenant(fromMock) } as never)

    await POST(makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'Hej!' }))

    expect(fromMock).toHaveBeenNthCalledWith(1, 'officials')
    expect(recipientsBuilder.eq).toHaveBeenCalledWith('tenant_id', TENANT_ID)
    expect(recipientsBuilder.eq).toHaveBeenCalledWith('sms_opt_out', false)
    expect(recipientsBuilder.eq).toHaveBeenCalledWith('invite_status', 'confirmed')
    expect(recipientsBuilder.limit).toHaveBeenCalledWith(500)
    // N23: only the event's officials, and the announcement belongs to it.
    expect(recipientsBuilder.select).toHaveBeenCalledWith('phone, official_events!inner(event_id)')
    expect(recipientsBuilder.eq).toHaveBeenCalledWith('official_events.event_id', 'event-1')
    expect(insertBuilder.insert).toHaveBeenCalledWith(
      expect.objectContaining({ tenant_id: TENANT_ID, event_id: 'event-1' })
    )
  })

  it('answers 400 without sending when the event is unknown or ambiguous (N23)', async () => {
    vi.mocked(requireTenantAdmin).mockResolvedValue({
      user: { id: 'admin-1' },
      role: 'tenant_admin',
    } as never)
    vi.mocked(resolveRequestEventId).mockResolvedValueOnce(null)
    const fromMock = vi.fn()
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ from: withTenant(fromMock) } as never)

    const res = await POST(makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'Hej!' }))

    expect(res.status).toBe(400)
    expect(fromMock).not.toHaveBeenCalled()
  })

  it('caps the recipient query at 500 and logs when the cap is hit (F-SEC-04)', async () => {
    vi.mocked(requireTenantAdmin).mockResolvedValue({
      user: { id: 'admin-1' },
      role: 'tenant_admin',
    } as never)
    const recipients = Array.from({ length: 500 }, (_, i) => ({ phone: `+4670000${i}` }))
    const recipientsBuilder = chain({ data: recipients, error: null })
    const insertBuilder = chain({ data: { id: 'ann-1' }, error: null })
    const queueBuilder = chain({ error: null })
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(recipientsBuilder)
      .mockReturnValueOnce(insertBuilder)
      .mockReturnValueOnce(queueBuilder)
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ from: withTenant(fromMock) } as never)

    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    restoreConsoleError = () => consoleWarnSpy.mockRestore()

    await POST(makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'Hej!' }))

    expect(recipientsBuilder.limit).toHaveBeenCalledWith(500)
    expect(consoleWarnSpy).toHaveBeenCalledWith(expect.stringContaining('hit the cap'))
  })

  it('excludes non-confirmed officials (e.g. removed) even when sms_opt_out is false', async () => {
    vi.mocked(requireTenantAdmin).mockResolvedValue({
      user: { id: 'admin-1' },
      role: 'tenant_admin',
    } as never)
    // Simulates the DB-level filter: only confirmed officials come back,
    // even though a removed official row with the same phone still exists
    // in the table with sms_opt_out=false.
    const recipientsBuilder = chain({
      data: [{ phone: '46701111111' }],
      error: null,
    })
    const insertBuilder = chain({ data: { id: 'ann-1' }, error: null })
    const queueBuilder = chain({ error: null })
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(recipientsBuilder)
      .mockReturnValueOnce(insertBuilder)
      .mockReturnValueOnce(queueBuilder)
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ from: withTenant(fromMock) } as never)

    const res = await POST(makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'Hej!' }))
    const responseBody = await res.json()

    expect(recipientsBuilder.eq).toHaveBeenCalledWith('invite_status', 'confirmed')
    expect(res.status).toBe(202)
    expect(responseBody).toEqual({ announcementId: 'ann-1', queued: 1 })
    expect(queueBuilder.insert).toHaveBeenCalledWith([
      { tenant_id: TENANT_ID, announcement_id: 'ann-1', recipient_phone: '46701111111' },
    ])
  })

  it('does not filter participants by invite_status (no such column)', async () => {
    vi.mocked(requireTenantAdmin).mockResolvedValue({
      user: { id: 'admin-1' },
      role: 'tenant_admin',
    } as never)
    const recipientsBuilder = chain({
      data: [{ phone: '46702222222' }],
      error: null,
    })
    const insertBuilder = chain({ data: { id: 'ann-1' }, error: null })
    const queueBuilder = chain({ error: null })
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(openEvent())
      .mockReturnValueOnce(recipientsBuilder)
      .mockReturnValueOnce(insertBuilder)
      .mockReturnValueOnce(queueBuilder)
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ from: withTenant(fromMock) } as never)

    await POST(makeRequest({ tenantId: TENANT_ID, channel: 'participants', body: 'Hej!' }))

    expect(recipientsBuilder.eq).not.toHaveBeenCalledWith('invite_status', 'confirmed')
  })

  it('queries the participants table for the participants channel', async () => {
    vi.mocked(requireTenantAdmin).mockResolvedValue({
      user: { id: 'admin-1' },
      role: 'tenant_admin',
    } as never)
    const recipientsBuilder = chain({ data: [], error: null })
    const insertBuilder = chain({ data: { id: 'ann-1' }, error: null })
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(openEvent())
      .mockReturnValueOnce(recipientsBuilder)
      .mockReturnValueOnce(insertBuilder)
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ from: withTenant(fromMock) } as never)

    await POST(makeRequest({ tenantId: TENANT_ID, channel: 'participants', body: 'Hej!' }))

    expect(fromMock).toHaveBeenNthCalledWith(2, 'participants')
    expect(recipientsBuilder.limit).toHaveBeenCalledWith(500)
  })

  describe('participant channel gate (N44)', () => {
    function adminWith(...builders: unknown[]) {
      vi.mocked(requireTenantAdmin).mockResolvedValue({
        user: { id: 'admin-1' },
        role: 'tenant_admin',
      } as never)
      const fromMock = vi.fn()
      for (const b of builders) fromMock.mockReturnValueOnce(b)
      vi.mocked(createSupabaseServerClient).mockResolvedValue({
        from: withTenant(fromMock),
      } as never)
      return fromMock
    }

    it.each([
      ['a draft event', openEvent('draft', 'premium')],
      ['an archived event', openEvent('archived', 'premium')],
      ['a published event on Standard', openEvent('published', 'standard')],
      ['an event that is not found', chain({ data: null, error: null })],
    ])('answers 409 without recording or sending for %s', async (_label, eventBuilder) => {
      const fromMock = adminWith(eventBuilder)

      const res = await POST(
        makeRequest({ tenantId: TENANT_ID, channel: 'participants', body: 'Hej!' })
      )

      expect(res.status).toBe(409)
      expect(fromMock).toHaveBeenCalledTimes(1)
      expect(fromMock).toHaveBeenCalledWith('events')
      expect(logAuditEvent).not.toHaveBeenCalled()
    })

    it('scopes the event lookup to the tenant and the resolved event', async () => {
      const eventBuilder = openEvent()
      adminWith(
        eventBuilder,
        chain({ data: [], error: null }),
        chain({ data: { id: 'a' }, error: null })
      )

      await POST(makeRequest({ tenantId: TENANT_ID, channel: 'participants', body: 'Hej!' }))

      expect(eventBuilder.eq).toHaveBeenCalledWith('tenant_id', TENANT_ID)
      expect(eventBuilder.eq).toHaveBeenCalledWith('id', 'event-1')
    })

    it('answers 500 when the event lookup fails', async () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      restoreConsoleError = () => consoleErrorSpy.mockRestore()
      const fromMock = adminWith(chain({ data: null, error: { message: 'boom' } }))

      const res = await POST(
        makeRequest({ tenantId: TENANT_ID, channel: 'participants', body: 'Hej!' })
      )

      expect(res.status).toBe(500)
      expect(fromMock).toHaveBeenCalledTimes(1)
    })

    it('does not read the event for the officials channel (always open)', async () => {
      const fromMock = adminWith(
        chain({ data: [], error: null }),
        chain({ data: { id: 'a' }, error: null })
      )

      const res = await POST(
        makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'Hej!' })
      )

      expect(res.status).toBe(202)
      expect(fromMock).not.toHaveBeenCalledWith('events')
    })

    it('sends only to claimed participants who are still in the race', async () => {
      const recipientsBuilder = chain({ data: [], error: null })
      adminWith(openEvent(), recipientsBuilder, chain({ data: { id: 'a' }, error: null }))

      await POST(makeRequest({ tenantId: TENANT_ID, channel: 'participants', body: 'Hej!' }))

      expect(recipientsBuilder.eq).toHaveBeenCalledWith('event_id', 'event-1')
      expect(recipientsBuilder.eq).toHaveBeenCalledWith('sms_opt_out', false)
      expect(recipientsBuilder.not).toHaveBeenCalledWith('user_id', 'is', null)
      expect(recipientsBuilder.is).toHaveBeenCalledWith('hidden_at', null)
      expect(recipientsBuilder.is).toHaveBeenCalledWith('withdrawn_at', null)
    })
  })

  it('excludes participants without a phone number from the recipient query', async () => {
    // participants.phone is nullable since migration 20261026084206 (N21):
    // an imported Race Results participant has no number. Without this
    // filter the sms_queue insert trips its own NOT NULL column, and since
    // that insert is one statement the whole announcement is lost —
    // including the messages to participants who do have a number.
    vi.mocked(requireTenantAdmin).mockResolvedValue({
      user: { id: 'admin-1' },
      role: 'tenant_admin',
    } as never)
    const recipientsBuilder = chain({ data: [], error: null })
    const insertBuilder = chain({ data: { id: 'ann-1' }, error: null })
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(openEvent())
      .mockReturnValueOnce(recipientsBuilder)
      .mockReturnValueOnce(insertBuilder)
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ from: withTenant(fromMock) } as never)

    await POST(makeRequest({ tenantId: TENANT_ID, channel: 'participants', body: 'Hej!' }))

    expect(recipientsBuilder.not).toHaveBeenCalledWith('phone', 'is', null)
  })

  it('never enqueues an SMS row for a recipient with a null phone', async () => {
    // Belt to the query filter's braces: if the filter above is ever
    // dropped, the enqueue must still not hand a null to sms_queue. Mirrors
    // the narrowing in the route rather than trusting PostgREST alone.
    vi.mocked(requireTenantAdmin).mockResolvedValue({
      user: { id: 'admin-1' },
      role: 'tenant_admin',
    } as never)
    const recipientsBuilder = chain({
      data: [{ phone: '+46700000001' }, { phone: null }],
      error: null,
    })
    const insertBuilder = chain({ data: { id: 'ann-1' }, error: null })
    const queueBuilder = chain({ data: null, error: null })
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(openEvent())
      .mockReturnValueOnce(recipientsBuilder)
      .mockReturnValueOnce(insertBuilder)
      .mockReturnValue(queueBuilder)
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ from: withTenant(fromMock) } as never)

    await POST(makeRequest({ tenantId: TENANT_ID, channel: 'participants', body: 'Hej!' }))

    expect(queueBuilder.insert).toHaveBeenCalledWith([
      expect.objectContaining({ recipient_phone: '+46700000001' }),
    ])
  })

  it('returns 500 and skips insert/enqueue when the recipients fetch fails', async () => {
    vi.mocked(requireTenantAdmin).mockResolvedValue({
      user: { id: 'admin-1' },
      role: 'tenant_admin',
    } as never)
    const fromMock = vi.fn().mockReturnValueOnce(chain({ data: null, error: { message: 'boom' } }))
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ from: withTenant(fromMock) } as never)

    const res = await POST(makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'Hej!' }))

    expect(res.status).toBe(500)
    expect(fromMock).toHaveBeenCalledTimes(1)
  })

  it('inserts the announcement and enqueues sms_queue rows for every recipient', async () => {
    vi.mocked(requireTenantAdmin).mockResolvedValue({
      user: { id: 'admin-1' },
      role: 'tenant_admin',
    } as never)
    const recipientsBuilder = chain({
      data: [{ phone: '46701111111' }, { phone: '46702222222' }],
      error: null,
    })
    const insertBuilder = chain({ data: { id: 'ann-1' }, error: null })
    const queueBuilder = chain({ error: null })
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(recipientsBuilder)
      .mockReturnValueOnce(insertBuilder)
      .mockReturnValueOnce(queueBuilder)
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ from: withTenant(fromMock) } as never)

    const res = await POST(makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'Hej!' }))
    const responseBody = await res.json()

    expect(res.status).toBe(202)
    expect(responseBody).toEqual({ announcementId: 'ann-1', queued: 2 })

    expect(insertBuilder.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        tenant_id: TENANT_ID,
        channel: 'officials',
        body: 'Hej!',
        sms_sent: false,
      })
    )

    expect(fromMock).toHaveBeenNthCalledWith(3, 'sms_queue')
    expect(queueBuilder.insert).toHaveBeenCalledWith([
      { tenant_id: TENANT_ID, announcement_id: 'ann-1', recipient_phone: '46701111111' },
      { tenant_id: TENANT_ID, announcement_id: 'ann-1', recipient_phone: '46702222222' },
    ])
  })

  it('does not touch sms_queue when there are no recipients', async () => {
    vi.mocked(requireTenantAdmin).mockResolvedValue({
      user: { id: 'admin-1' },
      role: 'tenant_admin',
    } as never)
    const recipientsBuilder = chain({ data: [], error: null })
    const insertBuilder = chain({ data: { id: 'ann-1' }, error: null })
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(recipientsBuilder)
      .mockReturnValueOnce(insertBuilder)
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ from: withTenant(fromMock) } as never)

    const res = await POST(makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'Hej!' }))
    const responseBody = await res.json()

    expect(res.status).toBe(202)
    expect(responseBody).toEqual({ announcementId: 'ann-1', queued: 0 })
    expect(fromMock).toHaveBeenCalledTimes(2)
  })

  it('returns 500 when enqueueing sms_queue rows fails', async () => {
    vi.mocked(requireTenantAdmin).mockResolvedValue({
      user: { id: 'admin-1' },
      role: 'tenant_admin',
    } as never)
    const recipientsBuilder = chain({ data: [{ phone: '46701111111' }], error: null })
    const insertBuilder = chain({ data: { id: 'ann-1' }, error: null })
    const queueBuilder = chain({ error: { message: 'boom' } })
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(recipientsBuilder)
      .mockReturnValueOnce(insertBuilder)
      .mockReturnValueOnce(queueBuilder)
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ from: withTenant(fromMock) } as never)

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    restoreConsoleError = () => consoleErrorSpy.mockRestore()

    const res = await POST(makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'Hej!' }))

    expect(res.status).toBe(500)
  })

  // SEC-07
  it('logs an announcement_published audit event after sms_queue insert succeeds', async () => {
    vi.mocked(requireTenantAdmin).mockResolvedValue({
      user: { id: 'admin-1' },
      role: 'tenant_admin',
    } as never)
    const recipientsBuilder = chain({
      data: [{ phone: '46701111111' }, { phone: '46702222222' }],
      error: null,
    })
    const insertBuilder = chain({ data: { id: 'ann-1' }, error: null })
    const queueBuilder = chain({ error: null })
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(recipientsBuilder)
      .mockReturnValueOnce(insertBuilder)
      .mockReturnValueOnce(queueBuilder)
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ from: withTenant(fromMock) } as never)

    await POST(makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'Hej!' }))

    expect(logAuditEvent).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      actorUserId: 'admin-1',
      actorRole: 'tenant_admin',
      action: 'announcement_published',
      targetType: 'announcement',
      targetId: 'ann-1',
      detail: { channel: 'officials', recipientCount: 2, queued: true, sms: true },
    })
  })

  it('logs an audit event with recipientCount 0 when there are no recipients', async () => {
    vi.mocked(requireTenantAdmin).mockResolvedValue({
      user: { id: 'admin-1' },
      role: 'tenant_admin',
    } as never)
    const recipientsBuilder = chain({ data: [], error: null })
    const insertBuilder = chain({ data: { id: 'ann-1' }, error: null })
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(recipientsBuilder)
      .mockReturnValueOnce(insertBuilder)
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ from: withTenant(fromMock) } as never)

    await POST(makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'Hej!' }))

    expect(logAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: { channel: 'officials', recipientCount: 0, queued: true, sms: true },
      })
    )
  })

  it('does not log an audit event when the announcement insert fails', async () => {
    vi.mocked(requireTenantAdmin).mockResolvedValue({
      user: { id: 'admin-1' },
      role: 'tenant_admin',
    } as never)
    const recipientsBuilder = chain({ data: [], error: null })
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(recipientsBuilder)
      .mockReturnValueOnce(chain({ data: null, error: { message: 'boom' } }))
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ from: withTenant(fromMock) } as never)

    await POST(makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'Hej!' }))

    expect(logAuditEvent).not.toHaveBeenCalled()
  })

  it('logs an audit event with queued: false when the sms_queue enqueue fails', async () => {
    vi.mocked(requireTenantAdmin).mockResolvedValue({
      user: { id: 'admin-1' },
      role: 'tenant_admin',
    } as never)
    const recipientsBuilder = chain({ data: [{ phone: '46701111111' }], error: null })
    const insertBuilder = chain({ data: { id: 'ann-1' }, error: null })
    const queueBuilder = chain({ error: { message: 'boom' } })
    const fromMock = vi
      .fn()
      .mockReturnValueOnce(recipientsBuilder)
      .mockReturnValueOnce(insertBuilder)
      .mockReturnValueOnce(queueBuilder)
    vi.mocked(createSupabaseServerClient).mockResolvedValue({ from: withTenant(fromMock) } as never)

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    restoreConsoleError = () => consoleErrorSpy.mockRestore()

    const res = await POST(makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'Hej!' }))

    expect(res.status).toBe(500)
    expect(logAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: { channel: 'officials', recipientCount: 1, queued: false, sms: true },
      })
    )
  })

  // N31: push goes in addition to the SMS, to the event's officials only.
  describe('push (N31)', () => {
    function publishWith(
      queueResult: unknown,
      channel: 'officials' | 'participants' = 'officials'
    ) {
      vi.mocked(requireTenantAdmin).mockResolvedValue({
        user: { id: 'admin-1' },
        role: 'tenant_admin',
      } as never)
      const fromMock = vi.fn()
      if (channel === 'participants') fromMock.mockReturnValueOnce(openEvent())
      fromMock
        .mockReturnValueOnce(chain({ data: [{ phone: '46701111111' }], error: null }))
        .mockReturnValueOnce(chain({ data: { id: 'ann-1' }, error: null }))
        .mockReturnValueOnce(chain(queueResult))
      vi.mocked(createSupabaseServerClient).mockResolvedValue({
        from: withTenant(fromMock),
      } as never)
    }

    it("pushes an officials announcement to the event's devices after responding", async () => {
      publishWith({ error: null })

      const res = await POST(
        makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'Hej!' })
      )
      expect(res.status).toBe(202)
      // Scheduled, not awaited: the response must not wait on a push service.
      expect(sendAnnouncementPush).not.toHaveBeenCalled()

      await runScheduledWork()
      expect(sendAnnouncementPush).toHaveBeenCalledWith({
        tenantId: TENANT_ID,
        eventId: 'event-1',
        body: 'Hej!',
      })
    })

    // Push to participants is not in v1.5 (N44 left it open; N31 sends to
    // officials only).
    it('does not push a participants announcement', async () => {
      publishWith({ error: null }, 'participants')

      await POST(makeRequest({ tenantId: TENANT_ID, channel: 'participants', body: 'Hej!' }))
      await runScheduledWork()

      expect(sendAnnouncementPush).not.toHaveBeenCalled()
    })

    // The admin retries a 500, which publishes again; pushing here as well
    // would deliver the same announcement twice.
    it('does not push when the SMS enqueue fails', async () => {
      publishWith({ error: { message: 'boom' } })
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      restoreConsoleError = () => consoleErrorSpy.mockRestore()

      const res = await POST(
        makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'Hej!' })
      )
      await runScheduledWork()

      expect(res.status).toBe(500)
      expect(sendAnnouncementPush).not.toHaveBeenCalled()
    })
  })

  // N88 (P6): Standard includes SMS for official invitations only.
  describe('Standard tier', () => {
    function publishOnStandard() {
      tenantTier = 'standard'
      vi.mocked(requireTenantAdmin).mockResolvedValue({
        user: { id: 'admin-1' },
        role: 'tenant_admin',
      } as never)
      const recipientsBuilder = chain({
        data: [{ phone: '46701111111' }, { phone: '46702222222' }],
        error: null,
      })
      const insertBuilder = chain({ data: { id: 'ann-1' }, error: null })
      const fromMock = vi
        .fn()
        .mockReturnValueOnce(recipientsBuilder)
        .mockReturnValueOnce(insertBuilder)
      vi.mocked(createSupabaseServerClient).mockResolvedValue({
        from: withTenant(fromMock),
      } as never)
      return { fromMock, insertBuilder }
    }

    it('publishes the announcement but queues no SMS', async () => {
      const { fromMock, insertBuilder } = publishOnStandard()

      const res = await POST(
        makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'Hej!' })
      )

      expect(res.status).toBe(202)
      expect(await res.json()).toEqual({ announcementId: 'ann-1', queued: 0 })
      // Officials still read it in the app (ANN-01).
      expect(insertBuilder.insert).toHaveBeenCalled()
      expect(fromMock).not.toHaveBeenCalledWith('sms_queue')
    })

    it('records in the audit log that no SMS went out', async () => {
      publishOnStandard()

      await POST(makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'Hej!' }))

      expect(logAuditEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          detail: { channel: 'officials', recipientCount: 2, queued: true, sms: false },
        })
      )
    })

    // The web-message half of P6: push is not tier-gated (N31, not in N88).
    it('still pushes to the officials', async () => {
      publishOnStandard()

      await POST(makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'Hej!' }))
      await runScheduledWork()

      expect(sendAnnouncementPush).toHaveBeenCalled()
    })
  })

  it('answers 500 without recording anything when the tier cannot be read', async () => {
    // Guessing either way is wrong: "no SMS" silently drops a Premium
    // tenant's texts, "SMS" bills a Standard tenant for what it excludes.
    tenantReadError = { message: 'boom' }
    tenantTier = null
    vi.mocked(requireTenantAdmin).mockResolvedValue({
      user: { id: 'admin-1' },
      role: 'tenant_admin',
    } as never)
    const fromMock = vi.fn()
    vi.mocked(createSupabaseServerClient).mockResolvedValue({
      from: withTenant(fromMock),
    } as never)

    const res = await POST(makeRequest({ tenantId: TENANT_ID, channel: 'officials', body: 'Hej!' }))

    expect(res.status).toBe(500)
    expect(fromMock).not.toHaveBeenCalled()
  })
})
