Context:
@.claude/context.md
@.claude/skills/supabase-core.md
@.claude/skills/auth-flow.md

Plan first (before anything else):

- Call EnterPlanMode as the very first action of this command, before reading
  files or running anything. Don't skip it because the task looks small, and
  don't ask whether to plan — just enter.
- If plan mode is already active, this is a no-op. Entering twice is harmless;
  not entering is the failure mode this guards against.
- Then explore, and present the plan for approval via ExitPlanMode. No edits,
  migrations or commands that change state until the plan is approved.

Task:
Fix the bug.

Code:
{{selection}}

Error:
{{error}}

Expected:
{{expected}}

Rules:

- Find root cause — don't patch symptoms
- Fix with minimal changes
- Do not rewrite unrelated code
- Add a regression test that reproduces the bug — it should fail before the fix and pass after. Pick the kind that can actually catch it:
  - Unit test (default): co-located `<filename>.test.ts`, following `src/lib/scheduling/grid-logic.test.ts` as the convention
  - Permission test — one tenant, event or role sees or changes another's data: `tests/integration/`, following an existing `*-rls.test.ts` there
  - Browser test — a click-through flow across pages is broken: `tests/e2e/<name>.spec.ts`, following an existing spec there
- Integration and browser tests need the local Supabase stack running (`supabase status`). If it is not running, say so and stop instead of reading the failures as a broken fix
- Write the test and run it before touching the code: it must fail, and fail for the reason the bug describes. Only then fix
- If no test kind can reasonably catch it (e.g. Twilio delivery), say so instead of forcing a test
- After the fix, run the suite you added to (`npm test`, `npm run test:integration` or `npm run test:e2e`) to confirm the new test passes and nothing else broke
- Before finishing, run `npm run lint` and `npm run typecheck`, and fix what they report

Redirects — check while planning, after finding the cause. If a redirect
applies, the plan is the redirect (for a database change: write the failing
test, then hand over), not a fix:

- The fix needs a database change (RLS policy, RPC/function, column, index,
  grant) → first write the integration test that reproduces the bug
  (`tests/integration/`), run it and see it fail. Then stop. Write no SQL.
  State the cause and say the fix continues with /write-migration; the same
  test must pass once the migration is applied locally.
- Login or session bug (OTP, cookies, redirect after login) → stop. State
  the cause and say the fix continues with /fix-auth.
- SMS not arriving (Twilio delivery) → stop. State what you found and say
  it continues with /debug-twilio. The cause may be configuration, not code.

Redirecting means telling the user which command to run next, with the
cause found so far and the regression test: for a database change, the
test file you already wrote; otherwise the test that should catch the bug
(its kind, file and what it asserts), so the next command writes it. Do not
start the other command yourself.

Common root causes in this project:

- Missing tenant_id or event_id check in route handler or query — since N23 a tenant can have several events, so filtering by tenant alone leaks another event's data
- Wrong Supabase client (browser client used in Server Component or vice versa)
- getSession() used instead of getUser()
- auth.uid() is NULL under the service-role client, so code or policies that rely on it behave differently than for a logged-in user
- A query returns more than 1000 rows and PostgREST silently cuts the rest — the page shows partial data with no error
- A query error is swallowed and the page renders empty instead of failing
- RLS blocking a query because is_system_admin() is missing from policy — a database fix, so redirect (see Redirects)
- i18n key missing in public/locales/en/ or public/locales/sv/ (both must have it)
