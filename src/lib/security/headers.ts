/**
 * Security response headers (B33, security review 2026-12-02 finding M1).
 *
 * Imported by next.config.ts, so this module must stay dependency-free: no
 * '@/' aliases, no server-only imports. It is evaluated at `next build`, which
 * is why the inputs are the NEXT_PUBLIC_* values the Dockerfile passes as
 * build args, not runtime env.
 *
 * WHY THE CSP IS STATIC (NO NONCE)
 * A nonce-based CSP would forbid 'unsafe-inline' scripts, but Next can only
 * apply a nonce to dynamically rendered pages, and src/proxy.ts returns early
 * for several paths. A static policy still closes the parts that matter most
 * here: framing, plugins, <base> hijacking, form posts and every connect/img
 * origin. Moving to a nonce is a separate step if it is ever wanted.
 *
 * ROLLOUT AND THE enforceCsp SWITCH
 * A wrong directive breaks login or scheduling for everyone, so the CSP
 * first shipped as Report-Only (PR #469). Prod was walked through on
 * 2026-12-03 with no reports in Sentry and nothing in the browser console,
 * then enforced. Violations still report to Sentry (security endpoint
 * derived from the DSN). When adding a new external origin, set
 * `enforceCsp` back to false in next.config.ts to trial it if unsure.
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
  enforceCsp: boolean
}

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

export function buildCsp(input: Omit<SecurityHeaderInput, 'enforceCsp'>): string {
  const supabase = originOf(input.supabaseUrl)
  const supabaseWs = supabase ? supabase.replace(/^http/, 'ws') : null
  const reportUri = sentryCspReportUri(input.sentryDsn, input.sentryEnvironment)

  const directives: [string, ...(string | null | false)[]][] = [
    ['default-src', "'self'"],
    // 'unsafe-inline': Next's inline bootstrap scripts, see the header comment.
    // 'unsafe-eval' only in dev, where React uses eval for error stacks.
    ['script-src', "'self'", "'unsafe-inline'", input.isDev && "'unsafe-eval'"],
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

export function buildSecurityHeaders(input: SecurityHeaderInput): Header[] {
  const headers: Header[] = [
    {
      key: input.enforceCsp ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only',
      value: buildCsp(input),
    },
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
