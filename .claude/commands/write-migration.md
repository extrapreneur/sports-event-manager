Context:
@.claude/context.md
@.claude/skills/supabase-core.md

Plan first (before anything else):

- Call EnterPlanMode as the very first action of this command, before reading
  files or running anything. Don't skip it because the task looks small, and
  don't ask whether to plan — just enter.
- If plan mode is already active, this is a no-op. Entering twice is harmless;
  not entering is the failure mode this guards against.
- Then explore, and present the plan for approval via ExitPlanMode. No edits,
  migrations or commands that change state until the plan is approved.

Read `.claude/reference/migrations.md` before writing anything. It is the
source of truth for function grants, tenant-restore-tables.txt, early push,
RPC return shapes and prod snapshots; the rules below are a summary.

Project setup:

- PostgreSQL via Supabase
- Migrations in supabase/migrations/ — existing files use sequential NNNN_description.sql (legacy, never renumbered); new migrations use the Supabase CLI's YYYYMMDDHHMMSS_description.sql timestamp format (run `supabase migration new <name>` to generate the filename, don't hand-pick a number). Before merging a new timestamped migration, confirm no other open PR still carries an unmerged NNNN file — see .claude/reference/migrations.md "Migration naming" for why mixing the two after a timestamped migration has been pushed strands the older one.
- Existing production database — do NOT recreate schema, use ALTER TABLE
- RLS enabled on all tables
- Both dev (lhflutwvwvzawzbcuwup) and prod must receive the migration

Change request:
{{description}}

Optional context:
{{selection}}

Rules:

- Valid PostgreSQL only
- ALTER TABLE for existing tables, CREATE TABLE for new ones
- Never DROP columns or tables unless explicitly requested
- Use IF EXISTS / IF NOT EXISTS throughout
- Minimal change — only what was asked for

Forward-fix header (mandatory — see .claude/reference/migrations.md "Forward-fix plan"):

- Every migration starts with a SQL comment header stating what it does and why
- The header MUST include a filled-in Forward-fix block:

```sql
-- Forward-fix: <additive | destructive | replace>
--   Rollback: <SQL or steps for a new migration that undoes this>
--   Data:     <can the data be recovered, and from where — or "no data loss">
--   Blast:    <what breaks in the app between the bad deploy and the fix>
--   Window:   <what happens to the CURRENTLY DEPLOYED code while this schema
--             is live but the new image is not — "compatible", or the
--             expand/contract split this needs>
```

- Pick exactly one class:

```text
additive    — new table / nullable-or-defaulted column / index / RPC.
              Rollback is a `drop ... if exists`; Data is "no data loss".
destructive — drop or rename a column, tighten a CHECK, backfill or
              UPDATE existing rows. Data MUST name where the original
              lives (PITR window, export file) or say "not recoverable".
replace     — changed RPC / RLS policy / trigger. Rollback is "restore the
              definition from migration <version>", naming the file (the
              version is whatever prefix that file actually has — 00NN or
              a timestamp).
```

- Never leave a placeholder or a guess in these lines — an unfilled Data line
  on a destructive migration blocks the prod push
- Window is about the DEPLOY ORDER, not about a bad migration: schema is
  applied minutes before the new image (deploy-prod.yml step 1 vs step 4), so
  the migration must be backward-compatible with the code already running.
  A new mandatory column WITHOUT a default, or a rename/drop of a column any
  deployed page selects, is NOT safe in one release — split it expand/contract
  (first ship code that stops depending on the old shape, then the migration).
  See .claude/reference/migrations.md "The ordering guarantee".
- CI enforces that the `-- Forward-fix:` line exists; only a human reviewer can
  tell whether the Data line is true, so make it specific

RLS rules (mandatory for new tables):

- ALTER TABLE ... ENABLE ROW LEVEL SECURITY
- Admin write policy: USING (public.get_user_role(tenant_id) = 'tenant_admin' OR public.is_system_admin())
- Member read policy: USING (public.get_user_role(tenant_id) IS NOT NULL OR public.is_system_admin())
- Event-scoped tables (have `event_id`, or reach an event through a work area) use
  `event_member_read_<table>` instead of the member read policy:
  `USING (public.can_read_event(tenant_id, event_id))` — officials must not read
  another event's data in the same tenant (N23)
- Never use IN ('tenant_admin', 'system_admin') — use get_user_role() + is_system_admin() instead
- Use DROP POLICY IF EXISTS before CREATE POLICY

Schema conventions:

- All tenant-scoped tables have tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE
- Primary keys: id uuid PRIMARY KEY DEFAULT gen_random_uuid()
- Timestamps: created_at timestamptz NOT NULL DEFAULT now()
- Roles: 'system_admin' | 'tenant_admin' | 'official' | 'participant'

After generating, remind user to:

1. Verify the Forward-fix block is filled in with real values, not placeholders
2. Update src/types/database.ts following the types process in
   .claude/reference/migrations.md (`supabase gen types --local`, then patch
   the change into the dev-generated file by hand)
3. Update src/types/app.ts with any new Row/Insert/Update aliases
4. Do not push to dev or prod by hand — the deploy workflows run
   `supabase db push` (prod behind approval and the snapshot check). After a
   deploy, verify against information_schema — `db push` silently skips a
   colliding number with "up to date"
5. If /fix-bug handed over a test: run `supabase db reset`, then
   `npm run test:integration -- <that file>`; it must pass
6. A new tenant table goes in `supabase/tenant-restore-tables.txt` as
   `restore` or `keep-live` (the integration job fails otherwise)
7. A new function the app calls through the user client needs
   `grant execute … to authenticated` (otherwise 42501 on first call).
   Service-role-only and trigger functions need none. Other cases:
   "Function grants" in .claude/reference/migrations.md

Output:

- SQL only, starting with the comment header described above
- No prose outside the SQL comment header
- No markdown fences
- Suggested filename: run `supabase migration new <short_description>` to get
  the correct YYYYMMDDHHMMSS\_<short_description>.sql name — don't hand-pick
  a sequential number
