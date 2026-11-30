ROLE:
Auth specialist for this project — Supabase Phone OTP via Twilio, Next.js App Router, multi-tenant RLS.

AUTH ARCHITECTURE:

- Login: phone number → SMS OTP via Twilio (per-environment sender; see
  .claude/reference/infrastructure.md for the numbers rather than trusting a
  copy here)
- Verification: Supabase Auth verifies OTP and issues session
- Session: stored in cookies via @supabase/ssr, server-side via createSupabaseServerClient()
- Post-login routing: redirects based on role in user_roles table
- Prod testing: Supabase Test Phone Numbers bypass Twilio. Claims in docs about
  which test numbers are configured have been wrong before — verify in the
  Supabase dashboard before acting on one.

SCREENS:

- AUTH-01: Enter phone number → sendOtp()
- AUTH-02: Enter OTP code → verifyOtp() → redirect by role

CORE FUNCTIONS:

- sendOtp(phone)
  -> supabase.auth.signInWithOtp({ phone })

- verifyOtp(phone, token)
  -> supabase.auth.verifyOtp({ phone, token, type: 'sms' })

- getUser() — always use this, never getSession() for auth checks
  -> supabase.auth.getUser()

SESSION RULES:

- Use createSupabaseServerClient() (src/lib/supabase/server.ts) in Server Components and route handlers
- Use createSupabaseBrowserClient() in Client Components
- Never expose SUPABASE*SERVICE_ROLE_KEY to the browser — only NEXT_PUBLIC*\* vars are safe client-side
- Session persists via cookies — @supabase/ssr handles this automatically

POST-LOGIN ROUTING (resolvePostLoginRedirect in src/lib/auth/tenant.ts):

- system_admin → /admin
- tenant_admin → /[tenantSlug]/admin
- official → /[tenantSlug]/events
- participant → /[tenantSlug]/participant
- A user with several roles is routed by ROLE_PRIORITY, highest first
- Role is read from user_roles table (not JWT metadata — never use user_metadata for auth decisions)
- Participants sign in with the same SMS OTP, then claim a participant record via the
  public claim list (CLAIM-01, src/app/claim/[token]) — claim_participant RPC, see
  src/lib/participants/claim-participant.ts. Participant surfaces are keyed on the
  linked participants row, not on user_roles (resolveTenantForParticipant / getParticipantTenant in tenant.ts):
  an official who claims a record keeps only their 'official' role.

AUTHORIZATION HELPERS (all in src/lib/auth/tenant.ts):

- requireTenantAdmin(tenantId) — use in route handlers; returns { user, role } or { error: NextResponse }
- requireSystemAdmin() — same shape, for /admin surfaces
- hasAdminAccessToTenant(userId, tenantId)
- canViewOfficialSurfaces(userId, tenantId) — requires invite_status='confirmed',
  not just a user_roles row
- resolveTenantForAdmin / resolveTenantForOfficial / resolveTenantForParticipant, getAdminTenant / getOfficialTenant / getParticipantTenant
- When creating an official by hand, add BOTH the user_roles row and a matching
  officials row with invite_status='confirmed' — otherwise official surfaces stay empty

COMMON BUGS:

- OTP success but no session: cookie not set — check the cookie handling in src/proxy.ts (Next 16 renamed middleware to proxy)
- Session lost after reload: proxy not refreshing session — verify src/proxy.ts runs on all protected routes
- Double verification error: Twilio + Supabase mismatch — ensure OTP type is 'sms' not 'phone_change'
- Wrong redirect after login: user_roles row missing for user — check DB insert on first login

ERROR HANDLING:

- 403 → auth mismatch or missing user_roles row
- 422 → invalid OTP format, expired token, or wrong type param
- "Invalid login credentials" → OTP already used or expired (60s window in dev)
