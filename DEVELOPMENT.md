# DEVELOPMENT.md

Day-to-day commands and debug recipes. Setup from scratch is in [SETUP.md](SETUP.md); environment and infrastructure detail is in [.claude/reference/infrastructure.md](.claude/reference/infrastructure.md).

This file is committed and the repo is public. It holds references, never secrets: keys, tokens, passwords and account SIDs stay in 1Password ("Viadal Event Manager" vault) and in GitHub/Azure secrets.

Last updated: 2026-12-01 (sanitized from Frida's local cheat sheet for the N75 handover).

---

## Stack

- Next.js 16 (App Router) + React 19 + TypeScript
- Supabase: Auth (phone OTP), Postgres + RLS, Storage
- Twilio: SMS via Messaging Service
- Docker → Azure Container Apps
- GitHub Actions: `deploy-dev.yml` on push to `main`. Prod deploys go through Actions → Deploy to prod → Run workflow on `main`, approved by Frida or Eduardo. `v*` tags no longer deploy.

---

## Azure

|                            | Value                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------- |
| Region                     | `swedencentral`                                                                       |
| Resource group (dev)       | `sports-event-manager-dev-rg`                                                         |
| Container Registry (dev)   | `sportsevtmgrdev` (`sportsevtmgrdev.azurecr.io`)                                      |
| Container Apps Environment | **shared with Kanban**: `kanban-env` in `kanban-app-rg`                               |
| Container App (dev)        | `sports-event-manager-dev`                                                            |
| Resource group (prod)      | `sports-event-manager-prod-rg`                                                        |
| Container Registry (prod)  | `sportsevtmgrprod` (`sportsevtmgrprod.azurecr.io`)                                    |
| Container App (prod)       | `sports-event-manager-prod`                                                           |
| **Custom domain (prod)**   | **`https://app.viadalevent.se`**: the primary prod URL (managed cert on `kanban-env`) |

The subscription ID and the `*.azurecontainerapps.io` fallback URLs are in `infrastructure.md`.

---

## Supabase

|                   | Value                                                                                                                                                          |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project ref (dev) | `lhflutwvwvzawzbcuwup`. It is **`wvw`, three letters w-v-w, not `wvv`**. This exact typo cost about two days once; see `.claude/reference/lessons-learned.md`. |
| Region (dev)      | North EU (Stockholm), `eu-north-1`                                                                                                                             |
| Prod project      | Separate project in **`eu-west-1` (Ireland)**, not Stockholm (verified 2026-12-01). The ref is in `infrastructure.md` / 1Password.                             |

---

## Roles (`user_roles`): SQL recipes

Run these in the Supabase SQL Editor. `system_admin` is a global role (`tenant_id` has been nullable since migration 0021). A `system_admin` row can have no `tenant_id` at all, or, on older rows, still point at a specific tenant. Always look at what you have before you change or delete a row.

The UI covers most of this now: system admins on SYS-02 (N28), and tenant admins promoting officials on OFF-01 (N27). Use SQL only for local/dev fixes.

### See a user's roles

```sql
select
  ur.id,
  ur.role,
  ur.tenant_id,
  t.name as tenant_name,
  t.slug as tenant_slug
from user_roles ur
left join tenants t on t.id = ur.tenant_id
join auth.users u on u.id = ur.user_id
where u.phone = '<phone, E.164 without +, e.g. 46700000001>'
order by ur.role;
```

(If you run it as the signed-in user in the same session, you can replace the join with `ur.user_id = auth.uid()`.)

### Change a role for a tenant

```sql
update user_roles
set role = '<new-role>'  -- 'system_admin' | 'tenant_admin' | 'official' | 'participant'
where id = '<user_roles_row_id>';
```

An official role also needs a matching `officials` row with `invite_status = 'confirmed'`. A `user_roles` row alone is not enough to see the official surfaces.

### Create a system_admin

`system_admin` requires `tenant_id = null` (check constraint from migration 0021).

```sql
insert into user_roles (user_id, tenant_id, role)
values ('<user_id>', null, 'system_admin');
```

### Remove a system_admin

If you have only ONE `system_admin` row and delete it, you lose system admin access everywhere, not just for one tenant. Check with the select above first. To keep admin rights for one tenant, demote instead of deleting:

```sql
update user_roles
set role = 'tenant_admin', tenant_id = '<tenant_id>'
where user_id = '<user_id>'
  and role = 'system_admin';
```

Frida's account is a global `system_admin` in dev. That short-circuits tenant guards, which explains bugs that reproduce for a tenant admin but not for her.

---

## Twilio

|                    | Value                                                                     |
| ------------------ | ------------------------------------------------------------------------- |
| Account            | A dedicated `sports-event-manager` subaccount under a paid parent account |
| Messaging Services | One for dev, one for prod ("Sports Event Manager Prod")                   |

Account and Messaging Service SIDs are in 1Password and in the Container App secrets, not here. Whether dev and prod share one subaccount is checked on the system admin health screen.

---

## Shell setup for Azure work

Set these once per terminal session before running infrastructure commands:

```bash
# Container Apps environment (shared with Kanban)
export KANBAN_ENV_ID=$(az containerapp env show \
  --name kanban-env \
  --resource-group kanban-app-rg \
  --query id --output tsv)

# ACR password: always fetch fresh from Azure, not from 1Password
# (1Password can drift if a rotation happens elsewhere)
export ACR_PASSWORD=$(az acr credential show \
  --name sportsevtmgrdev \
  --query "passwords[0].value" --output tsv)
```

For Supabase and Twilio secrets, fetch them from 1Password or copy them from `.env.local`. Never paste them into a file that is committed.

---

## Common commands

### Local dev

```bash
npm run dev                     # localhost:3000
docker compose up --build       # run in container locally
```

Next 16 refuses a second `next dev` in the same directory ("Another next dev server is already running"). Use `next build` + `next start -p <port>` for a parallel instance.

If the local server serves stale code, stop it and `rm -rf .next/dev` before starting again.

To test on a real phone: `next dev -H 0.0.0.0` and open `http://<LAN-IP>:3000`. `allowedDevOrigins` in `next.config.ts` already allows it; without that you get 403 on every JS chunk.

### Local Supabase stack

```bash
supabase start                  # Docker stack: db, auth, PostgREST, studio
supabase db reset               # replay all migrations + supabase/seed.sql
npm run seed:dev:local          # functional test data against the LOCAL stack
npm run seed:dev                # same script, but targets whatever .env.local points at (usually dev cloud)
npm run seed:perf               # PERF-01 volume data (see .env.perf.example)
```

**`supabase/seed.sql` is why `db reset` produces a working database.** Supabase's hosted platform grants `anon`/`authenticated`/`service_role` DML on public tables automatically, and no migration declares it. Newer CLI versions therefore leave a local build where PostgREST answers `42501 permission denied` on every table. The seed file restores exactly those grants, runs automatically after the migrations, and never reaches dev or prod (`db push` does not apply seed files).

If you see `42501` locally, check that `db reset`'s output contains `Seeding data from supabase/seed.sql`. A new table in a migration must be added to that file too. The header comment there explains why the list is enumerated rather than a blanket `grant on all tables`. Check `has_table_privilege` first when you hit it.

### Restore test harness (N68)

Two local, migrated databases to try the tenant-restore scripts on: `restore_harness_backup`
(a restored backup) and `restore_harness_live` (stands in for prod). Both live inside the
local stack. Needs the stack running, plus `psql`, `pg_dump` and `pg_restore` on PATH.

```bash
npm run test:restore-harness                      # builds both, runs diff-tenant.sh, tears down

eval "$(scripts/ops/test/restore-harness.sh setup [fixture.sql])"   # sets BACKUP_DB_URL, LIVE_DB_URL
# ... run diff-tenant.sh / the N68c write script / the N68d workflow's script against them ...
scripts/ops/test/restore-harness.sh teardown
```

- N68b, N68c and N68d use `setup` for the two URLs, change `$LIVE_DB_URL`, run the script
  under test, then `teardown`.
- `[fixture.sql]` runs on both databases first. Ids and timestamps in it must be fixed (see
  `restore-harness-fixture.sql`), or the two databases will differ on purpose-less columns.
- `setup` can be run again at any time: it tears down leftovers first.

### Local phone login

Works out of the box since 2026-08-28 (`fix/local-dev-login`). It used to fail for three separate reasons, all fixed:

1. **The Twilio provider was disabled locally.** `[auth.sms.twilio] enabled = false` in `supabase/config.toml` made every OTP request fail with `phone_provider_disabled`. The provider block itself is the switch. `config.toml` now ships `enabled = true` with dummy SIDs. No real SMS is sent, because `test_otp` intercepts the seeded numbers first. The `auth_token` still comes from `env(SUPABASE_AUTH_SMS_TWILIO_AUTH_TOKEN)`: set it to any non-empty string in `.env.local` (see `.env.local.example`) and export it before `supabase start`. Config is read only at start; `docker restart` doesn't re-read it.
2. **`test_otp` keys didn't match the app's phone format.** `normalizePhoneToE164()` in `src/lib/phone.ts` sends numbers without `+` (`46700000001`), so the keys in `config.toml` use that format.
3. **`npm run seed:dev` targeted the dev cloud project, not local.** Use `npm run seed:dev:local` (`scripts/seed-dev-local.sh`), which exports the local URL and service-role key first.

**Separate trap, same symptom, still applies:** `NEXT_PUBLIC_*` values are baked in at `next build`, not `next start`. A build made before the local env vars are set silently points at dev cloud. Login then fails with "We didn't recognize that number", which looks exactly like an OTP bug but is the wrong environment. **Check this first:**

```bash
grep -rl "127.0.0.1:54321" .next/static/chunks/
```

**Working local login:** phone `700000001`, country SE (+46), OTP code `000000`.

Twilio does not work locally. To test real SMS sending, deploy the branch to dev with `workflow_dispatch` instead of merging.

### Local tournaments (ADR-0005): Viadal + tournament engine

Three servers, one terminal each, in any order:

```bash
# 1. Viadal                    http://localhost:3000
cd ~/dev/sports-event-manager && npm run dev

# 2. Tournament API            http://localhost:5215  (runs EF migrations on start)
cd ~/dev/tournament-app/api && dotnet run --launch-profile http

# 3. Tournament web app        http://localhost:4200
cd ~/dev/tournament-app/web && npm start
```

Also needed:

- **Local Supabase** for Viadal: `supabase start` (see above) after a reboot.
- **SQL Server** for the API: `docker start tournament-sql` (port 14333). The connection string is in the API's user secrets.

**Try it:** log in at localhost:3000 as `+46709900002`, code `000000` (Seed Klubben is premium). Open Seed Race 2026, then the **Tournaments** card at the bottom of Home → "Open tournaments". A new tab opens on localhost:4200 and the address switches to `/tournaments` at once. `+46709900003` (invited, not confirmed) must not see the card.

**Where the config lives:**

| Where                                                                               | What                                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.env.local` here                                                                   | `TOURNAMENT_SIGNING_KEY_CURRENT` (local-only key from `node scripts/generate-tournament-key.mjs local`), `TOURNAMENT_TOKEN_ISSUER=http://localhost:3000`, `TOURNAMENT_ENGINE_SECRET`, `TOURNAMENT_APP_URL=http://localhost:4200` |
| API user secrets (`cd ~/dev/tournament-app/api && dotnet user-secrets list`)        | `Viadal:Issuer=http://localhost:3000`, `Viadal:EngineSecret`, which must be the **same value** as `TOURNAMENT_ENGINE_SECRET` above                                                                                               |
| `~/dev/tournament-app/web/src/environments/environment.development.ts` (gitignored) | `viadalOrigin: 'http://localhost:3000'`                                                                                                                                                                                          |

If the engine answers 401 to everything from Viadal, the two engine secrets have drifted apart. If the tab opens but lands on "Open the tournament from Viadal", `viadalOrigin` and `TOURNAMENT_APP_URL` don't name each other's exact origin.

**Stop them:** Ctrl-C in each terminal, or

```bash
for p in 3000 4200 5215; do lsof -ti tcp:$p -sTCP:LISTEN | xargs kill 2>/dev/null; done
```

### Generate Supabase types after a schema change

```bash
npx supabase gen types typescript \
  --project-id lhflutwvwvzawzbcuwup \
  > src/types/database.ts
```

New SQL functions, including trigger and RLS helpers, must be in `database.ts`. The type gate runs in the dev deploy after the migration.

### Build and push a Docker image to ACR by hand

```bash
az acr login --name sportsevtmgrdev
docker build --platform linux/amd64 \
  -t sportsevtmgrdev.azurecr.io/sports-event-manager:<TAG> .
docker push sportsevtmgrdev.azurecr.io/sports-event-manager:<TAG>
```

`--platform linux/amd64` is required on Apple Silicon, because Container Apps runs amd64. Tag with a commit SHA, never `latest`.

### Container App recipes (dev; swap names for prod)

```bash
# Deploy a specific image (normally automatic via deploy-dev.yml)
az containerapp update --name sports-event-manager-dev --resource-group sports-event-manager-dev-rg --image sportsevtmgrdev.azurecr.io/sports-event-manager:<TAG>

# Update a single env var
az containerapp update --name sports-event-manager-dev --resource-group sports-event-manager-dev-rg --set-env-vars KEY=value

# Stream logs
az containerapp logs show --name sports-event-manager-dev --resource-group sports-event-manager-dev-rg --follow

# List revisions
az containerapp revision list --name sports-event-manager-dev --resource-group sports-event-manager-dev-rg --output table

# Roll back to a previous revision
az containerapp revision activate --name sports-event-manager-dev --resource-group sports-event-manager-dev-rg --revision <revision-name>
az containerapp ingress traffic set --name sports-event-manager-dev --resource-group sports-event-manager-dev-rg --revision-weight <revision-name>=100
```

### Inspect Twilio message status

Twilio Console (subaccount `sports-event-manager`) → Monitor → Logs → Messaging. This is most useful when an OTP doesn't arrive, because it shows `Status` (Delivered / Failed / Undelivered) and `Error Code`.

---

## Lessons learned

Incident postmortems live in `.claude/reference/lessons-learned.md`. These are the smaller gotchas.

**Docker / build**

- Always build with `--platform linux/amd64` on Apple Silicon.
- `public/` must exist before `docker build`, even if empty.
- `output: 'standalone'` in `next.config.ts` is required for the Docker build (already configured).
- `NEXT_PUBLIC_*` vars are inlined at build time. Pass them with `--build-arg` to `docker build`, not just as runtime env. Symptom: `next build` crashes with "Supabase URL and API key are required".

**npm**

- Never run `npm audit fix --force`. It once silently downgraded Next.js 16 → 9.3.3 here. Plain `npm audit fix` is safe.
- Tests fail with about 68 false errors (localStorage) on Node 26. Use Node 22: run `nvm use` in the repo root, which reads `.nvmrc`.

**Azure CLI / zsh**

- Run multi-arg commands on a single line, so zsh doesn't misread backslash + newline.
- Wrap values in double quotes. `[`, `]` and `+` can trigger zsh globbing.
- An empty `$VAR` silently substitutes nothing. Verify with `echo "VAR: ${VAR:+SET, ${#VAR} chars}"` before running infra commands.
- `op item get --field` returns a hint by default, not the value. Add `--reveal` when scripting, or the hint ends up in your shell variable.
- Never write built-in Azure role GUIDs from memory. Look them up (`az role definition list --name AcrPush`).

**ACR**

- Each registry has two passwords for zero-downtime rotation. Use `password` for active workloads, keep `password2` as a backup, and rotate one at a time.
- `az acr credential renew` invalidates the old password immediately. Make sure no running deployment depends on it.
- "UNAUTHORIZED: authentication required" when pulling from ACR means `--registry-password` was empty or wrong.

**Container Apps**

- Lower tiers allow max one Container Apps Environment per region per subscription. That is why this app shares `kanban-env`. Pass the full resource ID to `--environment` when the environment is in another resource group.
- A `Failed` provisioning state blocks updates. Delete and recreate.
- `minReplicas: 0` can leave a real app permanently scaled to zero after a few failed startup probes: KEDA gives up. Never set prod to 0 (it runs `minReplicas: 2` as of 2026-12-01).
- "Probe of StartUp failed with status code: 1" in `ContainerAppSystemLogs_CL` means Azure cannot reach the container on the target port. Before you look for an app bug, check that `targetPort` matches the app port (3000), that `minReplicas` isn't 0, and that resources suffice.
- "ManuallyStopped" in container events does NOT mean someone stopped it. It is KEDA deactivating the revision.
- When creating a Container App, set the target port to 3000 straight away. The default 80 comes from the hello-world image.

**Twilio**

- "Error 21704: The Messaging Service contains no phone numbers": the number must be in the Service's Sender Pool, not just owned by the account.
- A number can belong to only one Messaging Service. Adding it to a new service silently removes it from the old one, and Supabase still returns 200 OK to the client while Twilio rejects the send. Symptom: the OTP page looks fine but no SMS arrives. Check Twilio's Messaging logs.
- Trial restrictions can persist on subaccounts even when the parent is paid. Check Geo Permissions for Sweden.

**Multi-tenant / security**

- `createSupabaseServiceClient()` bypasses RLS. Never use it with a `tenantId` from the client without first verifying the user is an admin of that tenant.
- The anon key is safe in the browser (RLS protects it). The service role key is server-side only, never `NEXT_PUBLIC_*`.
- All Supabase legacy keys start with `eyJh...` and differ only after the first `.`. Check the `role` claim if unsure.

---

## Never commit

- `.env.local`, `.env.production`, any `.env*` not ending in `.example`
- Anything from `az * credential show`
- Anything behind a "view"/"reveal" button in the Twilio Console or Supabase Dashboard
- Account SIDs, subscription-level secrets, real users' phone numbers

When in doubt, don't paste it in chat and don't commit it. Use 1Password (`op item create`) instead.
