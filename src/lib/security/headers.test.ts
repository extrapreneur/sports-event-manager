import { describe, expect, it } from 'vitest'
import { buildCsp, buildSecurityHeaders, sentryCspReportUri } from './headers'

const PROD = {
  supabaseUrl: 'https://abcdefgh.supabase.co',
  sentryDsn: 'https://publickey123@o4501.ingest.de.sentry.io/4502',
  sentryEnvironment: 'production',
  isDev: false,
}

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
    const csp = buildCsp(PROD)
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
    const csp = buildCsp(PROD)
    expect(directive(csp, 'frame-ancestors')).toEqual(["'none'"])
    expect(directive(csp, 'object-src')).toEqual(["'none'"])
    expect(directive(csp, 'base-uri')).toEqual(["'self'"])
    expect(directive(csp, 'form-action')).toEqual(["'self'"])
  })

  it("adds 'unsafe-eval' only in dev", () => {
    expect(directive(buildCsp(PROD), 'script-src')).not.toContain("'unsafe-eval'")
    expect(directive(buildCsp({ ...PROD, isDev: true }), 'script-src')).toContain("'unsafe-eval'")
  })

  it('upgrades insecure requests only against an https backend', () => {
    expect(directive(buildCsp(PROD), 'upgrade-insecure-requests')).toEqual([])
    const local = buildCsp({ ...PROD, supabaseUrl: 'http://127.0.0.1:54321' })
    expect(directive(local, 'upgrade-insecure-requests')).toBeUndefined()
    expect(directive(local, 'connect-src')).toContain('ws://127.0.0.1:54321')
  })

  it('reports to Sentry when there is a DSN, and has no report-uri without one', () => {
    expect(directive(buildCsp(PROD), 'report-uri')?.[0]).toMatch(/\/api\/4502\/security\//)
    expect(directive(buildCsp({ ...PROD, sentryDsn: undefined }), 'report-uri')).toBeUndefined()
  })

  it('survives a missing Supabase URL without emitting empty sources', () => {
    const csp = buildCsp({ isDev: true })
    expect(csp).not.toMatch(/null|undefined|false/)
    expect(directive(csp, 'connect-src')).toEqual(["'self'"])
  })
})

describe('buildSecurityHeaders', () => {
  const keys = (h: { key: string }[]) => h.map((x) => x.key)

  it('ships the CSP as Report-Only until enforced', () => {
    expect(keys(buildSecurityHeaders({ ...PROD, enforceCsp: false }))).toContain(
      'Content-Security-Policy-Report-Only'
    )
    const enforced = keys(buildSecurityHeaders({ ...PROD, enforceCsp: true }))
    expect(enforced).toContain('Content-Security-Policy')
    expect(enforced).not.toContain('Content-Security-Policy-Report-Only')
  })

  it('always sends X-Frame-Options, since Report-Only frame-ancestors is ignored', () => {
    const headers = buildSecurityHeaders({ ...PROD, enforceCsp: false })
    expect(headers).toContainEqual({ key: 'X-Frame-Options', value: 'DENY' })
    expect(headers).toContainEqual({ key: 'X-Content-Type-Options', value: 'nosniff' })
  })

  it('sends HSTS outside dev only', () => {
    expect(keys(buildSecurityHeaders({ ...PROD, enforceCsp: false }))).toContain(
      'Strict-Transport-Security'
    )
    expect(keys(buildSecurityHeaders({ ...PROD, isDev: true, enforceCsp: false }))).not.toContain(
      'Strict-Transport-Security'
    )
  })

  it('never sets Cross-Origin-Opener-Policy (the tournament app needs window.opener)', () => {
    expect(keys(buildSecurityHeaders({ ...PROD, enforceCsp: true }))).not.toContain(
      'Cross-Origin-Opener-Policy'
    )
  })
})
