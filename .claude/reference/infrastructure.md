# Infrastructure reference

> Read this when touching deploy config, secrets, environment setup, or CI/CD. Not loaded into every session by default — see the pointer in the core `CLAUDE.md`.

---

## Secrets storage (read this before any `op` call)

Prod secrets live in the **"Viadal Event Manager"** vault on the **Work**
account (`extrapreneurab.1password.com`) — not the old "Sports Event Manager"
vault on Personal. A cross-account move is not supported by the `op` CLI, so
always confirm you're pointed at the right account and vault before running an
`op` command. Every "in 1Password" reference below means this vault.

---

## Azure subscription

- Subscription ID: `dc64af83-c062-48db-abae-4cb73a478bb2`
- Region: `swedencentral`
- Shared Container Apps Environment: `kanban-env` in `kanban-app-rg` (free tier allows 1 env per region per subscription, so dev and prod Container Apps both use this same environment)
- Also on `kanban-env` since 2026-11-19 (N54): the tournament engine's API, Container App `tournament-api-prod`, owned by the separate repo `extrapreneur/tournament-app` and living in its own resource group `resourcegroup-extrapreneur-tournament-prod` (identity `id-tournament-api-prod`, registry `acrtournamentprod`, Sentry project `tournament-app`). Always one replica. Its deploy SP (`github-actions-tournament`) joins `kanban-env` through a custom role "Container Apps Environment Joiner" (read + join). There is one engine and it trusts only prod Viadal (ADR-0005); dev Viadal cannot reach it (N56). Its own docs: `DEPLOY.md` in that repo.

## Dev environment

- Resource group: `sports-event-manager-dev-rg`
- ACR: `sportsevtmgrdev` (`sportsevtmgrdev.azurecr.io`)
- Container App: `sports-event-manager-dev`
- URL: `https://sports-event-manager-dev.lemonbay-48b8af2a.swedencentral.azurecontainerapps.io`
- Service principal: `github-actions-sports-event-manager`
- Supabase project ref: `lhflutwvwvzawzbcuwup` (the `wvw` letter pattern is correct — three letters: w, v, w)
- Supabase URL: `https://lhflutwvwvzawzbcuwup.supabase.co`
- Twilio subaccount: `sports-event-manager` (SID in 1Password)
- Sentry project: `viadal-event-dev` in org `extrapreneur` — https://extrapreneur.sentry.io/projects/viadal-event-dev/ (added 2026-08-25, REL-02)

## Perf environment (PERF-01 load testing)

Created 2026-09-01 for the PERF-01 load run. **Disposable** — holds only seeded
volume data, no real phone numbers, nothing anyone else depends on.

- Supabase project ref: `jsusfleoufnjfrgsshmi` (eu-north-1, ~10 USD/month)
- Container App: `sports-event-manager-perf` in `sports-event-manager-dev-rg`,
  on the shared `kanban-env`
- URL: `https://sports-event-manager-perf.lemonbay-48b8af2a.swedencentral.azurecontainerapps.io`
- CPU/memory sized to match prod: 0.5 vCPU, 1 GiB per replica. Replica count
  does NOT match prod: this env runs min 2 / max 3 for measurement, while prod
  runs `minReplicas: 1` (see Prod environment below). The PERF-01 result does
  not depend on this difference — the 2026-09-01 run found replica count is
  not the constraint (3 → 5 moved throughput by 2 rps) — but the two configs
  are not identical and shouldn't be described as such.
- **Scaled to `minReplicas 0` between runs** so it costs nothing idle. Scale it
  back up before measuring, and check `az containerapp replica list` — a run
  against a cold or single replica is not comparable to an earlier one.
- Config is in `.env.perf` (gitignored). `scripts/perf-env.ts` reaches this
  project through an **exact-ref allowlist**: dev is explicitly refused, prod is
  refused by default-deny. Never add either.
- Auth rate limits are raised here (`sign_in_sign_ups = 500`) because the
  harness signs in 90 users at the start of a run. Phone auth is enabled;
  the harness uses password sign-in on the seeded +4672000xxxx pool.

To delete when PERF-01 is closed: `az containerapp delete` plus removing the
Supabase project, and drop the allowlist entry in `scripts/perf-env.ts`.

## Prod environment

- Resource group: `sports-event-manager-prod-rg`
- ACR: `sportsevtmgrprod` (`sportsevtmgrprod.azurecr.io`), admin-enabled, credentials in 1Password as "ACR sportsevtmgrprod"
- Container App: `sports-event-manager-prod`
- URL: `https://sports-event-manager-prod.lemonbay-48b8af2a.swedencentral.azurecontainerapps.io`
- Service principal: `github-actions-sports-event-manager-prod` — scoped only to prod-rg with Contributor + AcrPush on the ACR
- Supabase: separate prod project in Stockholm region (project ref in 1Password)
- Twilio: separate Messaging Service "Sports Event Manager Prod" in the same subaccount as dev
- **Important:** `minReplicas: 1` is required (default `null`/0 causes startup probe failures, see `.claude/reference/lessons-learned.md`)
- **Custom domain:** `https://app.viadalevent.se` — configured on the prod Container App via a managed certificate on the shared `kanban-env` environment. This is the primary prod URL; the Azure-generated URL above still works as a fallback. (Verified by Frida 2026-10-22.)
- Sentry project: `viadal-event-prod` in org `extrapreneur` — https://extrapreneur.sentry.io/projects/viadal-event-prod/ (added 2026-08-25, REL-02)

## Twilio sender setup (MVP-phase)

- Dev Messaging Service: Swedish number +46728101619
- Prod Messaging Service: Swedish number +46766900096
- Dev login can be tested via Supabase Test Phone Numbers — number `<dev test number>` with fixed OTP code `000000` (dev Supabase project `lhflutwvwvzawzbcuwup`), bypasses Twilio entirely
- Prod login has always used the real Twilio sender — no Supabase Test Phone Number entry was ever added to prod (confirmed 2026-08-18; the earlier note claiming otherwise was incorrect)

### Send SMS hook — one-time codes from the tenant's sender (B14)

With the hook enabled, Supabase Auth no longer sends one-time codes itself.
Every code (login, invite confirmation, claim) is POSTed to
`/api/auth/send-sms-hook`, which sends it with the app's own Twilio env vars,
from the tenant's alphanumeric name (N13) when the number belongs to exactly
one tenant with a name, otherwise from `TWILIO_PHONE_NUMBER`.
The message body names the tenant on every tier when the number belongs to
one tenant ("Your Viadal code is …"); only the sender name is Professional.
`src/lib/sms/otp-sender.ts` has the rule.

**Fallback sender name.** Where no tenant name applies (a system admin, a
number in several tenants, a tenant without a sender name), the hook sends
from `OTP_FALLBACK_SENDER_NAME` — the app's own name, `ViadalEvent` — instead
of the bare number, and retries from `TWILIO_PHONE_NUMBER` if Twilio refuses
it. It is a GitHub repository **variable** (not a secret; one value for dev
and prod), passed by both deploy workflows. Unset, blank or invalid (Twilio's
rule: at most 11 ASCII letters/digits/spaces, at least one letter — "Viadal
Event" is 12) means the number, as before. Only the hook reads it; the SMS
worker, invites and GDPR warnings keep `TWILIO_PHONE_NUMBER`.

The **Twilio sender in the Supabase dashboard** (Authentication → SMS
provider) is not used while the hook is enabled. It matters only after a
rollback (hook off), so set it to the same name there too: then a rollback
sends codes from `ViadalEvent` rather than an unknown number.

**Blast radius:** while the hook is enabled, every sign-in in that environment
depends on the Container App being up and on `SEND_SMS_HOOK_SECRET` matching
the dashboard. The route fails closed (500) if the secret is unset. The
emergency rollback is the dashboard toggle below — turning the hook off puts
GoTrue back on its own Twilio config instantly, no deploy needed.

Enabling it, per environment (dev first, verify, then prod):

1. Supabase dashboard → Authentication → Hooks → **Send SMS hook** → HTTPS,
   URL `<APP_URL>/api/auth/send-sms-hook`. Generate the secret there
   (`v1,whsec_…`) but **do not enable yet**.
2. Store the secret as GitHub secret `DEV_SEND_SMS_HOOK_SECRET` /
   `PROD_SEND_SMS_HOOK_SECRET` (and in 1Password). Deploy, so the Container App
   gets `SEND_SMS_HOOK_SECRET`.
3. Enable the hook in the dashboard. Sign in with a real phone and check the
   sender.

Order matters: enabling the hook before the deploy has the secret means every
code request gets a 500 and nobody can sign in.

Locally the hook is off (`supabase/config.toml`): Twilio does not work locally
and the test OTP numbers do not need it.

### `SMS_COST_PER_SEGMENT` — the rate the N24 cap enforces on

Optional env var. Unset, the app uses **0.70 per segment**
(`src/lib/sms/cost.ts`), in whatever currency `SMS_COST_CURRENCY` names —
SEK today.

Renamed from `SMS_SEK_PER_SEGMENT` on 2026-10-22 so the currency is not
baked into the variable name. **The old name is still read as a fallback**,
so an environment that has it set keeps working; set the new name and drop
the old one when convenient.

**Measured, not guessed (2026-10-22).** Twilio's usage summary for September
2026 on this account: **$1.81 across 28 outbound segments = $0.0646 per
segment**, which is about 0.70 SEK at ~10.8 SEK/USD. Verify it the same way —
Console → **Monitor → Usage → Usage summary**, pick a month with real traffic,
expand _Programmable Messaging → SMS → Outbound SMS_, and divide spend by
segments. That is what the account was actually charged, which the public
price list is not.

Rounded slightly up from the 0.65 today's exchange rate gives exactly. The
price is quoted in USD and the rate moves; a rate that is a little high stops
a tenant marginally early, while one that is too low lets them past the cap
unnoticed. Early is the right direction for the error.

Set the env var to override without a deploy when pricing or the exchange rate
moves enough to matter. To change the currency itself, edit `SMS_COST_CURRENCY`
in `src/lib/sms/cost.ts` — one edit, and past totals restate automatically
because `sms_usage` stores segments rather than money. `isUsingFallbackRate()` reports whether the built-in
figure is in use, and the cap's log lines say so.

**Two costs this rate does not cover**, both deliberate:

- **Login OTP.** Sent through the Send SMS hook (B14, see above) since that
  shipped, before that by Supabase Auth itself. Either way it lands on the
  invoice but never in `sms_usage`, and it is never capped (N24): a cap that
  can stop sign-in codes locks people out. Every per-tenant figure is an
  undercount by that much.
- **Phone number rental.** A fixed **$3 per number per month** (3 numbers =
  $9.00 in the same September summary — more than all the message traffic put
  together, which was $1.81). It is not per-segment and does not belong in
  this rate; it belongs to N13's dedicated-sender decision.

## GitHub Secrets

**19 secrets per environment as of SYS-03 (2026-09-02)**, up from 18 — the
`*_SENTRY_API_TOKEN` addition below. Read the workflow rather than this list
if they ever disagree again.

**Dev (19) — naming is NOT uniformly prefixed, unlike prod. Verified against `deploy-dev.yml`:**
`DEV_SUPABASE_URL`, `DEV_SUPABASE_ANON_KEY`, `DEV_SUPABASE_SERVICE_ROLE_KEY`, `DEV_APP_URL`, `DEV_SENTRY_DSN`, `DEV_SENTRY_ORG`, `DEV_SENTRY_PROJECT`, `DEV_SENTRY_AUTH_TOKEN`, `DEV_SENTRY_API_TOKEN` (these nine have the `DEV_` prefix), plus `AZURE_RESOURCE_GROUP_DEV` (suffix, not prefix), and `AZURE_CREDENTIALS`, `REGISTRY_LOGIN_SERVER`, `REGISTRY_USERNAME`, `REGISTRY_PASSWORD`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, `CRON_SECRET`, `SUPABASE_ACCESS_TOKEN` (no prefix at all).

**Prod (21):** Consistently `PROD_`-prefixed — `PROD_SUPABASE_URL`, `PROD_SUPABASE_ANON_KEY`, `PROD_SUPABASE_SERVICE_ROLE_KEY`, `PROD_APP_URL`, `PROD_AZURE_CREDENTIALS`, `PROD_AZURE_RESOURCE_GROUP`, `PROD_REGISTRY_LOGIN_SERVER`, `PROD_REGISTRY_USERNAME`, `PROD_REGISTRY_PASSWORD`, `PROD_TWILIO_ACCOUNT_SID`, `PROD_TWILIO_AUTH_TOKEN`, `PROD_TWILIO_PHONE_NUMBER`, `PROD_SENTRY_DSN`, `PROD_SENTRY_ORG`, `PROD_SENTRY_PROJECT`, `PROD_SENTRY_AUTH_TOKEN`, `PROD_SENTRY_API_TOKEN`, `PROD_CRON_SECRET`, `PROD_BACKUP_SLOTS_LIST_URL`, `PROD_RESTORE_PREVIEW_READ_URL` — with one exception: `SUPABASE_ACCESS_TOKEN`.

**`SUPABASE_ACCESS_TOKEN` is the only genuinely shared secret.** Same unprefixed name in both workflows; it authenticates the Supabase CLI for `db push` and `db:types`. Everything else is per-environment.

**Note:** `*_APP_URL` is the Azure Container App URL, `*_SUPABASE_URL` is the Supabase API URL — they are NOT the same thing and have caused confusion in the past. Double-check before pasting. When adding a new dev secret, match the existing (inconsistent) name in `deploy-dev.yml` rather than assuming a `DEV_` prefix.

**Sentry (5 per environment, `DEV_`/`PROD_`-prefixed like everything else):** `*_SENTRY_DSN`, `*_SENTRY_ORG`, `*_SENTRY_PROJECT`, `*_SENTRY_AUTH_TOKEN`, `*_SENTRY_API_TOKEN`. Two separate Sentry projects (`viadal-event-dev`, `viadal-event-prod`), so the DSN differs per environment — an earlier version of this section claimed one shared project and unprefixed names, which was wrong. `SENTRY_ENVIRONMENT` (`development`/`production`) is hardcoded per workflow, not a secret.

**`*_SENTRY_AUTH_TOKEN` and `*_SENTRY_API_TOKEN` are two separate secrets with two separate scopes — do not merge them.**
`*_SENTRY_AUTH_TOKEN` is build-only: a Docker `ARG` (never a Dockerfile `ENV`, so never persisted into the pushed image's filesystem layers) used only for source-map upload during `next build`. It needs only the `project:releases` scope.
`*_SENTRY_API_TOKEN` is runtime-only: both deploy workflows pass it to `az containerapp update --set-env-vars`, the same mechanism `SUPABASE_SERVICE_ROLE_KEY` already uses — Container Apps injects it straight into the running process's environment, with no image involved. SYS-03's `/admin/health` reads it there (`process.env.SENTRY_API_TOKEN`) to query Sentry's `GET /issues/` API for live unresolved-issue counts, which needs `project:read` (+ `org:read`) — scopes a release-upload token does not carry.
This split exists because SYS-03 originally tried to reuse `*_SENTRY_AUTH_TOKEN` for both purposes (2026-09-02) and got a 403 from Sentry's API at runtime — the existing token only had `project:releases`. If either token's scope ever needs widening, keep the two purposes on separate tokens rather than reaching for a shared superset again.

**`DEV_VAPID_PUBLIC_KEY` / `PROD_VAPID_PUBLIC_KEY` (N31, web push)** — the VAPID public key, passed as runtime env `VAPID_PUBLIC_KEY` by both deploy workflows (not a `NEXT_PUBLIC_*` build arg: the official account page reads it server-side and hands it to the browser as a prop). Each environment has its own key pair — a push subscription is bound to the public key it was created with, so a pushed message only arrives if it is signed with the matching private key. If the secret is unset the env var is empty and the "Push notifications" row is hidden, so deploying before the secret exists is harmless. The private half (`*_VAPID_PRIVATE_KEY`) is passed as runtime env `VAPID_PRIVATE_KEY` and signs every push the announcement sender (`src/lib/push/send.ts`) makes; without it, publishing still works and sends SMS, but no push goes out (logged as a warning). The sender also uses `NEXT_PUBLIC_APP_URL` as the VAPID subject and skips push unless it is `https://`, because Apple rejects a localhost subject — so a local run never pushes, the same as SMS. Generate a pair with `npx web-push generate-vapid-keys`. Rotating a pair invalidates every existing subscription in that environment — users have to re-enable push.

**`CRON_SECRET` / `PROD_CRON_SECRET`** guard the scheduled route handlers (`api/cron/sms-worker`, `api/cron/gdpr-warning` — SEC-09). The same value must also exist in that environment's Supabase Vault, since pg_cron reads its own copy to make the call (see migration 0029). The handlers fail closed with 401 when the env var is unset.

**`PROD_BACKUP_SLOTS_LIST_URL` (N46)** — the `db-snapshots` container URL with a list-only (`sp=l`) SAS token, passed as runtime env `BACKUP_SLOTS_LIST_URL`. The daily cron uses it to check that the weekly backup is fresh and reports to Sentry if not. It must never carry `r`: the blobs are full prod dumps. It expires (one year when created as documented); creation, verification and renewal are in `docs/ops/backup-and-restore.md` §4c. Prod only, no dev counterpart.

**`PROD_RESTORE_PREVIEW_READ_URL` (N25)** — the `restore-previews` container URL (same storage account as `db-snapshots`) with a read + list SAS token scoped to THAT container only, passed as runtime env `RESTORE_PREVIEW_READ_URL`. The Backups page reads the tenant restore previews written by `restore-tenant-diff.yml` through it. It cannot reach `db-snapshots`. Expires; creation and renewal in `docs/ops/backup-and-restore.md` §6. Prod only.

**`DEV_SEND_SMS_HOOK_SECRET` / `PROD_SEND_SMS_HOOK_SECRET` (B14)** — the Standard Webhooks secret (`v1,whsec_…`) generated in that environment's Supabase dashboard for the Send SMS hook, passed as runtime env `SEND_SMS_HOOK_SECRET`. Must match the dashboard exactly; see "Send SMS hook" above for the enable order.

**Tournament engine (ADR-0005)** — five runtime env vars, unprefixed for dev and `PROD_`-prefixed for prod, like `CRON_SECRET`. Unlike every secret above, both workflows pass them through the step's `env:` and reference `$VAR` in the script, never `${{ secrets.* }}` inline: the signing keys are JSON full of double quotes, which inline interpolation would splice into the shell script and break the quoting of, reaching the app mangled without any error. Unset values are empty, and the app fails closed on each, so deploying before a secret exists is harmless.

| Env var                          | Dev secret                       | Prod secret                           | What it is                                                                                                                                                                                                                                                   |
| -------------------------------- | -------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TOURNAMENT_SIGNING_KEY_CURRENT` | `TOURNAMENT_SIGNING_KEY_CURRENT` | `PROD_TOURNAMENT_SIGNING_KEY_CURRENT` | ES256 private JWK (one line of JSON, with `kid`) that signs tournament tokens. Its public half is served at `/.well-known/jwks.json`. Generate with `node scripts/generate-tournament-key.mjs <dev\|prod> \| gh secret set <name>`; one key per environment. |
| `TOURNAMENT_SIGNING_KEY_NEXT`    | `TOURNAMENT_SIGNING_KEY_NEXT`    | `PROD_TOURNAMENT_SIGNING_KEY_NEXT`    | Only during a key rotation (steps in `src/lib/tournament/keys.ts`); normally unset.                                                                                                                                                                          |
| `TOURNAMENT_TOKEN_ISSUER`        | `TOURNAMENT_TOKEN_ISSUER`        | `PROD_TOURNAMENT_TOKEN_ISSUER`        | The tokens' `iss`. Prod `https://app.viadalevent.se`, dev the dev app's URL. The engine's config for the same environment must name exactly the same value. Not secret, but follows the same path.                                                           |
| `TOURNAMENT_APP_URL`             | `TOURNAMENT_APP_URL`             | `PROD_TOURNAMENT_APP_URL`             | The tournament app's origin (ADR-0005 §7), which the officials' Tournaments tab opens and answers token requests from. Not secret; unset hides the tab. The tournament app's `VIADAL_ORIGIN` must name this Viadal in turn.                                  |
| `TOURNAMENT_ENGINE_SECRET`       | `TOURNAMENT_ENGINE_SECRET`       | `PROD_TOURNAMENT_ENGINE_SECRET`       | Shared secret the engine sends as `Bearer` to `GET /api/internal/events/{id}/officials`. Same value in the engine's config for that environment. Generate with `openssl rand -base64 32`.                                                                    |

Keep a copy of each in 1Password ("Viadal Event Manager", Work account). Losing a signing key before anything depends on it only means generating a new one; once the engine trusts it, replace it by a rotation, not a swap.

---

## CI/CD workflows

- `.github/workflows/deploy-dev.yml` — auto-deploys on push to `main`
- `.github/workflows/deploy-prod.yml` — manual trigger (`workflow_dispatch`) on main. Uses `environment: production`: required reviewers fridisbredis and eduardoOlguin (one approval is enough), deployment branches limited to `main` (N75), so the workflow's `v*` tag trigger no longer gets past the environment.

**Types gate:** both deploy workflows apply migrations, regenerate `src/types/database.ts` and fail if it differs from the committed file (`scripts/check-db-types-current.sh`). Dev regenerates from dev (`npm run db:types`), prod from prod (`npm run db:types:prod`), so each compares against the database it just migrated (B26). A prod run that waited for approval while `main` moved on deploys the commit it was started on; it now warns ("Deploying an older commit than main") before touching prod, and passes the gate as long as that commit matches prod's schema.

**Image tagging:** Always tag with `${{ github.sha }}`, not `latest`. Azure Container Apps doesn't detect updates if the tag doesn't change.

**Docker layer cache:** Separate scopes for dev and prod (`scope=dev`, `scope=prod`) so they don't interfere.

**Single revision mode:** Both Container Apps are in Single revision mode so each deploy replaces the previous.

---

## Secrets handling

- Always copy URLs and keys directly from source-of-truth UIs (Supabase Dashboard Copy button, `az` CLI output), never retype or rely on copies-of-copies
- When a secret seems "stuck wrong," hardcode the value in workflow.yml temporarily to isolate — the secret will either be the bug or eliminated as variable
- Browser DevTools is source of truth for what `NEXT_PUBLIC_*` values got baked in — search the loaded JS bundle

### Service principal client secrets expire (N75)

All three app registrations log in with a client secret, not OIDC. When a secret expires, the
workflow that uses it fails at `azure/login` (or the health card goes to "unknown"). Nothing warns
you before that. Read from Entra ID on 2026-11-30:

| App registration                           | App ID                                 | Used by                                                                    | Secret expires |
| ------------------------------------------ | -------------------------------------- | -------------------------------------------------------------------------- | -------------- |
| `github-actions-sports-event-manager`      | `ca739631-6efc-4ee2-ab30-d7a4365dc58e` | `AZURE_CREDENTIALS` → deploy-dev                                           | 2027-06-22     |
| `github-actions-sports-event-manager-prod` | `60aa21e7-21f3-49a9-9da0-c39f5d4253ec` | `PROD_AZURE_CREDENTIALS` → deploy-prod                                     | 2027-06-23     |
| `health-reader-sports-event-manager`       | `298885f2-faff-4fba-bf3a-5a61a187cd6d` | `AZURE_HEALTH_CLIENT_SECRET` → runtime env in both apps (health dashboard) | 2027-10-13     |

Check the current dates (the display-name filter is a prefix match, so the first command also
lists the prod app):

```bash
az ad app list --display-name github-actions-sports-event-manager \
  --query "[].{name:displayName, appId:appId, end:passwordCredentials[].endDateTime}" -o table
az ad app list --display-name health-reader-sports-event-manager \
  --query "[].{appId:appId, end:passwordCredentials[].endDateTime}" -o table
```

**Rotate** a month before expiry. Add the new secret before removing the old one, so a deploy that
runs in between still works:

1. Add a new secret next to the old one (`--append` keeps the old one valid):
   `az ad app credential reset --id <appId> --append --display-name rbac --years 1 --query password -o tsv`
2. Update the GitHub secret. Deploy SPs take the JSON that `azure/login@v2` expects:
   `{"clientId":"<appId>","clientSecret":"<new>","subscriptionId":"<sub>","tenantId":"<tenant>"}`.
   Pipe it in with `gh secret set AZURE_CREDENTIALS` (or `PROD_AZURE_CREDENTIALS`) so the value
   never ends up in shell history. For the health reader, set only `AZURE_HEALTH_CLIENT_SECRET`.
   Save the new value in 1Password ("Viadal Event Manager").
3. Check that it works: run deploy-dev, then deploy-prod (Run workflow on main). The health-reader
   secret is runtime env, so it only takes effect after a deploy, in both environments.
4. Remove the old secret: find its `keyId` with `az ad app credential list --id <appId>`, then
   `az ad app credential delete --id <appId> --key-id <keyId>`.
5. Update the dates in the table above.

---

## Quick reference commands

### Common Azure CLI checks

```bash
# List all Container Apps in subscription
az containerapp list --query "[].{name:name, rg:resourceGroup, fqdn:properties.configuration.ingress.fqdn}" --output table

# Check revision health for a Container App
az containerapp revision list \
  --name <app-name> --resource-group <rg> \
  --query "[].{name:name, active:properties.active, health:properties.healthState, replicas:properties.replicas, image:properties.template.containers[0].image}" \
  --output table

# Tail console logs from a specific revision
az containerapp logs show \
  --name <app-name> --resource-group <rg> \
  --revision <revision-name> \
  --type console --tail 100

# Log Analytics workspace for kanban-env Container Apps
# Workspace customer ID: de1cb037-f845-4b44-8f8a-6a011394bce2
az monitor log-analytics query \
  --workspace de1cb037-f845-4b44-8f8a-6a011394bce2 \
  --analytics-query "ContainerAppSystemLogs_CL | where ContainerAppName_s == '<app-name>' | order by TimeGenerated desc | take 30 | project TimeGenerated, Log_s, Reason_s" \
  --output table
```

### Manual prod deploy

```bash
# Via UI: Actions → Deploy to prod → Run workflow → main
# Then approve in Environment → production (fridisbredis or eduardoOlguin)
#
# Tag pushes (v*) still trigger the workflow but are rejected: since N75
# 'production' only accepts the branch main. Add a 'v*' tag policy on the
# environment if tag deploys are ever wanted again.
```
