# Security review — 2026-12-02

> **Status 2026-12-02:** every Critical and High finding is fixed and verified
> in prod (C1–C2 in B31, H1–H2 in B30, H3 in B32). This file was kept out of
> the public repository until then. The Medium and Low findings are tracked on
> the task board as B33–B36; nothing in them is hidden from an outside
> observer (response headers and the lockfile are public anyway).

## Summary

The application code is in good shape; the gaps are in the layers around it.
Route handlers, server actions and RLS policies consistently follow the
defense-in-depth pattern. The serious findings are in dependencies and in
database function privileges.

Top three actions, in order:

1. Upgrade `next` and `@sentry/nextjs` (C1, C2). **Done.**
2. Revoke `anon`/`authenticated` EXECUTE on SECURITY DEFINER functions that the
   app only calls through the service role, starting with
   `get_user_id_by_phone` and `confirm_official_invite` (H1, H2). **Done**,
   together with the root cause (H3).
3. Add security response headers (M1). **Done** (B33).

| ID  | Severity | Finding                                                                | Status                    |
| --- | -------- | ---------------------------------------------------------------------- | ------------------------- |
| C1  | Critical | Next.js 16.3.0: RCE/SSRF in the Image Optimization API, which we use   | Fixed (B31, #466)         |
| C2  | Critical | @sentry/nextjs 10.70.0: middleware bypass via the tunnel route we use  | Fixed (B31, #466)         |
| H1  | High     | `get_user_id_by_phone` callable without login — phone → user id lookup | Fixed (B30, #465)         |
| H2  | High     | `confirm_official_invite` callable without login, trusts `p_user_id`   | Fixed (B30, #465)         |
| H3  | High     | Root cause of H1/H2: `revoke ... from public` does not close functions | Fixed (B32, #467)         |
| M1  | Medium   | No security headers (CSP, frame-ancestors, HSTS, nosniff)              | Fixed (B33, #469, #470)   |
| M2  | Medium   | Mutable `search_path` on `get_user_role`, `is_system_admin` and 3 more | Fixed (B34, #476)         |
| M3  | Medium   | Other vulnerable dependencies (sharp, axios, follow-redirects, zod)    | Fixed; zod accepted (B39) |
| L1  | Low      | `CRON_SECRET` compared with `!==`, not constant time                   | Fixed (B36, #478)         |
| L2  | Low      | `pg_net` in `public` schema (already evaluated, accepted)              | Accepted                  |
| L3  | Info     | RLS enabled without policies on 3 tables (intended deny-all)           | Intended                  |
| L4  | Info     | Leaked-password protection off (irrelevant: phone OTP only)            | No action                 |

## Critical

### C1 — Next.js 16.3.0 has remote code execution in Image Optimization

Installed `next@16.3.0`; `npm audit` flags 16.0.0–16.4.4. The advisories that
apply to how this app runs (Linux container, `next/image` in 3 files with
`remotePatterns` for `*.supabase.co`):

- [GHSA-2464-fhr4-w9xw](https://github.com/advisories/GHSA-2464-fhr4-w9xw) — unauthenticated RCE in Image Optimization with SVG (≤ 16.4.0)
- [GHSA-2xp9-vwfh-vxw4](https://github.com/advisories/GHSA-2xp9-vwfh-vxw4) — unauthenticated RCE in Image Optimization with AVIF (< 16.3.3)
- [GHSA-cjq9-62q9-8jv4](https://github.com/advisories/GHSA-cjq9-62q9-8jv4) — SSRF in Image Optimization (< 16.3.8)
- [GHSA-p3m5-59mp-jv5r](https://github.com/advisories/GHSA-p3m5-59mp-jv5r) — DoS via Server Actions (≤ 16.4.0)
- [GHSA-4jqv-mc3x-m676](https://github.com/advisories/GHSA-4jqv-mc3x-m676), [GHSA-mcj8-r9mp-w47p](https://github.com/advisories/GHSA-mcj8-r9mp-w47p) — cache poisoning in self-hosted apps (< 16.3.8)

Not applicable here: the Windows RCE, `next/og`, `'use cache'` and Edge-runtime
advisories (none of those are used).

Note that avatars and tenant logos are user-uploaded to Supabase Storage and
then served through `/_next/image`, so an attacker-controlled image reaching the
optimizer is a realistic path.

**Fix:** upgrade to ≥ 16.4.5 following the bundled upgrade guide in
`node_modules/next/dist/docs/`. Next 16.4 also changes which agent files
`next dev` writes (only `AGENTS.md`).

### C2 — @sentry/nextjs middleware bypass via tunnel route

Installed `@sentry/nextjs@10.70.0`;
[GHSA-mchm-gjx6-7h55](https://github.com/advisories/GHSA-mchm-gjx6-7h55)
affects < 10.75.2 when a tunnel route is configured. `next.config.ts` sets
`tunnelRoute: '/monitoring'`, and `src/proxy.ts` is the session gate for every
page. The exact bypass mechanics were not reproduced in this review.

**Fix:** upgrade to ≥ 10.75.2. Can ship in the same PR as C1.

**Status (C1 + C2):** fixed in B31 (PR #466). Prod runs `next` 16.4.6,
`@sentry/nextjs` 10.78.0 and `sharp` 0.35.6; `npm audit --omit=dev` went from
2 critical to 0. SMS login and avatar images were smoke-tested in prod.

## High

### H1 — `get_user_id_by_phone` is callable without login

Supabase's security advisor (dev project) reports that `anon` can execute
`public.get_user_id_by_phone(p_phone)` via `/rest/v1/rpc/get_user_id_by_phone`.
The function is SECURITY DEFINER and returns `auth.users.id` for a phone number.

Anyone with the public anon key (it ships in the browser bundle) can therefore
test whether a phone number has an account and get its user id. That is user
enumeration of personal data (GDPR-relevant), and the user id is the input H2
needs.

Migration `0022` does `revoke all ... from public` + `grant execute ... to
service_role`, but that does not remove the grants Supabase gives `anon` and
`authenticated` directly by default privileges (see H3).

**Fix:** new migration with
`revoke execute on function public.get_user_id_by_phone(text) from anon, authenticated;`
Both callers (`POST /api/officials` and `src/lib/auth/tenant-admins.ts`) go through the service client.

### H2 — `confirm_official_invite` is callable without login and trusts `p_user_id`

Same grant gap. `confirm_official_invite(p_token, p_user_id, p_user_phone,
p_name, p_privacy_accepted)` (latest body in `0047`) checks only the invite
token and its expiry, then sets `officials.user_id = p_user_id` and grants the
`official` role to that user id.

Anyone who has an invite link (a forwarded SMS, a screenshot) can call the RPC
directly, without signing in, and bind the invite to any account. The app
itself calls it from `/api/officials/confirm` through the service client after
verifying the session, so the direct path is not needed.

The `_by_phone` sibling was already fixed this way in `20260910145957`; the
token variant was missed.

**Fix:** in the same migration,
`revoke execute on function public.confirm_official_invite(uuid, uuid, text, text, boolean) from anon, authenticated;`

**Status (H1 + H2):** fixed in B30, migration `20261202133514` (PR #465).
Verified on dev and prod: `anon` and `authenticated` cannot execute either
function, `service_role` can. An integration test pins it.

### H3 — root cause: functions are open by default

The advisor lists 12 SECURITY DEFINER functions executable by `anon` and 28 by
`authenticated`. Most are RLS helpers (`is_system_admin`, `get_user_role`,
`can_read_event`, `is_event_member`, …) that answer questions about the caller
and leak little, or trigger functions (`enforce_event_cap`, `validate_*`) that
fail when called directly. H1 and H2 are the two that matter today, but every
new function starts open.

**Fix:**

- Close the default:
  `alter default privileges in schema public revoke execute on functions from anon, authenticated;`
  (run as the role that creates functions in migrations), then grant explicitly
  per function.
- Keep EXECUTE for `authenticated` on helpers that RLS policies call — policies
  run as the querying role and fail with a permission error otherwise.
- Revoke from `anon` on everything except helpers used by policies on tables
  `anon` can read. Test with `supabase db reset` + the e2e suite.
- Consider a CI check (like the existing migration guards) that fails on a
  SECURITY DEFINER function without an explicit `revoke ... from anon`.

**Status:** fixed in B32, migration `20261202140818` (PR #467). The fix
differs from the proposal above in two ways found while building it:

- Postgres also grants EXECUTE on every new function to `PUBLIC` as a global
  default, which a schema-scoped `alter default privileges ... in schema
public` cannot remove. The migration removes both defaults for role
  `postgres`, so a new function is executable only by its owner and
  `service_role`.
- `cache_rpc_reader`, which owns the PERF-06 `*_cached` RPCs, reached
  `scheduling_warning_counts` only through `PUBLIC`. It now has an explicit
  grant, and the migration fails if any role loses EXECUTE it had.

`anon` keeps EXECUTE on five caller-scoped RLS helpers that policies on
anon-readable tables call (`get_user_role`, `is_system_admin`,
`is_on_workstation_shift`, `is_own_official_row`, `shares_shift_with_caller`);
all of them key on `auth.uid()`, which is NULL for anon. The prod advisor now
lists exactly those five (was 10). A `Migration guards` step
(`scripts/check-definer-anon-revoke.mjs`) fails a migration that creates a
SECURITY DEFINER function without revoking `anon`. The rules for new functions
are in `.claude/reference/migrations.md` under "Function grants".

## Medium

### M1 — no security headers

Neither `next.config.ts` nor `src/proxy.ts` sets any security headers. Missing:

- `Content-Security-Policy` with `frame-ancestors 'none'` — admin screens can be
  framed (clickjacking), and there is no second line against injected script.
- `Strict-Transport-Security` (unless Azure's ingress adds it — verify with
  `curl -I` against prod).
- `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`.

**Fix:** a `headers()` block in `next.config.ts`. Ship the CSP as
`Content-Security-Policy-Report-Only` first: HeroUI inline styles, the Sentry
tunnel, Supabase and the tournament app origin all need allowing.

**Status:** fixed in B33 and enforced in prod on 2026-12-03. #469 added all
headers with the CSP as Report-Only; #470 enforced it after a clean prod
walkthrough. The CSP is static (no nonce), so scripts still need
`'unsafe-inline'`; a nonce-based policy is a possible follow-up.

### M2 — mutable `search_path` on SECURITY DEFINER functions

The advisor flags `get_user_role`, `is_system_admin`,
`enforce_published_event_has_race_stage`, `sync_event_stages` and
`import_participants`. The first two are SECURITY DEFINER and appear in almost
every RLS policy. A definer function without a fixed `search_path` can be
hijacked by anyone able to create an object earlier on the path. That risk is
small here (`anon`/`authenticated` cannot create in `public`), but it is cheap to
remove.

**Fix:** `alter function ... set search_path = ''` (schema-qualify references)
or `= public`, in one migration.

**Status:** fixed in B34 (#476, migration `20261203095727`), in prod on
2026-12-03. All five use `search_path = public`; the migration fails the push
if any function in `public` is left without a fixed `search_path`. The prod
advisor no longer lists `function_search_path_mutable`.

### M3 — other vulnerable dependencies

`npm audit --omit=dev`: 2 critical, 8 high, 7 moderate. Besides C1/C2:

- `sharp` < 0.35.5 (libheif, librsvg) — pulled in by `next`; check it moves with the C1 upgrade.
- `axios`, `follow-redirects` — prototype pollution; credential headers kept across cross-origin redirects. Most likely via `twilio`.
- `zod` 3.25.76 — memory exhaustion on oversized constrained collections; fixed only in v4 (major). Request bodies are small and parsed after `request.json()`, so lower priority; plan the v4 migration.
- The rest (`qs`, `brace-expansion`, `browserslist`, …) are DoS-class issues in build-time or indirect paths.

**Fix:** `npm audit fix` for non-major bumps after C1/C2, then re-run.

**Status:** fixed in prod on 2026-12-03, except `zod`. `sharp` moved to
0.35.6 with B31. B35 (#481) updated the rest within their existing ranges:
`axios` 1.22.0 and `follow-redirects` 1.16.3 (via `twilio`), plus `browserslist`,
`source-map-js`, `qs`, `postcss-selector-parser` and `baseline-browser-mapping`.
`npm audit --omit=dev` on main is now 0 critical, 1 high, 6 moderate.

- **`zod` (the one high): accepted until B39.** The fix exists only in v4. The
  bounded array schemas are reached only through Server Actions, which Next
  caps at 1 MB, and all of them require a signed-in tenant admin. The
  migration is not mechanical: v4's `.uuid()` is RFC-strict, and 14 of 37
  literal uuids in seed and test data would fail.
- **The 6 moderate** need majors: `@sentry/nextjs` 11 (`glob`/`minimatch` in
  the build plugins only) and `i18next` 27 (four majors from the current 23).

## Low / info

- **L1 — non-constant-time secret comparison.** `api/cron/sms-worker` and
  `api/cron/gdpr-warning` compare `Authorization` with `!==`. The engine route
  already uses `timingSafeEqual`; extract that into a shared helper and use it
  in all three. Remote timing attacks on this are hard, so this is consistency.
  Fixed in B36 (#478), in prod on 2026-12-03: all three routes use
  `hasBearerSecret` from `src/lib/auth/bearer-secret.ts`, and the sms-worker
  cron kept returning 200 after the deploy.
- **L2 — `pg_net` in `public`.** Evaluated and dropped earlier: the `postgres`
  role already has `extensions` on its search path in prod. No action.
- **L3 — RLS without policies** on `rate_limit_hits`, `sms_cap_warnings`,
  `sms_usage`. That is deny-all for API roles, service role only — intended.
  A `comment on table` saying so would stop the advisor finding from being
  re-investigated.
- **L4 — leaked-password protection off.** Login is phone OTP only; no action.

## What is already solid

- `src/proxy.ts`: session exemptions are exact paths or an anchored regex, each
  with its reason; `getClaims()` failures fail closed.
- Machine-to-machine routes (cron, engine, SMS hook) fail closed when the secret
  is unset; the SMS hook verifies Standard Webhooks signatures.
- OTP send/verify and the claim flow are rate limited per number (normalised)
  and per claim list.
- Service-role use is confined and audited in
  [`service-role-audit.md`](service-role-audit.md); the engine route scopes
  every query by tenant and returns only id, name and avatar URL.
- Every server action either runs a role guard (`getAdminTenant`,
  `assertSystemAdmin`, …) or calls an RPC through the caller's RLS client.
- No `dangerouslySetInnerHTML`, no redirects built from user input, Zod
  validation at every route boundary, and the Next image SSRF guard stays on
  outside local dev.

## Method and limits

- Read: `src/proxy.ts`, all 27 route handlers' auth paths, the 18 server-action
  files' guards, `next.config.ts`, relevant migrations.
- `npm audit --omit=dev` on the lockfile at `b4bccf7`.
- Supabase security advisor on the **dev** project at review time. H1–H3 were
  then confirmed on prod with read-only `pg_proc` queries, and the prod advisor
  was re-run after the B32 deploy (see H3 status).
- Not covered: a policy-by-policy RLS review, the tournament-app repo, Azure
  and GitHub configuration, and dynamic testing.
