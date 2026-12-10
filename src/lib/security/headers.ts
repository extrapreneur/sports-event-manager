/**
 * Security response headers (B33, security review 2026-12-02 finding M1).
 *
 * Two consumers. next.config.ts imports buildSecurityHeaders for the static
 * headers, so this module must stay dependency-free: no '@/' aliases, no
 * server-only imports. src/proxy.ts calls buildCsp on every request that gets
 * past its early returns.
 * next.config.ts reads the NEXT_PUBLIC_* values at `next build` (from the
 * Dockerfile's build args); the proxy bundle gets them inlined at build.
 *
 * WHERE THE CSP IS BUILT, AND WHY A NONCE (N83)
 * src/proxy.ts makes a nonce per request and sends the nonce policy itself;
 * Next puts the same nonce on its own inline and chunk scripts.
 * 'strict-dynamic' lets a nonced script load further scripts, so script-src
 * needs no 'unsafe-inline' and no list of chunks. The proxy's early returns
 * (health, cron, JWKS, engine, OTP) get only the static policy below: all are
 * route handlers that never render HTML.
 *
 * DURING THE TRIAL THE STATIC POLICY IS STILL THE ENFORCED ONE
 * While enforceCsp is false the nonce policy is Report-Only, so
 * buildSecurityHeaders keeps emitting the old B33 policy (buildStaticCsp,
 * script-src 'self' 'unsafe-inline') as the enforced Content-Security-Policy.
 * Browsers enforce one policy and report on the other independently, so
 * script origins, connect-src, img-src, form-action, base-uri and object-src
 * stay enforced throughout. The change that flips enforceCsp keeps
 * buildStaticCsp in next.config.ts and only flips enforceCsp. The proxy's
 * early returns, sw.js, the manifest and static files never reach the nonce
 * code, so the static policy stays their only CSP. On proxied responses the
 * proxy's Content-Security-Policy replaces the config one (same header name,
 * proxy value wins), so the nonce policy is the one a page gets.
 *
 * The nonce only works while every page renders dynamically. A statically
 * rendered page gets no nonce on its scripts, and 'strict-dynamic' blocks
 * them. Today the root layout reads the session, which keeps every page
 * dynamic; see the warning in src/app/layout.tsx.
 *
 * ROLLOUT AND THE enforceCsp SWITCH
 * A wrong directive breaks login or scheduling for everyone, so each CSP
 * change ships as Report-Only first. The static B33 policy did (PR #469,
 * enforced 2026-12-03); the nonce policy does the same. Violations report to
 * Sentry (security endpoint derived from the DSN). The switch is the
 * `enforceCsp` constant below; set it back to false to trial a new external
 * origin if unsure.
 *
 * WHAT IS DELIBERATELY NOT SET
 * - Cross-Origin-Opener-Policy: the tournament app is opened with
 *   window.open and asks this tab for fresh tokens through window.opener
 *   (ADR-0005 §7, src/lib/tournament/open-tournaments.ts). COOP would cut
 *   that link.
 * - HSTS preload: hard to undo; the plain max-age is enough.
 */

export type SecurityHeaderInput = {
  supabaseUrl?: string
  sentryDsn?: string
  sentryEnvironment?: string
  isDev: boolean
}

/** Enforced CSP when true, Content-Security-Policy-Report-Only when false. */
export const enforceCsp = false

export type Header = { key: string; value: string }

/** Origin (scheme + host + port) of a URL, or null if it does not parse. */
function originOf(url: string | undefined): string | null {
  if (!url) return null
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

/**
 * Sentry's CSP report endpoint for a DSN of the form
 * https://<key>@<host>/<projectId>. Null when there is no DSN (local dev),
 * in which case the policy simply has no report-uri.
 */
export function sentryCspReportUri(dsn: string | undefined, environment?: string): string | null {
  if (!dsn) return null
  try {
    const url = new URL(dsn)
    const projectId = url.pathname.replace(/^\/+/, '')
    if (!url.username || !projectId) return null
    const params = new URLSearchParams({ sentry_key: url.username })
    if (environment) params.set('sentry_environment', environment)
    return `${url.protocol}//${url.host}/api/${projectId}/security/?${params}`
  } catch {
    return null
  }
}

export type CspInput = SecurityHeaderInput & { nonce: string }

function buildPolicy(input: SecurityHeaderInput, scriptSrc: (string | false)[]): string {
  const supabase = originOf(input.supabaseUrl)
  const supabaseWs = supabase ? supabase.replace(/^http/, 'ws') : null
  const reportUri = sentryCspReportUri(input.sentryDsn, input.sentryEnvironment)

  const directives: [string, ...(string | null | false)[]][] = [
    ['default-src', "'self'"],
    // Script sources are the only part that differs between the nonce policy
    // and the static one, so the caller passes them in.
    ['script-src', ...scriptSrc],
    // HeroUI and framer-motion write inline style attributes.
    ['style-src', "'self'", "'unsafe-inline'"],
    // Avatars and tenant logos are plain <img> straight from Supabase Storage;
    // blob: for upload previews, data: for generated QR codes.
    ['img-src', "'self'", 'data:', 'blob:', supabase],
    // next/font self-hosts the fonts.
    ['font-src', "'self'", 'data:'],
    // The invite form uses the browser Supabase client. Sentry goes through
    // the same-origin /monitoring tunnel, so it needs no entry.
    ['connect-src', "'self'", supabase, supabaseWs],
    ['worker-src', "'self'"],
    ['manifest-src', "'self'"],
    ['frame-src', "'none'"],
    ['object-src', "'none'"],
    ['base-uri', "'self'"],
    ['form-action', "'self'"],
    ['frame-ancestors', "'none'"],
    // Only when the backend is https: on the local stack (http://127.0.0.1)
    // it would rewrite Supabase calls to an https port nothing listens on.
    ...(supabase?.startsWith('https:') ? [['upgrade-insecure-requests'] as [string]] : []),
    ...(reportUri ? [['report-uri', reportUri] as [string, string]] : []),
  ]

  return directives
    .map(([name, ...values]) => [name, ...values.filter(Boolean)].join(' '))
    .join('; ')
}

/**
 * The nonce policy (N83). 'strict-dynamic': scripts loaded by a nonced script
 * are trusted too, so Next's chunks need no allowlist. 'unsafe-eval' only in
 * dev, where React uses eval for error stacks.
 */
export function buildCsp(input: CspInput): string {
  return buildPolicy(input, [
    "'self'",
    `'nonce-${input.nonce}'`,
    "'strict-dynamic'",
    input.isDev && "'unsafe-eval'",
  ])
}

/**
 * The static B33 policy, enforced during the nonce trial. 'unsafe-inline' for
 * Next's inline bootstrap scripts, which a static header cannot nonce.
 */
export function buildStaticCsp(input: SecurityHeaderInput): string {
  return buildPolicy(input, ["'self'", "'unsafe-inline'", input.isDev && "'unsafe-eval'"])
}

export function buildSecurityHeaders(input: SecurityHeaderInput): Header[] {
  const headers: Header[] = [
    // Enforced while the nonce policy is Report-Only. Stays after the flip too,
    // as the policy for responses the proxy does not touch; see the module
    // comment.
    { key: 'Content-Security-Policy', value: buildStaticCsp(input) },
    // Browsers ignore frame-ancestors in a Report-Only policy, so this is
    // what stops clickjacking whenever the CSP is not enforced. Also covers
    // browsers without CSP level 2.
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    // Nothing in the app uses these. The claim photo is a plain file input,
    // which needs no camera permission.
    {
      key: 'Permissions-Policy',
      value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()',
    },
  ]

  // Azure's ingress does not add HSTS (checked with curl -I on 2026-12-03).
  // Not in dev: there is no https on localhost to pin.
  if (!input.isDev) {
    headers.push({ key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' })
  }

  return headers
}
