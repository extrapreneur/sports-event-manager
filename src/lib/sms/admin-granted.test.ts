import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import twilio from 'twilio'
import { buildAdminGrantedSms, buildTenantAdminLink, sendAdminGrantedSms } from './admin-granted'
import { recordSmsUsage } from './usage'
import { logger } from '@/lib/logger'

const messagesCreate = vi.fn()
vi.mock('twilio', () => ({
  default: vi.fn(() => ({ messages: { create: messagesCreate } })),
}))

vi.mock('./usage', () => ({
  recordSmsUsage: vi.fn(),
}))

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const TENANT_ID = '11111111-1111-1111-1111-111111111111'
const USER_ID = '22222222-2222-2222-2222-222222222222'
const URL = 'https://app.example.com/viadal/admin'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('buildAdminGrantedSms', () => {
  it('names the person, the tenant and the role', () => {
    const body = buildAdminGrantedSms({ name: 'Anna', tenant: 'Viadal', url: URL })

    expect(body).toContain('Hi Anna')
    expect(body).toContain('Viadal')
    expect(body).toContain('admin')
  })

  it('carries the link', () => {
    expect(buildAdminGrantedSms({ name: 'Anna', tenant: 'Viadal', url: URL })).toContain(URL)
  })

  // Sign-in is SMS OTP: the number the message arrived on is the credential.
  it('says which number to sign in with', () => {
    expect(buildAdminGrantedSms({ name: 'Anna', tenant: 'Viadal', url: URL })).toContain(
      'this phone number'
    )
  })

  // ensure_admin_roster_row uses the phone as the name when the auth user has none.
  it.each([null, undefined, '', '  ', '46701234567', '+46701234567'])(
    'drops the greeting when the name is %j',
    (name) => {
      const body = buildAdminGrantedSms({ name, tenant: 'Viadal', url: URL })

      expect(body.startsWith('You are now an admin for Viadal.')).toBe(true)
      expect(body).not.toMatch(/undefined|null|4670/)
    }
  )

  // A curly quote or en dash forces UCS-2 and cuts the segment to 70 characters.
  it('stays plain ASCII so the message is GSM-7', () => {
    const body = buildAdminGrantedSms({ name: 'Anna', tenant: 'Viadal', url: URL })

    expect(body).toMatch(/^[\x20-\x7e]*$/)
  })

  it('fits one segment with a realistic name, tenant and link', () => {
    const body = buildAdminGrantedSms({
      name: 'Anna-Karin Andersson',
      tenant: 'Viadal Skidklubb',
      url: 'https://viadalevent.se/viadal-skidklubb/admin',
    })

    expect(body.length).toBeLessThanOrEqual(160)
  })
})

describe('buildTenantAdminLink', () => {
  it('points at the tenant admin home', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example.com')

    expect(buildTenantAdminLink('viadal')).toBe(URL)
  })

  it('returns null when the origin cannot produce a working link', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '')

    expect(buildTenantAdminLink('viadal')).toBeNull()
  })
})

describe('sendAdminGrantedSms', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example.com')
    vi.stubEnv('TWILIO_PHONE_NUMBER', '+15550001111')
    messagesCreate.mockResolvedValue({ sid: 'SM1', numSegments: '1' })
    vi.mocked(twilio).mockReturnValue({ messages: { create: messagesCreate } } as never)
  })

  type Result = { data?: unknown; error?: unknown }

  function chain(result: Result) {
    const builder: Record<string, unknown> = {}
    for (const method of ['select', 'eq', 'neq', 'order', 'limit']) {
      builder[method] = vi.fn(() => builder)
    }
    builder.maybeSingle = vi.fn(() =>
      Promise.resolve({ data: result.data ?? null, error: result.error ?? null })
    )
    return builder
  }

  const OFFICIAL = { name: 'Anna', phone: '46701234567', sms_opt_out: false }
  const TENANT = { slug: 'viadal', name: 'Viadal', tier: 'standard', sms_sender_id: null }

  function serviceWith({
    official = { data: OFFICIAL },
    tenant = { data: TENANT },
  }: { official?: Result; tenant?: Result } = {}) {
    const chains = { officials: chain(official), tenants: chain(tenant) }
    return {
      chains,
      from: vi.fn((table: 'officials' | 'tenants') => chains[table]),
    }
  }

  async function send(service: ReturnType<typeof serviceWith>) {
    await sendAdminGrantedSms({
      service: service as never,
      tenantId: TENANT_ID,
      userId: USER_ID,
      op: 'test',
    })
  }

  it('texts the roster phone in E.164 and records the send', async () => {
    await send(serviceWith())

    expect(messagesCreate).toHaveBeenCalledWith({
      body: buildAdminGrantedSms({ name: 'Anna', tenant: 'Viadal', url: URL }),
      from: '+15550001111',
      to: '+46701234567',
    })
    expect(recordSmsUsage).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT_ID, kind: 'admin_granted', status: 'sent' })
    )
  })

  // Same lookup as ensure_admin_roster_row: this user's newest live row in this tenant.
  it("reads this user's non-removed roster row in this tenant", async () => {
    const service = serviceWith()
    await send(service)

    const officials = service.chains.officials
    expect(officials.eq).toHaveBeenCalledWith('tenant_id', TENANT_ID)
    expect(officials.eq).toHaveBeenCalledWith('user_id', USER_ID)
    expect(officials.neq).toHaveBeenCalledWith('invite_status', 'removed')
  })

  it("sends from the tenant's own sender name when the tier allows it (N13)", async () => {
    await send(
      serviceWith({
        tenant: { data: { ...TENANT, tier: 'professional', sms_sender_id: 'Viadal' } },
      })
    )

    expect(messagesCreate).toHaveBeenCalledWith(expect.objectContaining({ from: 'Viadal' }))
  })

  it('does not send to someone who has opted out of SMS', async () => {
    await send(serviceWith({ official: { data: { ...OFFICIAL, sms_opt_out: true } } }))

    expect(messagesCreate).not.toHaveBeenCalled()
    expect(recordSmsUsage).not.toHaveBeenCalled()
  })

  it('does not send when there is no roster row, and logs it', async () => {
    await send(serviceWith({ official: { data: null } }))

    expect(messagesCreate).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalled()
  })

  it('does not send when the roster read fails', async () => {
    await send(serviceWith({ official: { error: { message: 'boom', code: 'XX000' } } }))

    expect(messagesCreate).not.toHaveBeenCalled()
  })

  // The slug is the link; without it there is nothing worth paying for.
  it('does not send when the tenant read fails', async () => {
    await send(serviceWith({ tenant: { error: { message: 'boom', code: 'XX000' } } }))

    expect(messagesCreate).not.toHaveBeenCalled()
  })

  it('does not send a dead link when the origin is misconfigured', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '')
    await send(serviceWith())

    expect(messagesCreate).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalled()
  })

  // The grant has already committed: a dead Twilio must not surface into it.
  it('records a failed send and does not throw when Twilio rejects', async () => {
    messagesCreate.mockRejectedValue(Object.assign(new Error('to +46701234567'), { code: 21211 }))

    await expect(send(serviceWith())).resolves.toBeUndefined()
    expect(recordSmsUsage).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'admin_granted', status: 'failed', message: null })
    )
    // Never the raw error: it echoes the phone number.
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain('46701234567')
  })

  it('does not throw when the client itself throws', async () => {
    const service = {
      from: vi.fn(() => {
        throw new Error('client down')
      }),
    }

    await expect(send(service as never)).resolves.toBeUndefined()
    expect(messagesCreate).not.toHaveBeenCalled()
  })
})
