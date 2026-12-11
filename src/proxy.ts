import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { logger } from '@/lib/logger'
import { buildCsp, enforceCsp } from '@/lib/security/headers'

const ENGINE_OFFICIALS_PATH =
  /^\/api\/internal\/events\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/officials$/i

export async function proxy(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request })

  const { pathname } = request.nextUrl

  // Health check paths are exempt from auth — Azure probes hit these with
  // no Supabase session cookie. Kept as an explicit list of exact paths,
  // not a startsWith prefix, so a future /api/health/* route doesn't
  // become publicly reachable without anyone deciding it should be. Add
  // any new health path here explicitly rather than widening this to a
  // prefix match.
  //
  // Deliberately checked before createServerClient() is constructed below:
  // that constructor throws on a missing/malformed NEXT_PUBLIC_SUPABASE_*
  // env var, and this path must never fail for a reason external to the
  // app itself — that's the exact restart-loop failure mode
  // /api/health/live exists to prevent. Do not move this below the
  // Supabase client setup.
  if (pathname === '/api/health' || pathname === '/api/health/live') {
    return supabaseResponse
  }

  // Cron routes are called by pg_cron/pg_net (migration 0029), never by a
  // browser — they have no Supabase session cookie and authenticate via
  // CRON_SECRET inside the route handler itself instead. Checked before
  // createServerClient() for the same reason as the health block above.
  if (pathname.startsWith('/api/cron/')) {
    return supabaseResponse
  }

  // ADR-0005: the public keys the tournament engine validates Viadal's
  // tournament tokens with. Fetched by the engine's server, never with a
  // session, and public by design (public keys only). Exact path, like the
  // health checks above.
  if (pathname === '/.well-known/jwks.json') {
    return supabaseResponse
  }

  // ADR-0005 §6.2: the tournament engine fetches an event's officials server
  // to server, with TOURNAMENT_ENGINE_SECRET checked inside the route, never a
  // session. The path has the event id in it, so an exact string cannot match
  // it; the regex is anchored at both ends and allows a uuid and nothing else,
  // so no other /api/internal path is let through by it.
  if (ENGINE_OFFICIALS_PATH.test(pathname)) {
    return supabaseResponse
  }

  // F-SEC-08: these routes ARE the login flow (send/verify OTP) — by
  // definition there is no session yet when they're called, so they can't
  // require one. Their own rate limiting (checkLoginSendRateLimit/
  // checkLoginVerifyRateLimit) is the abuse guard here, not this middleware.
  // Exact paths, not a prefix, for the same reason as the health block above.
  //
  // /api/claim/send-otp (N40) is the claim form's code request: same shape,
  // a runner with no session yet, guarded by its own per-number and
  // per-claim-list limits. The rest of /api/claim/* runs after the code is
  // verified and stays behind the session check below.
  //
  // /api/auth/send-sms-hook (B14) is called by Supabase Auth itself, never
  // by a browser, and authenticates with the Standard Webhooks signature
  // inside the route. It must never be gated on a session: every sign-in
  // code goes through it.
  if (
    pathname === '/api/auth/send-otp' ||
    pathname === '/api/auth/verify-otp' ||
    pathname === '/api/claim/send-otp' ||
    pathname === '/api/auth/send-sms-hook'
  ) {
    return supabaseResponse
  }

  // N83: nonce-based CSP. A page returned early from above gets ONLY the old
  // static policy (from next.config.ts): no nonce, so it silently misses the
  // nonce policy. Any new early return must
  // therefore be non-HTML, or move below this point.
  //
  // Next reads the nonce from the CSP header of the FORWARDED REQUEST, not
  // from the response, so passThrough() sets it there as well. Every response
  // that can lead to a page must come from passThrough(): the one made at the
  // top of this function forwards no nonce, which is why supabaseResponse is
  // replaced here and setAll uses passThrough() too. withCsp() adds the
  // header the browser enforces; a response built here instead of
  // supabaseResponse goes through withSession(), which adds the cookies too.
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64')
  const csp = buildCsp({
    nonce,
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
    sentryDsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    sentryEnvironment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
    isDev: process.env.NODE_ENV === 'development',
  })
  const cspHeader = enforceCsp ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only'

  const passThrough = () => {
    const headers = new Headers(request.headers)
    // No x-nonce header: Next reads the nonce from the forwarded CSP header
    // below, and nothing in src reads it. Add x-nonce back together with its
    // first reader (next/script or an inline script).
    headers.set(cspHeader, csp)
    return NextResponse.next({ request: { headers } })
  }
  const withCsp = (response: NextResponse) => {
    response.headers.set(cspHeader, csp)
    return response
  }
  // B49: setAll writes rotated (or cleared) cookies onto supabaseResponse.
  // A response built here instead must carry them, or the browser keeps a
  // refresh token Supabase has already rotated. Reads supabaseResponse at
  // call time: setAll reassigns it.
  const withSession = (response: NextResponse) => {
    supabaseResponse.cookies.getAll().forEach((cookie) => response.cookies.set(cookie))
    return withCsp(response)
  }

  supabaseResponse = passThrough()

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          // After request.cookies.set: passThrough() copies the request
          // headers, so it must see the rotated cookies.
          supabaseResponse = passThrough()
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  // Establishes the session AND refreshes it — both still required for
  // @supabase/ssr, do not remove. Health and cron paths return above and never
  // reach this call: both are machine-called (Azure probes, pg_cron/pg_net) and
  // have no session to refresh, so skipping it for them is safe.
  //
  // getClaims() rather than getUser(): it verifies the JWT signature locally
  // against the project's ES256 signing keys instead of asking GoTrue, which
  // PERF-01 measured at 130 ms p50 under load versus 3 ms. The session refresh
  // this comment has always insisted on is preserved — getClaims() refreshes a
  // near-expiry token before validating it, and the setAll cookie writer above
  // is what persists the rotated cookie either way. It also falls back to the
  // same server call getUser() makes if a project is ever on a symmetric
  // secret, so this is a speed change, not a security one.
  //
  // getClaims() can throw instead of returning { error } — a token whose
  // segments are valid base64url but decode to non-JSON makes JSON.parse
  // throw a plain Error, which isAuthError() doesn't recognise. An
  // unparseable cookie (a forged token, or a truncated @supabase/ssr chunk)
  // must read as "no session", not crash the whole request.
  //
  // Still fail closed on any other thrown error (e.g. a network failure on
  // getClaims()'s fallback path) — but log it, so an auth-service outage
  // shows up as an error rate instead of looking identical to expired
  // sessions.
  const { data: claimsData } = await supabase.auth.getClaims().catch((thrown: unknown) => {
    logger.error('getClaims() threw in proxy', thrown)
    return { data: null }
  })
  const user = claimsData?.claims?.sub ? { id: claimsData.claims.sub } : null

  // The privacy policy has to be readable without an account. The invite
  // forms ask people to accept it before one exists, and the sign-in page
  // links it before a number is handed over — gating it behind auth would
  // bounce all three to /login, i.e. ask for consent to a document the
  // reader cannot open. Exact match, not a prefix: there is no /privacy/*.
  //
  // /claim/ is the open claim list (CLAIM-01, N39) and, from N40, the claim
  // form below it: a runner arrives from a link or QR code with no account
  // yet. The page itself decides open/closed and exposes only bib and name.
  const isPublicPath =
    pathname === '/login' ||
    pathname === '/privacy' ||
    pathname.startsWith('/invite/') ||
    pathname.startsWith('/claim/')

  if (!user && !isPublicPath) {
    // For API routes, return 401 JSON instead of redirecting to login HTML
    if (pathname.startsWith('/api/')) {
      return withSession(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
    }
    return withSession(NextResponse.redirect(new URL('/login', request.url)))
  }

  // Logged-in users have no business on the login page — send them to role routing
  if (user && pathname === '/login') {
    return withSession(NextResponse.redirect(new URL('/', request.url)))
  }

  return withCsp(supabaseResponse)
}

// manifest.webmanifest is excluded because browsers fetch it without cookies
// (N31) — through the proxy it would be redirected to /login. sw.js likewise:
// a redirect on the service worker script fetch makes registration fail.
// robots.txt (N64): crawlers fetch it without cookies, and a redirect to the
// /login HTML would leave them with no rules at all.
// /monitoring is the Sentry tunnel (B50): a signed-out browser's error report
// would be redirected to /login and never reach Sentry.
// Images are excluded by exact name (public/ and the metadata icons in
// src/app), never by extension: a page URL such as /claim/<x>.png must still
// get the nonce and the session check. A new static image needs an entry here.
export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon\\.ico$|manifest\\.webmanifest$|sw\\.js$|robots\\.txt$|monitoring/?$|(?:icon-192|icon-512|icon-maskable-512|apple-icon)\\.png$|icon\\.svg$).*)',
  ],
}
