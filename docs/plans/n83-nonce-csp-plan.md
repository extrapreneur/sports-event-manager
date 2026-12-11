# N83 — Nonce-based CSP: implementation plan

**Card:** N83 "Nonce-based CSP: drop 'unsafe-inline' from script-src", work package
v1.5 (artifact `0d4a329a-8d47-4153-ac2f-c57f236e2fea`, item `N83`). Follow-up to B33.
**Status:** PR 1 (Report-Only) done and verified in prod 2026-12-10. PR 2 (enforce) in
progress. Plan written 2026-12-10 against `main` @ `b1ce68f`.
**Branches:** PR 1 `feat/N83-nonce-csp` (merged), PR 2 `feat/N83-enforce-csp`. No DB change.

Drafted by the `plan` agent, then revised after two independent evals and a
five-answer synthesis (2026-12-10). The revision moved nonce generation below the
early returns (§3.2) and fixed a trap that move creates: the response made at
`proxy.ts:9` must not be the one that reaches HTML.

---

## 1. Starting point (verified, not assumed)

Each claim checked against `main` @ `b1ce68f`.

| Claim                                                                         | Proof                                                                                                                              |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Prod `script-src` is `'self' 'unsafe-inline'`, no nonce or hash               | `src/lib/security/headers.ts:80` (`'unsafe-eval'` added only in dev)                                                               |
| The static policy was deliberate, with reasons stated                         | `headers.ts:9-14` ("WHY THE CSP IS STATIC (NO NONCE)")                                                                             |
| CSP is set via `next.config.ts` `headers()` on `/(.*)` with 5 other headers   | `next.config.ts:13-24`, `headers.ts:109-120`                                                                                       |
| Policy closes framing, plugins, `<base>`, form posts; explicit img/connect    | `headers.ts:85-97`                                                                                                                 |
| No `dangerouslySetInnerHTML` in `src/`                                        | Only hit is a comment, `src/app/privacy/page.tsx:67`                                                                               |
| `enforceCsp` switches enforced / Report-Only; `true` today                    | `headers.ts:112`, `next.config.ts:22`                                                                                              |
| `src/proxy.ts` sets no nonce and no CSP today                                 | whole file read                                                                                                                    |
| No `next/script` usage anywhere                                               | grep                                                                                                                               |
| No custom `src/app/global-error.tsx`                                          | glob; the static global error page is Next's built-in fallback                                                                     |
| Next reads the nonce from the **request** CSP header, enforced or Report-Only | `node_modules/next/dist/server/app-render/get-script-nonce-from-header.js:25`                                                      |
| Every page renders dynamically because the root layout reads the session      | `src/app/layout.tsx:34` → `getUserLanguage()` → `getCurrentUser()` (`src/lib/auth/tenant.ts:700`) → `createSupabaseServerClient()` |
| `public/sw.js` has no fetch handler and no `importScripts`                    | `public/sw.js` (install, activate, push, notificationclick only)                                                                   |
| `public/` contains no SVGs                                                    | `ls public`: `icon-*.png`, `sw.js`, `locales`                                                                                      |

**Card correction:** the card says `/api/health*`. The proxy early-returns for these exact
paths (`src/proxy.ts:26,34,42,51,70-75`):

- `/api/health` and `/api/health/live` (exact, deliberate — comment at lines 13-18)
- prefix `/api/cron/`
- `/.well-known/jwks.json`
- the engine officials endpoint (uuid regex)
- `/api/auth/send-otp`, `/api/auth/verify-otp`, `/api/claim/send-otp`, `/api/auth/send-sms-hook`

**Checked on `b1ce68f`:** every early-return path is a route handler that returns JSON
or a plain `Response` and never renders a layout or page, so none needs a nonce. Grep of
all eight handlers: `src/app/api/health/route.ts`, `src/app/api/health/live/route.ts`,
`src/app/api/cron/{gdpr-warning,sms-worker}/route.ts`, `src/app/.well-known/jwks.json/route.ts`,
`src/app/api/internal/events/[eventId]/officials/route.ts`, and the four OTP/SMS routes
under `src/app/api/auth/` and `src/app/api/claim/`.

**Checked on `b1ce68f`:** `NEXT_PUBLIC_*` values are inlined into the proxy bundle at
build time. In a local prod build (2026-12-09) the proxy chunk
(`.next/server/chunks/[root-of-the-server]__03bjktxaasijb._.js`) holds the Supabase URL as
a literal, with no `process.env.NEXT_PUBLIC_SUPABASE_URL` read left. Prod builds get the
same values as Docker build args.

Source for the mechanism: `node_modules/next/dist/docs/01-app/02-guides/content-security-policy.md`.

## 2. Design

- The nonce policy is built in `src/proxy.ts`. The proxy generates a nonce per request,
  **after** its early returns, and sends the policy on every response that can lead to
  HTML: the final pass-through, the 401 JSON and the two redirects. The early returns get
  no nonce policy.
- `next.config.ts` keeps the static B33 policy plus the other five headers (nosniff,
  X-Frame-Options, Referrer-Policy, Permissions-Policy, HSTS) on `/(.*)`. The static
  policy is the fallback for everything the proxy's policy doesn't reach (§3.1).
- New prod `script-src`: `'self' 'nonce-<n>' 'strict-dynamic'`. Dev adds `'unsafe-eval'`.
  `'unsafe-inline'` is gone from `script-src`.
- `style-src` keeps `'unsafe-inline'` (out of scope, see §6.1).
- Not used: Next's experimental SRI. The card's spike showed it hashes none of the
  inline RSC scripts, so `'unsafe-inline'` would stay.

## 3. Changes per file

### 3.1 `src/lib/security/headers.ts`

- `buildCsp` takes a `nonce` and stays a pure function. `script-src` as in §2. Keep
  `report-uri` (Sentry) and every other directive unchanged. Its input type no longer
  needs the `Omit<…, 'enforceCsp'>`.
- Remove `enforceCsp` from `SecurityHeaderInput`. Export it as one constant from this
  module; only `proxy.ts` reads it.
- **During the trial (`enforceCsp = false`), `buildSecurityHeaders` keeps emitting the
  old B33 policy (`buildStaticCsp`) as the enforced `Content-Security-Policy`**, next to
  the nonce policy the proxy sends as Report-Only. So framing, plugins, `<base>` and form
  posts stay enforced throughout the trial. (Changed during implementation, `a146e71`:
  the first version of this plan dropped it at once, which would have left prod with no
  enforced CSP during the trial. Documented at `headers.ts:19-24`.)
- **The flip keeps it.** The PR that sets `enforceCsp = true` changes nothing else: the
  static policy stays in `buildSecurityHeaders` as the fallback. In Next 16.4.6 a header
  the proxy sets **replaces** a `next.config.ts` header of the same name, so after the
  flip every page the proxy handles sends exactly one `Content-Security-Policy` (the nonce
  one), and every response the proxy does not handle — the early returns (health, cron,
  JWKS, engine officials, OTP/SMS, including not-found HTML under `/api/cron/`) and the
  matcher-excluded files — keeps the static one. Removing it would leave those with no
  CSP. (Corrected 2026-12-10 after `/review`: an earlier version of this plan said to
  remove it, on the wrong assumption that both headers would be sent and intersect.)
  See §5, PR 2 step 2.
- Rewrite three comment blocks that become false:
  - **lines 3-7** ("dependency-free", "evaluated at `next build`"): `buildCsp` now runs
    per request in the proxy. Reword rather than delete: `next.config.ts` still imports
    `buildSecurityHeaders`, so the module must stay importable there.
  - **lines 9-14** ("WHY THE CSP IS STATIC"): replace with where the CSP is built now and
    why `'strict-dynamic'`.
  - **lines 16-22** (rollout): the switch now lives in this module, not in `next.config.ts`.
  - Keep the COOP and HSTS notes (lines 24-29).
- Add a one-line pointer to the layout warning (§3.5): the nonce only works while every
  page renders dynamically.

### 3.2 `src/proxy.ts`

Next takes the nonce from the **forwarded request's** `Content-Security-Policy` header,
not from the response header and not from `x-nonce`. If only the response carries the
policy, the page gets a nonce in its CSP but none on its own scripts, and every page
breaks once enforced.

- **Line 9 stays a plain `NextResponse.next({ request })`.** It is used only by the early
  returns (27, 35, 43, 52, 76), which get no CSP and no nonce. Nothing new runs before
  them: the comment at lines 20-25 requires the health paths to run before anything that
  can fail on bad env.
- **Right after the last early return (about line 77, before `createServerClient`):**
  - generate the nonce (`Buffer.from(crypto.randomUUID()).toString('base64')`, as in the
    Next guide) and build the CSP string once
  - **reassign `supabaseResponse`** through a local helper that builds the forwarded
    request headers at that moment: `new Headers(request.headers)` plus `x-nonce` and the
    CSP header (`Content-Security-Policy` or `-Report-Only` per `enforceCsp`), then
    `NextResponse.next({ request: { headers } })`
  - add a guard comment: "Any new early return must be non-HTML, or move below this point."
- **The reassignment is required, not optional.** `setAll` replaces `supabaseResponse`
  only when the session is refreshed. Without the reassignment, the final return (156)
  hands back the line-9 object on most requests, with no nonce forwarded, and every page
  breaks once enforced.
- **Use the same helper inside `setAll` (line 89)**, after `request.cookies.set` (line 88).
  Headers copied before that line would forward the stale cookies.
- **`withCsp(response)` sets the CSP response header on 146 (401), 148 and 153
  (redirects) and 156 (final).** The 401 and redirects don't strictly need it; keeping it
  there is a deliberate choice, harmless and consistent.
- Matcher (lines 164-168): no change. `manifest.webmanifest`, `sw.js`, icons and
  `robots.txt` are already excluded (`src/proxy.matcher.test.ts`). They stop getting a
  CSP; see §6.4.

**As built (`a146e71`, `ae5b24e`), where the code differs from the bullets above.** Line
numbers above are from `b1ce68f`; in the built `proxy.ts` the helper is `passThrough()`
(defined at :101, reassigned at :114 and inside `setAll` at :128) and `withCsp()` wraps
:185, :187, :192 and :195.

- **No `x-nonce` header.** Next reads the nonce from the forwarded CSP header and nothing
  in `src/` reads `x-nonce`, so it was left out (`proxy.ts:103-105`). Add it back together
  with its first reader (`next/script` or an inline script).
- **The matcher changed.** Static images are now excluded **by exact name**
  (`icon-192|icon-512|icon-maskable-512|apple-icon .png`, `icon.svg`), not by extension,
  so a page URL such as `/claim/<x>.png` still gets the nonce and the session check
  (`proxy.ts:198-209`). A new static image needs its own entry there, or it goes through
  the proxy (session check, possible redirect to `/login`).

### 3.3 `next.config.ts`

- Drop `enforceCsp: true` (line 22) from the `buildSecurityHeaders` call.
- Rewrite the comment at lines 10-12: these are now the static headers only, and the CSP
  lives in `src/proxy.ts`.

### 3.4 Tests

- `src/lib/security/headers.test.ts`: update for the nonce parameter. Prod: nonce and
  `'strict-dynamic'` present, no `'unsafe-inline'` in `script-src`. Dev: `'unsafe-eval'`.
  Keep the existing assertions (Sentry report-uri, Supabase origins,
  upgrade-insecure-requests, no COOP). `buildSecurityHeaders` still emits the static
  policy (§3.1); test `buildStaticCsp` in prod and in dev (`'unsafe-eval'` only in dev).
- New proxy CSP tests (same pattern as `src/proxy.test.ts`, or a sibling file like
  `proxy.matcher.test.ts`):
  - a fresh nonce per request
  - the nonce in the response CSP equals the one in the **forwarded request** CSP header
  - **no session refresh** (`setAll` does not fire): the final response still forwards
    the nonce — this is the line-9 trap
  - session refresh (`setAll` fires): the forwarded request carries the nonce **and** the
    refreshed cookies
  - early returns (health, cron, jwks, engine, OTP/SMS) carry no CSP
  - 401 and redirects carry the CSP header
  - Report-Only header name when `enforceCsp` is false
- `src/proxy.env-failure.test.ts` must stay green. Note what it covers: it mocks
  `createServerClient` to throw and checks the health paths still return 200. It does
  **not** guard against `buildCsp` throwing; the structure in §3.2 does that, by running
  `buildCsp` only after the health returns.

### 3.5 `src/app/layout.tsx`

Add a warning next to line 34: `getUserLanguage()` reads the session, which makes every
page render dynamically, and the nonce CSP depends on that. A page that becomes static
gets no nonce on its scripts, and `'strict-dynamic'` blocks them. Point back to
`src/lib/security/headers.ts`.

## 4. What the change does not affect

| Area                                                             | Why                                                                                        |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Sentry client (`src/instrumentation-client.ts`)                  | Bundled into Next's chunks, which Next nonces automatically                                |
| Push / service worker (`src/lib/push/client.ts`, `public/sw.js`) | Registered from bundled code; `worker-src 'self'` (`headers.ts:91`) is already there       |
| Tournament link (ADR-0005 §7)                                    | Plain `window.open` + `postMessage` from bundled code; COOP never set (`headers.ts:24-28`) |
| Third-party scripts                                              | None; no `next/script`                                                                     |
| Early-return paths                                               | Route handlers returning JSON, no layout or page (§1)                                      |

These are reasoned from code, not run. The click-through in §5 is what confirms them.

## 5. Rollout: two separate PRs

**N83 ships as two separate PRs, each with its own branch, merge to `main` and prod
deploy. PR 2 does not start until PR 1 is in prod.** "Dev" below is the dev
_environment_, not a branch. Our flow: a merge to `main` deploys to dev automatically;
prod is Actions → Deploy to prod → Run workflow on `main`. We don't deploy branches to dev: Deploy to dev can run on a branch from the Actions UI, but that run also does `supabase db push` against the shared dev database. So the dev check happens after the merge, before the prod deploy.

**The tournament link only works in prod.** Dev still points at the old tournament
address (known, not caused by N83), so check the tournament link in prod only.

**Why click-through instead of watching Sentry for days:** the app has no active users
until the next race (Viadal 2027, August). CSP reports only come from page visits, so the
only reports are from our own clicking. Check Sentry right after each click-through. (The
card's done-criterion was changed to match; see §6.5.)

### PR 1 — Report-Only (branch `feat/N83-nonce-csp`) — DONE 2026-12-10

**Done 2026-12-10:** merged, click-through on dev and prod, Sentry clean. No CSP warnings
in the console or Sentry; login, push and the tournament link (prod) work.

The nonce policy is sent as Report-Only (`enforceCsp = false`). The old B33 policy stays
enforced (§3.1). Nothing can break for users: the browser only reports. Next reads the
nonce from the Report-Only header too, so this exercises the real mechanism.

1. **Local, against a prod build** (`npm run build && npm run start`):
   - [x] route list: no page is prerendered except icons, manifest and robots; every page `ƒ` (2026-12-10)
   - [x] response carries `Content-Security-Policy-Report-Only` with nonce, `'strict-dynamic'`
         and the Supabase origin; every `<script>` on `/login` has a nonce (2026-12-10)
   - [x] click-through as tenant admin (`709900001`) with Preserve log: admin event list,
         dashboard, scheduling, event, officials, feedback; official events, event-info,
         schedule, home, account. No CSP warnings. Push and avatar upload work; tournament
         link opens its tab (2026-12-10)
   - [x] `npm run dev`: no CSP warnings, HMR still reloads on a source edit (2026-12-11)
   - [x] `npm test` (2026-12-11)
2. Review → `/fix` if needed.
3. Push, open the PR, CI green.
4. **Merge PR 1 to `main`** (auto-deploys to dev).
5. **Dev** → click through, then check Sentry:
   - real SMS login (Twilio does not run locally)
   - the same pages as the local click-through
6. **Deploy main to prod** → click through, then check Sentry. Includes the tournament
   link: the tournament app loads **logged in** (ADR-0005 §7; prod only, see above).

### PR 2 — Enforce (new branch, after PR 1 is in prod)

1. **Before writing code:** force an unhandled error in a local prod build and inspect
   Next's built-in global-error HTML for inline `<script>` without a nonce (§6.3). Not done
   in PR 1. If it has one, that is a separate card first.
2. New branch from `main`. **One change: set `enforceCsp = true`**
   (`src/lib/security/headers.ts`). **Do not remove the static B33 policy** from
   `buildSecurityHeaders`: it stays as the fallback for the early returns and the
   matcher-excluded files (§3.1).
3. Local prod build, check with `curl -s -D - -o /dev/null <url>`:
   - a page (`/login`): **exactly one** `Content-Security-Policy` header, with the nonce,
     and no `-Report-Only` header. This confirms that the proxy header replaces the
     config one (§3.1); if a page shows two, stop.
   - an early return (`/api/health`): the static policy only
   - click through again.
   - [x] Also under `npm run dev` with the nonce policy enforced: no CSP violations in the
         console, HMR reloads on a source edit (2026-12-11)
4. Review, push, open the PR, CI green.
5. **Merge PR 2 to `main`** (auto-deploys to dev).
6. **Dev** → click through, then check Sentry.
7. **Deploy main to prod** → click through, then check Sentry → N83 done on the board.

## 6. Decisions

1. **`style-src 'unsafe-inline'` stays.** Card and done-criterion cover `script-src`
   only; HeroUI and framer-motion write inline styles. A style nonce would be its own card.
2. **`enforceCsp` is an exported constant in `headers.ts`**, flipped by a code change as
   in B33. (Alternative considered: an env var toggled without code. Open if wanted.)
3. **Next's built-in global-error page is static and cannot carry a nonce.** If §5 PR 2 step 1
   finds unnonced inline script there, the fix (a custom `src/app/global-error.tsx`) is a
   separate card, not absorbed into N83.
4. **`sw.js` and the static images keep the static B33 policy, also after the flip.**
   (Revised 2026-12-10. The earlier version accepted that they would get no CSP after
   PR 2; that followed from removing the static policy, which PR 2 no longer does.) The
   proxy matcher excludes them by exact name, so the proxy's nonce policy never reaches
   them and the `next.config.ts` one stays. That is the right policy for them: they are
   not pages and need no nonce. Checked on `b1ce68f`: `sw.js` has no fetch handler and no
   `importScripts`, and the one SVG, `/icon.svg` (`src/app/icon.svg`), has no `<script>`,
   event handlers or links.
5. **Decided 2026-12-10: the card's done-criterion.** Was "no new CSP reports in Sentry
   for a week". With no active users until Viadal 2027 that gives no signal (§5). Now: a
   click-through on prod with PR 2 deployed, and no CSP reports in Sentry from it. Card
   text updated.
