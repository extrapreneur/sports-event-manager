import { describe, expect, it } from 'vitest'
import {
  buildCsp,
  buildSecurityHeaders,
  buildStaticCsp,
  enforceCsp,
  sentryCspReportUri,
} from './headers'

const PROD = {
  supabaseUrl: 'https://abcdefgh.supabase.co',
  sentryDsn: 'https://publickey123@o4501.ingest.de.sentry.io/4502',
  sentryEnvironment: 'production',
  isDev: false,
}

const NONCE = 'bm9uY2UtZm9yLXRlc3Q='
const CSP = { ...PROD, nonce: NONCE }

function directive(csp: string, name: string): string[] | undefined {
  const found = csp
    .split('; ')
    .map((d) => d.split(' '))
    .find(([n]) => n === name)
  return found?.slice(1)
}

describe('sentryCspReportUri', () => {
  it('derives the security endpoint from the DSN', () => {
    expect(sentryCspReportUri(PROD.sentryDsn, 'production')).toBe(
      'https://o4501.ingest.de.sentry.io/api/4502/security/?sentry_key=publickey123&sentry_environment=production'
    )
  })

  it('returns null without a usable DSN', () => {
    expect(sentryCspReportUri(undefined)).toBeNull()
    expect(sentryCspReportUri('')).toBeNull()
    expect(sentryCspReportUri('not a url')).toBeNull()
    expect(sentryCspReportUri('https://o1.ingest.sentry.io/4502')).toBeNull()
  })
})

describe('buildCsp', () => {
  it('allows Supabase for data and images, and nothing else external', () => {
    const csp = buildCsp(CSP)
    expect(directive(csp, 'connect-src')).toEqual([
      "'self'",
      'https://abcdefgh.supabase.co',
      'wss://abcdefgh.supabase.co',
    ])
    expect(directive(csp, 'img-src')).toEqual([
      "'self'",
      'data:',
      'blob:',
      'https://abcdefgh.supabase.co',
    ])
    expect(directive(csp, 'default-src')).toEqual(["'self'"])
  })

  it('blocks framing, plugins and foreign form posts', () => {
    const csp = buildCsp(CSP)
    expect(directive(csp, 'frame-ancestors')).toEqual(["'none'"])
    expect(directive(csp, 'object-src')).toEqual(["'none'"])
    expect(directive(csp, 'base-uri')).toEqual(["'self'"])
    expect(directive(csp, 'form-action')).toEqual(["'self'"])
  })

  it("allows scripts by nonce and 'strict-dynamic', not 'unsafe-inline'", () => {
    expect(directive(buildCsp(CSP), 'script-src')).toEqual([
      "'self'",
      `'nonce-${NONCE}'`,
      "'strict-dynamic'",
    ])
  })

  it("adds 'unsafe-eval' only in dev", () => {
    expect(directive(buildCsp(CSP), 'script-src')).not.toContain("'unsafe-eval'")
    expect(directive(buildCsp({ ...CSP, isDev: true }), 'script-src')).toEqual([
      "'self'",
      `'nonce-${NONCE}'`,
      "'strict-dynamic'",
      "'unsafe-eval'",
    ])
  })

  it('upgrades insecure requests only against an https backend', () => {
    expect(directive(buildCsp(CSP), 'upgrade-insecure-requests')).toEqual([])
    const local = buildCsp({ ...CSP, supabaseUrl: 'http://127.0.0.1:54321' })
    expect(directive(local, 'upgrade-insecure-requests')).toBeUndefined()
    expect(directive(local, 'connect-src')).toContain('ws://127.0.0.1:54321')
  })

  it('reports to Sentry when there is a DSN, and has no report-uri without one', () => {
    expect(directive(buildCsp(CSP), 'report-uri')?.[0]).toMatch(/\/api\/4502\/security\//)
    expect(directive(buildCsp({ ...CSP, sentryDsn: undefined }), 'report-uri')).toBeUndefined()
  })

  it('survives a missing Supabase URL without emitting empty sources', () => {
    const csp = buildCsp({ isDev: true, nonce: NONCE })
    expect(csp).not.toMatch(/null|undefined|false/)
    expect(directive(csp, 'connect-src')).toEqual(["'self'"])
  })
})

describe('buildStaticCsp', () => {
  it("adds 'unsafe-eval' only in dev", () => {
    expect(directive(buildStaticCsp(PROD), 'script-src')).not.toContain("'unsafe-eval'")
    expect(directive(buildStaticCsp({ ...PROD, isDev: true }), 'script-src')).toEqual([
      "'self'",
      "'unsafe-inline'",
      "'unsafe-eval'",
    ])
  })
})

describe('buildSecurityHeaders', () => {
  const keys = (h: { key: string }[]) => h.map((x) => x.key)

  // Kept after the N83 flip: the proxy's nonce policy replaces this one on pages,
  // and it stays the fallback for proxy early returns and matcher-excluded files.
  it('emits the static B33 policy as the config fallback', () => {
    const headers = buildSecurityHeaders(PROD)
    const csp = headers.find((h) => h.key === 'Content-Security-Policy')
    expect(csp?.value).toBe(buildStaticCsp(PROD))
    expect(keys(headers)).not.toContain('Content-Security-Policy-Report-Only')
    expect(directive(csp!.value, 'script-src')).toEqual(["'self'", "'unsafe-inline'"])
    expect(directive(csp!.value, 'connect-src')).toContain('https://abcdefgh.supabase.co')
    expect(directive(csp!.value, 'form-action')).toEqual(["'self'"])
    expect(directive(csp!.value, 'object-src')).toEqual(["'none'"])
    expect(directive(csp!.value, 'base-uri')).toEqual(["'self'"])
  })

  it('always sends X-Frame-Options, since Report-Only frame-ancestors is ignored', () => {
    const headers = buildSecurityHeaders(PROD)
    expect(headers).toContainEqual({ key: 'X-Frame-Options', value: 'DENY' })
    expect(headers).toContainEqual({ key: 'X-Content-Type-Options', value: 'nosniff' })
  })

  it('sends HSTS outside dev only', () => {
    expect(keys(buildSecurityHeaders(PROD))).toContain('Strict-Transport-Security')
    expect(keys(buildSecurityHeaders({ ...PROD, isDev: true }))).not.toContain(
      'Strict-Transport-Security'
    )
  })

  it('never sets Cross-Origin-Opener-Policy (the tournament app needs window.opener)', () => {
    expect(keys(buildSecurityHeaders(PROD))).not.toContain('Cross-Origin-Opener-Policy')
  })
})

describe('enforceCsp', () => {
  // N83 PR 2: Report-Only ran clean on dev and prod (2026-12-10), so the
  // nonce policy is enforced. Set back to false only to trial a new origin.
  it('is on: the nonce policy is enforced', () => {
    expect(enforceCsp).toBe(true)
  })
})
