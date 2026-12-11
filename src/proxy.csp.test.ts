import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@supabase/ssr', () => ({ createServerClient: vi.fn() }))

import { createServerClient } from '@supabase/ssr'
import { enforceCsp } from '@/lib/security/headers'
import { proxy } from './proxy'

// N83. Next reads the nonce from the CSP header of the FORWARDED REQUEST, not
// from the response. NextResponse.next({ request: { headers } }) carries the
// forwarded headers on the response as x-middleware-request-<name>, which is
// what these tests read.
const CSP_HEADER = enforceCsp ? 'content-security-policy' : 'content-security-policy-report-only'
const FORWARDED_CSP = `x-middleware-request-${CSP_HEADER}`

/** No session: getClaims returns nothing and setAll never fires. */
function mockNoSession() {
  vi.mocked(createServerClient).mockImplementation(
    () =>
      ({
        auth: { getClaims: vi.fn(() => Promise.resolve({ data: null, error: null })) },
      }) as never
  )
}

/** A refreshed session: getClaims rotates the cookie through setAll. */
function mockSessionRefresh(cookie: { name: string; value: string }) {
  vi.mocked(createServerClient).mockImplementation(
    (_url, _key, options) =>
      ({
        auth: {
          getClaims: vi.fn(async () => {
            options.cookies.setAll?.([{ ...cookie, options: { path: '/' } }], {})
            return { data: { claims: { sub: 'user-1' } }, error: null }
          }),
        },
      }) as never
  )
}

/** A failed refresh: setAll clears the cookie and getClaims returns no user. */
function mockSessionCleared(name: string) {
  vi.mocked(createServerClient).mockImplementation(
    (_url, _key, options) =>
      ({
        auth: {
          getClaims: vi.fn(async () => {
            options.cookies.setAll?.([{ name, value: '', options: { path: '/', maxAge: 0 } }], {})
            return { data: null, error: null }
          }),
        },
      }) as never
  )
}

function nonceIn(csp: string | null): string | undefined {
  return csp?.match(/'nonce-([^']+)'/)?.[1]
}

function requestFor(pathname: string) {
  return new NextRequest(`http://localhost${pathname}`)
}

beforeEach(() => {
  vi.mocked(createServerClient).mockReset()
  mockNoSession()
})

describe('proxy — CSP on the auth responses', () => {
  // None of these renders HTML itself; the header is there for consistency
  // with every other response past the early returns (N83 plan §3.2).
  it('sets the CSP on the 401 for an API path without a session', async () => {
    const res = await proxy(requestFor('/api/tenants'))

    expect(res.status).toBe(401)
    expect(nonceIn(res.headers.get(CSP_HEADER))).toBeTruthy()
  })

  it('sets the CSP on the redirect to /login', async () => {
    const res = await proxy(requestFor('/dashboard'))

    expect(res.headers.get('location')).toBe('http://localhost/login')
    expect(nonceIn(res.headers.get(CSP_HEADER))).toBeTruthy()
  })

  it('sets the CSP on the redirect away from /login for a signed-in user', async () => {
    mockSessionRefresh({ name: 'sb-test-auth-token', value: 'rotated' })

    const res = await proxy(requestFor('/login'))

    expect(res.headers.get('location')).toBe('http://localhost/')
    expect(nonceIn(res.headers.get(CSP_HEADER))).toBeTruthy()
  })
})

describe('proxy — session cookies on the auth responses (B49)', () => {
  // setAll writes the rotated or cleared cookies onto supabaseResponse. A
  // response built here instead must carry them, or the browser keeps a
  // refresh token Supabase has already rotated.
  it('carries the rotated cookie on the redirect away from /login', async () => {
    mockSessionRefresh({ name: 'sb-test-auth-token', value: 'rotated' })

    const res = await proxy(requestFor('/login'))

    expect(res.headers.get('location')).toBe('http://localhost/')
    expect(res.cookies.get('sb-test-auth-token')?.value).toBe('rotated')
  })

  it('carries the cleared cookie on the redirect to /login', async () => {
    mockSessionCleared('sb-test-auth-token')

    const res = await proxy(requestFor('/dashboard'))

    expect(res.headers.get('location')).toBe('http://localhost/login')
    expect(res.cookies.get('sb-test-auth-token')).toMatchObject({ value: '', maxAge: 0 })
  })

  it('carries the cleared cookie on the 401 for an API path', async () => {
    mockSessionCleared('sb-test-auth-token')

    const res = await proxy(requestFor('/api/tenants'))

    expect(res.status).toBe(401)
    expect(res.cookies.get('sb-test-auth-token')).toMatchObject({ value: '', maxAge: 0 })
  })
})

describe('proxy — early returns get no CSP', () => {
  // These paths return before the nonce is made (the health paths must run
  // before anything that can fail on bad env). All are route handlers that
  // never render HTML, so they need no nonce.
  it.each([
    '/api/health',
    '/api/health/live',
    '/api/cron/sms-worker',
    '/.well-known/jwks.json',
    '/api/internal/events/0b8a3c3e-6f1d-4c55-9a43-0f5e2b7d9a11/officials',
    '/api/auth/send-otp',
    '/api/auth/verify-otp',
    '/api/claim/send-otp',
    '/api/auth/send-sms-hook',
  ])('%s', async (pathname) => {
    const res = await proxy(requestFor(pathname))

    expect(res.headers.has(CSP_HEADER)).toBe(false)
    expect(res.headers.has(FORWARDED_CSP)).toBe(false)
    expect(createServerClient).not.toHaveBeenCalled()
  })
})

describe('proxy — nonce CSP on the pass-through response', () => {
  // The trap: the response made at the top of proxy() forwards no nonce.
  // Without a session refresh, setAll never replaces it, so the final return
  // must still be a response that forwards the nonce.
  it('forwards the nonce in the request CSP without a session refresh', async () => {
    const res = await proxy(requestFor('/privacy'))

    const responseNonce = nonceIn(res.headers.get(CSP_HEADER))
    expect(responseNonce).toBeTruthy()
    expect(nonceIn(res.headers.get(FORWARDED_CSP))).toBe(responseNonce)
  })

  // setAll replaces the pass-through response. The replacement must forward
  // the nonce too, and the rotated cookie with it, or the page renders with
  // the stale session.
  it('forwards the nonce and the refreshed cookie after a session refresh', async () => {
    mockSessionRefresh({ name: 'sb-test-auth-token', value: 'rotated' })

    const res = await proxy(requestFor('/dashboard'))

    const responseNonce = nonceIn(res.headers.get(CSP_HEADER))
    expect(responseNonce).toBeTruthy()
    expect(nonceIn(res.headers.get(FORWARDED_CSP))).toBe(responseNonce)
    expect(res.headers.get('x-middleware-request-cookie')).toContain('sb-test-auth-token=rotated')
    expect(res.cookies.get('sb-test-auth-token')?.value).toBe('rotated')
  })

  it('makes a fresh nonce for every request', async () => {
    const first = nonceIn((await proxy(requestFor('/privacy'))).headers.get(CSP_HEADER))
    const second = nonceIn((await proxy(requestFor('/privacy'))).headers.get(CSP_HEADER))

    expect(first).toBeTruthy()
    expect(second).toBeTruthy()
    expect(first).not.toBe(second)
  })

  it('sends only the header that enforceCsp selects', async () => {
    const res = await proxy(requestFor('/privacy'))
    const other = enforceCsp ? 'content-security-policy-report-only' : 'content-security-policy'

    expect(res.headers.has(CSP_HEADER)).toBe(true)
    expect(res.headers.has(other)).toBe(false)
    expect(res.headers.has(`x-middleware-request-${other}`)).toBe(false)
  })
})
