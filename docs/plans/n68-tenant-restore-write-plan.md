# N68 — Restore a single tenant (the write): implementation plan

**Card:** N68 "Restore a single tenant: the write (N25 step 3)" (artifact
`0d4a329a-8d47-4153-ac2f-c57f236e2fea`, item `N68`). Follows N25 steps 1-2 (Backups
page, restore preview), N94 (restore drill step A) and B54 (preview stderr kept private).
**Status:** Planned, not started. Plan written 2026-12-15 against `main` @ `06f46c2`.
Open decisions are being worked through one at a time (§5): item 2 decided, item 3 under
discussion, items 4-7 next.
**Source of truth:** the card's `detail` and `note`; the 2026-12-15 notes override the
detail where they conflict.

---

## 1. Decided (not reopened here)

1. **Option C.** The restore is a GitHub Actions workflow started by hand in GitHub, like
   the preview. No dispatch token in the app. Own GitHub environment with a required
   reviewer. The new prod write credential exists only as a secret of that environment
   (B56). Logs as silent as the preview's; stderr to private storage (the repo is public).
2. **Inputs:** source + `tenant_id` + the tenant name typed as confirmation, checked by the
   workflow. The source is a dropdown of five fixed slots: the four weekly slots `0`-`3`
   and one restore slot `pre-restore` (decision 13). Undo = the same restore with
   `pre-restore` as its source. No free-text source (Eddo, 2026-12-17).
3. **Flow:** Backups → Restore previews → a tenant's preview → new "Restore this tenant"
   section at the bottom of the preview page (source/tenant id to enter, which slot the preview is for, who
   regains/loses access, claim conflicts that come back, warnings repeated) → link to the
   restore workflow. The Backups page box becomes a short pointer to the previews.
4. Access regain/lose and claim-conflict counts are added to `diff-tenant.sh` and the page.
5. **Restoring a week means restoring that week.** A restore table in the backup gets the
   backup's rows; a restore table missing from the backup is emptied for the tenant
   (today `task_items`, `task_item_ticks`); keep-live tables are never touched.
6. **The write:** one transaction with `session_replication_role = replica` (verified as
   `postgres` in prod 2026-12-15). The transaction checks the tenant's referential
   integrity itself before commit. Refuses if live changed since the preview. A prod
   snapshot right before the write. An `audit_events` row (new action, e.g.
   `tenant_restored`).
7. **Files:** upload only files that restored rows reference and that are missing live.
   Never delete files.
8. **Deleted users (Eddo, 2026-12-15):** restored rows that point at an account deleted
   since the backup get what deleting the account did to them at the time: each FK to
   `auth.users` has its `ON DELETE` action applied (rows deleted, or the user id set to
   null). The restore does not refuse because of them.
9. **GDPR revival (Eddo, 2026-12-15): accepted, with a photo skip.** A restore can bring
   back names, phones and avatars that the SEC-09 anonymisation erased after the backup.
   Accepted because the jobs select by rule, not by memory: `anonymize_inactive_users()`
   (03:00 nightly) and `list_gdpr_avatar_cleanup()` pick rows by
   `auth.users.last_sign_in_at` ≥ 24 months, and `auth.users` is never restored, so the
   next nightly run erases the revived rows again (at most about one day). Example: Anna
   is anonymised on 1 March 2028; a restore of 28 February on 3 March brings her back; the
   03:00 run that night erases her again. Not reachable before 2028-07-10 (oldest prod
   sign-in 2026-07-10). The one addition: N68e does not upload avatar files for rows that
   `list_gdpr_avatar_cleanup()` lists after the commit. Decision 8 does not cover this:
   anonymisation never deletes accounts, and deleting an account only nulls `user_id`.
10. **The `tenants` row (Eddo, 2026-12-15): never touched.** The restore leaves the whole
    row live, `color_palette` included. Tier, name, slug, flags, SMS sender and
    `sms_period_start` are system-admin decisions, not the club's data: a restore brings
    back the club's data, not a tier upgrade made after the backup. `color_palette` is the
    one column a tenant admin can change, but it is cosmetic and the club can set it back
    in seconds, so restoring it is not worth an extra prod write. New columns on `tenants`
    stay live with no further decision. `supabase/tenant-restore-tables.txt` moves
    `tenants` from `restore` to `keep-live` in N68b, so the preview and the write agree.
11. **Reviewers (Eddo, 2026-12-15): the same as the `production` environment.**
    `fridisbredis` and `eduardoOlguin`, one approval is enough, "Prevent self-review" off.
    This is the established prod-deploy flow and the wanted one: whoever starts the run
    may approve it. The gate keeps the other repo writers (anyone can press Run) from
    restoring without one of them, and keeps the write credential out of reach of every
    other workflow. The undo is the pre-restore snapshot, not a second approver.
12. **Write credential (Eddo, 2026-12-15): `postgres` for v1, as a `tenant-restore`
    environment secret** (proven in prod for `session_replication_role`, decision 6). The
    repo-level `PROD_DB_URL` stays as it is (risk 5). A dedicated restore role was not chosen: whether Supabase's `postgres` can grant
    `SET ON PARAMETER session_replication_role` to another role is unknown, and testing it
    would block N68c/N68d. It can be revisited later.
13. **One restore slot (Eddo, 2026-12-17; replaces the 2026-12-16 timestamped
    `pre-restore_<ts>` files).** The pre-restore snapshot is one fixed file,
    `pre-restore.tar.gz` in `db-snapshots`, next to `weekly-slot-0..3`. It never replaces
    a weekly slot.
    - **It holds the state before the last successful restore.** The workflow uploads the
      snapshot as `pre-restore-pending.tar.gz` and copies it over `pre-restore.tar.gz`
      only after the write has committed. A `dry_run`, a refused run, or a write that
      fails and rolls back never touches the restore slot, so the previous restore's undo
      point survives.
    - **Only the latest restore can be undone.** Each successful restore overwrites the
      slot. An undo is itself a restore, so it overwrites the slot too: undoing again
      redoes.
    - **Empty until the first restore.** Picking `pre-restore` when the file does not
      exist stops with a plain message.
    - **Retention: 28 days, deleted by an Azure lifecycle rule** limited to the
      prefixes `pre-restore.` and `pre-restore-pending.` (covers the slot and a leftover
      pending file). Not the bare `pre-restore`: that would also match manual dumps named
      `pre-restore-<date>_pre-migration_<ts>.tar.gz`
      (`docs/ops/backup-and-restore.md` passes `pre-restore-<date>` to `snapshot-prod-db.sh`). The same as the weekly slots
      (~28 days of every tenant's data), so no new retention class. The undo window is
      28 days or until the next successful restore, whichever comes first.
    - Retention of the manual `snapshot-prod-db.sh` dumps is not covered here and was not
      found documented. The rule's prefixes above are chosen so it never touches them.
14. **What the restore removes from people (Eddo, 2026-12-16): (b) only, as a separate
    card, not part of N68.** The workflow saves the two lists of §6 (people to re-invite;
    shifts lost by people who stay) as a private file just before the write, deleted
    after 28 days like the pre-restore snapshot. No list on the preview page (a). New
    scope: a follow-up card, to be decided and prioritised on its own; N68a-f do not wait
    for it.

15. **No preview age limit (Eddo, 2026-12-16).** A preview is for one slot and one
    tenant. To restore another slot, run a new preview of that slot first; the restore
    refuses when the source or tenant does not match the stored preview. How old the
    preview is does not matter. The restore also refuses when the source blob's current
    ETag differs from the one stored in the preview (`source_etag`): the backup changed
    since the preview (see N68d, step 1 and 3). This includes `weekly-slot-<n>`, which is
    overwritten every 4 weeks.

## 2. Steps (one PR each)

### Dependencies

| PR                     | Needs                                        | Parallel with |
| ---------------------- | -------------------------------------------- | ------------- |
| N68a migration         | nothing                                      | N68b, N68c    |
| N68b preview additions | nothing                                      | N68a          |
| N68c write script      | N68b (shared fingerprint SQL + report field) | N68a          |
| N68d workflow          | N68c, and N68a **in prod** before a real run | —             |
| N68e files             | N68d (runs as a step in its workflow)        | N68f          |
| N68f UI                | N68b (report fields), N68d (the link target) | N68e          |

The test harness (two local migrated databases, `scripts/ops/test/restore-harness.sh`)
lands first, as its own small PR before N68b. N68b, N68c and N68d reuse it.

Every PR is safe to deploy without the later ones. The one rule: **no real restore in prod
before N68f** (the regain/lose list and "will be emptied" warnings are only readable on
the page from then on). A `dry_run` before that is fine.

The order differs from "migration → script → workflow → preview → UI": the preview
additions move before the write script, because the write's "live changed?" check needs
the fingerprint the preview stores.

### N68a — audit action `tenant_restored`

- **Files:** `supabase/migrations/<ts>_audit_tenant_restored.sql` (widen
  `audit_events_action_check`; template `20261209145011_audit_tenant_sms_period_changed.sql`),
  `src/types/app.ts:155` (action union). No locale label: there is no audit-log page
  (nothing in `src` reads `audit_events`), and no other action has a label.
- **DB change:** yes. Class `replace` (as the template), so a prod snapshot on the `Data:`
  line. No new SQL function, so `database.ts` is unchanged.
- **Local test:** `db reset`; insert a row with `action = 'tenant_restored'`.
- **Depends on:** nothing. Must be in prod before the first real restore.

### N68b — preview accepts the restore slot and reports what the write needs

- **`.github/workflows/restore-tenant-diff.yml`:** keep the `slot` dropdown (`:37`) and add
  one choice, `pre-restore` (decision 13). `0`-`3` map to `weekly-slot-<n>.tar.gz` as
  today; `pre-restore` maps to `pre-restore.tar.gz`. If that file does not exist yet, stop
  with "No restore has been made yet, so there is nothing to undo." Write `source=`
  metadata (the blob name); keep `slot`/`isoweek` for weekly sources. Keep
  `restored-storage-*` until after the diff (today deleted at `:122`); the file check
  needs it.
- **`scripts/ops/diff-tenant.sh`, new report fields:**
  - `live_fingerprint` per restore table: md5 over the live rows ordered by primary key,
    all live columns. The query lives in a new shared `scripts/ops/tenant-fingerprint.sql`
    so preview and write compute it identically.
  - `access`: user ids that regain / lose access, and role changes (from `user_roles`).
    Names are resolved by the app at display time.
  - `claim_conflicts_returning`. **Educated guess:** already derivable as `would_add` on
    `participant_claim_conflicts` (resolving a conflict deletes its row). Add the field
    explicitly anyway.
  - `blocking`: columns in live that are NOT NULL, have no default and are absent from the
    backup. The write's `COPY` would fail on them; today they show only as column drift.
  - `files`: per bucket, referenced / missing live / missing from the archive. Live is
    checked read-only via `storage.objects`; no new secret.
  - `source` (blob name) next to the existing `slot` label.
- **`scripts/ops/diff-tenant.sh`, Windows fixes** (decided 2026-12-17: here, not a
  separate PR, since this step rewrites the file anyway): the `\copy` temp paths from
  `mktemp` (`:69`, `:147`) must be paths Windows psql can read, and psql output must have
  `\r` stripped (CRLF). Then remove the TMPDIR and psql-shim workarounds from
  `scripts/ops/test/restore-harness.test.sh` (`:64-75`). Prod is not affected (Linux).
- **`src/lib/backup/restore-previews.ts`:** new fields optional, so stored reports still
  parse. An old-format report means "run a new preview".
- **Runbook:** the dropdown has one more choice (`pre-restore`, for an undo); update §6 in
  the same PR.
- **DB change:** none.
- **Local test:** the test harness (`scripts/ops/test/restore-harness.sh`); vitest fixtures
  for old and new report formats.
- **Depends on:** nothing.

### N68c — the write script

Detailed 2026-12-17 (Eddo), checked against the local database (Postgres 17.6):
every foreign key, column defaults and identity/generated columns, and the
`audit_events` CHECKs.

- **Files:**
  - `scripts/ops/restore-tenant.sh <backup-db> <target-db> <tenant> <preview.json> [--dry-run]`
  - `scripts/ops/tenant-orphans.sql`: finds rows whose parent is gone and applies each
    FK's `ON DELETE` action (step 7).
  - `scripts/ops/tenant-fk-check.sql`: the final integrity check (step 8).
  - `scripts/ops/test/restore-tenant.test.sh`: the tests, on the existing harness.

  The integrity check stays script-side: no RPC exposed through PostgREST, nothing for
  `database.ts`.

- **Decided 2026-12-17 (Eddo):**
  - **Another tenant's orphan → refuse.** A single-column FK (`assignments.official_id`,
    `participant_stages.stage_id`, `sms_queue.announcement_id`, ...) does not stop a row
    of tenant B from pointing at a row of tenant A. If the restore would leave such a row
    without its parent, it refuses and writes nothing. A cascade would change tenant B
    silently, against "the other tenants are untouched". **Educated guess:** never happens
    today (the app and `validate_tenant` prevent cross-tenant links); if it does, the data
    was already broken. Tenant A's own keep-live rows still cascade (decision 2).
  - **The integrity check covers whole child tables**, every tenant, not only the
    tenant's rows: a second safety net for the orphan step. About a second at today's
    size. It refuses on a broken link the restore did not cause; **educated guess:** prod
    has none, since FKs are enforced on every normal write.
  - **`--dry-run`:** the whole transaction runs, every check included, then `ROLLBACK`.
    Prints the same counts. Takes the same locks, so other tenants' writes wait seconds.

- **Guards, before anything runs:**
  - Target is an allowlist: host `localhost`/`127.0.0.1`, or the prod ref. Not a deny list
    of dev and perf refs, which would let any new environment through.
  - Backup DB must be localhost, and not the same database as the target.
  - Tenant id must be a lowercase uuid (same check as `diff-tenant.sh`).
  - `preview.json` must be for this tenant and carry `live_fingerprint` on every restore
    table. An old-format preview → "Run a new preview."
  - `blocking` must be empty, else refuse naming the table: the `COPY` would fail on a
    NOT NULL column.
  - Every restore table in live must have a fingerprint in the preview. A table without
    one was created after the preview → refuse.
  - **Added 2026-12-17 (Eddo, option B):** restore tables that are new in live (missing
    from the backup, emptied by decision 5) were not fingerprinted, so live changes
    there after the preview went unnoticed. `diff-tenant.sh` now also reports
    `new_in_live_fingerprints` (`{"table": "md5"}`, key and filter from live), and the
    write checks them like every other fingerprint. A preview without them → "Run a
    new preview."
  - **Also refused (added in the build):** the tenant not in live (the `tenants` row is
    never created, decision 10), and a tenant table in live that is not classified in
    `supabase/tenant-restore-tables.txt`.

- **Before the transaction (read-only):**
  - `tenant-scope.sql` against the backup → table + filter, as the preview does.
  - Columns common to backup and live. Primary key from the backup, as the preview, so
    the fingerprint is ordered the same way.
  - `\copy` each restore table's tenant rows out of the backup into private temp files
    (the same Windows path fix as `diff-tenant.sh`).

- **One `psql -1` run** (`ON_ERROR_STOP=1`, `\set VERBOSITY terse`):
  1. `SET LOCAL lock_timeout` (~10s), `statement_timeout`, `session_replication_role = replica`.
  2. `LOCK` every restore table in live `IN SHARE ROW EXCLUSIVE MODE` (other tenants'
     writes wait seconds, they do not fail).
  3. Recompute fingerprints with `tenant-fingerprint.sql`; any mismatch with the preview →
     error, rollback, "Live changed since the preview." Inside the transaction, under the
     locks, so nothing changes between check and write.
  4. `DELETE` the tenant's rows: one-hop tables first (their filter reads the parent),
     then `tenant_id` tables. Never `tenants` (decision 10), never keep-live tables.
  5. Restore tables missing from the backup: `DELETE` only (decision 5).
  6. `\copy` the backup's rows in, with the explicit common-column list.
  7. Orphans, in a loop until a pass changes nothing — see risk 1. Child rows whose parent
     is gone, keep-live children (`sms_queue`, ...) and FKs to `auth.users` included, for
     accounts deleted since the backup (decision 8).
     - Any orphan outside the tenant's scope → refuse (decided above).
     - `confdeltype` `c` → delete. `n` → set to null only the `confdelsetcols` columns,
       or every FK column when that list is empty. `event_distances_stage_tenant_fkey` is
       `SET NULL (stage_id)`: nulling all its columns would null `tenant_id`.
     - `a`, `r`, `d` → refuse as unsupported. None exist today (only `c` and `n`).
  8. Integrity check: every FK whose child or parent is a restore table, over the whole
     child table (decided above), `auth.users` included. Errors name the constraint and
     a count, never values.
  9. Insert the `audit_events` row: `action 'tenant_restored'`,
     `actor_role 'system_admin'`, `actor_user_id` null, `tenant_id` and `target_id` = the tenant,
     `target_type 'tenant'`, `detail` = source, preview time, run id (from env set by
     N68d).
  10. `COMMIT`, or `ROLLBACK` with `--dry-run`.

- **Exit codes:** 0 committed, or a dry run that passed every check; 1 refused, nothing
  written; 2 usage; 3 unexpected error, nothing written; 4 commit state unknown. psql exits 3 for every SQL error,
  so every refusal raised in SQL starts its message with `Refused:` and the script reads
  the error line to tell the two apart. If the connection drops or psql is killed (possibly
  at the `COMMIT`), the result is unknown: the script exits 4 and says to look for the
  `tenant_restored` audit row with the run id; N68d keeps `pre-restore-pending.tar.gz`
  on exit 4 until it has looked for that row. A dry run never gets 4. On prod without
  `--dry-run` the script refuses unless `RESTORE_RUN_ID` (digits) and `RESTORE_SOURCE`
  are set, and `RESTORE_SOURCE` must equal the preview's source: a guard against
  mistakes, not a lock. A rerun is safe: it refuses, because a committed restore
  changed live since the preview.

- **Output:** counts only. Per table: rows deleted / inserted. Per FK: rows cascaded /
  nulled. N68d can put it in the job summary.

- **Personal data in errors:** a failed `COPY` or constraint prints the failing row in
  its DETAIL and CONTEXT lines (names, phones). `VERBOSITY terse` drops those lines.
  N68d still sends stderr to the private `restore-errors` container, as the preview does.

- **Settled 2026-12-17 (local psql 17):** `\i` then `\gset` does NOT work: psql runs the
  query when the included file ends, so the `\gset` after it captures nothing. Instead
  `tenant-fingerprint.sql` ends its own query: with `\gset fingerprint_` when the caller
  set `fingerprint_gset`, else with `\g` (prints, as the preview needs). Tested: the
  captured md5 matches one computed independently and changes when a row changes; a
  mismatch raised inside the `psql -1` run rolls the whole transaction back (exit 3);
  the preview's `-f` call prints the same md5 as before. No `pg_temp` fallback needed.

- **Checked, no work needed:** no serial, identity or generated columns in `public`;
  every public table has a primary key; `audit_events` accepts `target_type 'tenant'`.
  The script still refuses if one of those appears later.

- **DB change:** none.
- **Local test** (`scripts/ops/test/restore-harness.sh setup` gives a restored "backup"
  database and a "live" one; mutate live, then assert):
  - tenant A equals the backup: fingerprint after = fingerprint of the backup;
  - tenant B unchanged (fingerprints before and after);
  - keep-live rows unchanged, except the cascades below;
  - an announcement created after the backup → its `sms_queue` rows are gone (decision 2);
  - a user deleted after the backup → `officials.user_id` null, `user_roles` row gone
    (decision 8);
  - a backup distance pointing at a stage that does not exist (inserted with triggers
    off) → `event_distances.stage_id` null, `tenant_id` kept. Corrected in the build: the
    first wording, "a stage deleted after the backup", cannot happen, since the stage is
    restored with its distances;
  - a restore table missing from the backup → the tenant's rows emptied (decision 5);
  - a live row changed after the preview → refused, nothing written;
  - an orphan injected in tenant B → refused, nothing written;
  - `--dry-run` → nothing written;
  - a target that is neither localhost nor the prod ref → refused.
  - Added in the build: a lock the restore cannot get → exit 3, nothing written; the
    connection dropped while the restore waits on a lock → exit 4 and the "connection
    lost" message (a drop exactly at the `COMMIT` cannot be timed in a test); a rerun
    with the same preview after a commit → refused; the audit row's fields; a prod
    target without `RESTORE_RUN_ID`, with a non-digit one, or without `RESTORE_SOURCE` →
    refused before connecting; a `RESTORE_SOURCE` that is not the preview's source →
    refused, nothing written; a target that cannot be reached → exit 3.
  - In `scripts/ops/test/restore-tenant.test.sh`, run with `npm run test:restore-tenant`.
- **Depends on:** N68b. Branch `feat/N68c-write-script` from N68b's branch until N68b
  merges, then rebase on main.

### N68d — the restore workflow

- **File:** `.github/workflows/restore-tenant.yml`, environment `tenant-restore`, same
  `concurrency` group as the preview (a preview and a restore never run together).
- **Inputs:** `source` (the same dropdown as the preview: `0`-`3`, `pre-restore`),
  `tenant_id`, `tenant_name`, `dry_run`. Read from the event file and masked, as the
  preview does.
- **Steps:**
  1. Read the stored preview: source and tenant match the inputs (no age limit, decision 15).
     Refuse when the source blob's current ETag differs from the preview's `source_etag`:
     "The backup changed since the preview. Run a new preview." This also covers
     `weekly-slot-<n>`, which is overwritten every 4 weeks.
  2. Check the typed name against prod (read-only).
  3. Download the source, only if its ETag is unchanged (an `if-match` on the download;
     **whether `az storage blob download` supports this is not checked yet**), and restore it
     into the local stack (`restore-prod-db.sh`). From
     here on the run uses its own copy, so step 6 may overwrite `pre-restore.tar.gz` even
     when it is the source (an undo).
  4. Pre-restore snapshot, **skipped with `dry_run`**: dump prod (roles/schema/data, same
     three files as a weekly slot), upload as `pre-restore-pending.tar.gz` with
     tenant/source/run metadata, check its size. `snapshot-prod-db.sh` cannot run in
     Actions (risk 3): either extract the three `supabase db dump` calls into a shared
     `scripts/ops/dump-prod-db.sh` or repeat them.
  5. `restore-tenant.sh`. With `dry_run`, the transaction ends in `ROLLBACK`.
  6. Only if step 5 committed: copy `pre-restore-pending.tar.gz` over `pre-restore.tar.gz`
     (metadata included), then delete the pending file (decision 13). This runs before
     step 7 on purpose: once the write has committed, the undo point must be saved even if
     the check after it fails.
  7. Re-run the diff; fail if any restore table still differs (the card's DONE WHEN).
  8. Replace `preview-<tenant>.json` with that post-restore diff.
  9. On failure, stderr to the private `restore-errors` container (B54 pattern). If the
     write did not commit, delete `pre-restore-pending.tar.gz`; `pre-restore.tar.gz` stays
     as it was.
- **Also:** rewrite `docs/ops/backup-and-restore.md` §6; drop the "not built" text in the
  preview workflow header.
- **DB change:** none.
- **Local test:** actionlint plus the test harness (`scripts/ops/test/restore-harness.sh`). The workflow itself cannot be tested
  locally.
- **Depends on:** N68c; N68a in prod.

### N68e — files

- **File:** `scripts/ops/restore-tenant-files.sh` with a hand-kept column → bucket map:
  `events.logo_url`, `officials.avatar_url`, `participants.avatar_url`,
  `event_info_sections.image_path`.
- Only paths under `<tenantId>/`. Upload without upsert. Never delete.
- Skip avatar files for rows that `list_gdpr_avatar_cleanup()` lists after the DB commit
  (decision 9): the nightly cleanup would delete them again. Read-only RPC, already exists.
  Reported as "skipped: due for GDPR removal".
- Runs after the DB commit (storage is not transactional); a partial upload is reported,
  not rolled back. Skipped for a pre-restore snapshot (no `storage/` folder).
- **Built (2026-12-21):** the workflow step runs after the undo point is saved and before
  the re-diff and the delete of the local storage folder, only after a committed real run
  (decision 1). The log holds counts only; the path list goes to the private blob
  `restore-errors/files-<tenant-id>.txt`; the counts are merged into the stored report as
  `files_restore` (`files` was already taken by the preview's per-bucket check), read
  optionally by `restore-previews.ts`, null when absent (decision 2). A partial upload
  fails the job without retrying (decision 3).
- **DB change:** none.
- **Local test:** upload to the local stack's storage, delete, run the script.
- **Depends on:** N68d.

### N68f — UI

- **`src/app/(system)/admin/backups/preview/[tenantId]/page.tsx`:** new "Restore this
  tenant" section: the slot to pick and the tenant id to copy; the slot it is for, stated plainly: "This
  preview is for slot 1 (week X). To restore another slot, run a new preview." (old format →
  only "Run a new preview"); "Restore this tenant" is a link to the workflow in GitHub,
  not a button that starts it (decision 1); who regains / loses access with names from live (fallback "deleted
  user"); claim conflicts that come back; blocking columns; warnings (deleted users, column
  drift, tables that **will be emptied**).
- **`src/app/(system)/admin/backups/(list)/page.tsx:127-140`:** the "Restoring a tenant"
  box becomes a one-line pointer to the previews.
- **Sources:** list the restore slot next to the weekly slots ("Before the restore of
  &lt;tenant&gt;, &lt;time&gt;", from its metadata; "Empty: no restore yet" when missing);
  `src/lib/backup/weekly-slots.ts` lists only `weekly-slot-*` today.
- **Translations:** en and sv.
- **Tests:** existing `page.test.tsx`, restore-previews tests.
- **Depends on:** N68b, N68d.

## 3. Manual steps outside the repo

- [ ] GitHub environment `tenant-restore`, deployments from `main` only.
- [ ] Required reviewers as on `production`: `fridisbredis` and `eduardoOlguin`, one
      approval, "Prevent self-review" off (decision 11).
- [ ] Environment secret: only `RESTORE_DB_URL`, the write DB URL (direct connection or
      session-mode pooler, not transaction mode). The other prod secrets are repository
      secrets the job already gets: see the runbook, docs/ops/backup-and-restore.md §6.2,
      "Not needed in the environment". The runbook's Setup list is the current state.
- [ ] Azure lifecycle rule on the prefixes `pre-restore.` and `pre-restore-pending.` (not the
      bare `pre-restore`, which also matches manual dumps): delete after 28 days (decision 13).
- [ ] Check that the app's `db-snapshots` SAS can read `pre-restore.tar.gz`'s metadata.
- [ ] N68a pushed to prod before the first restore.
- [ ] A new-format preview on Viadal, then the first restore as `dry_run`.

## 4. Risks and contradictions found in the code

1. **Under `replica`, ON DELETE cascades do not fire** (they are triggers). Decision 2's
   "sms_queue rows of newer announcements cascade away" will not happen by itself:
   `sms_queue.announcement_id` is `on delete cascade` (`0030_sms_queue.sql:24`); likewise
   `checklist_item_events.todo_id` and `feedback.event_id` (`on delete set null`). The
   script must apply each FK's action itself (N68c step 7). Upside: delete-and-reinsert of
   a surviving row keeps the keep-live rows that point at it; without `replica` the write
   would delete `sms_queue` rows for every announcement.
2. **"Re-diff first" outside the transaction is a race**, and the report has no live
   fingerprint today (equal counts ≠ equal data). Fixed by N68b + N68c step 3.
3. **`snapshot-prod-db.sh` cannot run in Actions:** needs `op`/1Password (`:84`), takes a
   migration number, names files `<n>_pre-migration_`.
4. **The preview assumes weekly slots:** `slot` choice 0-3 (`restore-tenant-diff.yml:37`),
   metadata lookup builds `weekly-slot-${SLOT}`, `restore-previews.ts` and the page use
   `slot`/`isoWeek`.
5. **The environment-only credential may add nothing.** **Educated guess:** `PROD_DB_URL`
   is already the `postgres` role at repo level ("a full prod DB URL",
   `docs/handover/answers/sem-prod.md:134`). If the write credential is also `postgres`,
   isolating it changes nothing until `PROD_DB_URL` moves to a read-only role.
   **Resolved:** decision 12 (§1), accepted.
6. **Required reviewer "Frida" vs the handover.** If Frida has left and is the only
   reviewer, nobody can approve. Proposal: Frida and Eddo, with "Prevent self-review" on.
   **Resolved:** decision 11 (§1), as on `production`: Frida or Eddo, self-review allowed.
7. **Deleted users.** With the integrity check, any restore whose rows point at a user
   deleted since the backup refuses — no tenant with a GDPR deletion since that week can be
   restored. Alternative: apply `auth.users`' ON DELETE actions to those rows.
   **Resolved:** decision 8 (§1), the alternative.
8. **GDPR revival.** Restoring a week brings back names, phones and avatar files the
   anonymisation job erased since (SEC-09, `list_gdpr_avatar_cleanup`). The preview only
   flags deleted auth users. **Resolved:** decision 9 (§1), accepted: the nightly jobs
   erase revived rows again within about a day; N68e skips their avatar files.
9. **The `tenants` row restores system-admin columns** (tier, `sms_period_start`, sender
   name): a billing rollback. The preview shows it only as changed columns.
   **Resolved:** decision 10 (§1), the row is never touched.
10. Minor: `restore-previews-card.tsx` is in `backups/_components/`, not
    `(list)/_components/`.

## 5. Open decisions

**Before N68c:**

1. ~~Deleted users (risk 7): refuse, or apply `auth.users`' ON DELETE actions?~~
   Decided 2026-12-15: apply them (decision 8, §1).
2. ~~GDPR revival (risk 8): accept, re-apply anonymisation, or refuse?~~ Decided
   2026-12-15: accept, with the avatar skip in N68e (decision 9, §1).
3. ~~`tenants` system-admin columns (risk 9): restore with the rest, or keep live?~~
   Decided 2026-12-15: keep the whole row live, `color_palette` included (decision 10,
   §1).
4. ~~Reviewers (risk 6): Frida only, or Frida and Eddo with "Prevent self-review"?~~
   Decided 2026-12-15: as on `production`, Frida or Eddo, "Prevent self-review" off
   (decision 11, §1).
5. ~~Write credential: `postgres`, or a new role?~~ Decided 2026-12-15: `postgres` as a
   `tenant-restore` environment secret (decision 12, §1).

**Before N68d:**

6. ~~Pre-restore snapshot retention.~~ Decided 2026-12-16: 28 days via an Azure lifecycle
   rule (decision 13, §1). 2026-12-17: one fixed restore slot instead of timestamped
   files, overwritten only by a successful restore (decision 13).

7. ~~What the restore removes from people (§6)?~~ Decided 2026-12-16: (b) only, a private
   file deleted after 28 days, as a separate card outside N68 (decision 14, §1).

**Technical unknown (resolved):** a second migrated local database for the harness. Two
databases inside the one local stack, made with `pg_dump` / `pg_restore` from `postgres`.
Not `CREATE DATABASE ... TEMPLATE`: the stack's own services hold connections to
`postgres`, and Postgres refuses a template that is in use. The backup database is then
restored over itself through `restore-prod-db.sh` (new `LOCAL_ARCHIVE_PATH` input).

## 6. Suggestion: show and save what the restore removes from people

Found 2026-12-15 while walking through decision 5. Decision 5 (Frida, 2026-11-25) stays as
made: people added after the backup lose access. This section is about what follows from
it, which the decision does not cover.

### The problem

Restoring week 3 when people were added in week 4:

- Their accounts stay (`auth.users` is never restored), but their rows in the tenant are
  deleted: role, `officials` row, event membership, shifts.
- Getting them back is the normal admin flow, one person at a time: invite again with name
  and phone (the invite finds the existing account by phone,
  `src/app/api/officials/route.ts:152`), make them admin again if they were, add them to
  their events, schedule their shifts again.
- The shifts do not come back with the person. `assignments.official_id` points at the
  `officials` row, and the re-invite creates a new row with a new id.
- People who were already there in week 3 lose every shift created for them after the
  backup too, while keeping their access.

In a real incident this can be many people (a bulk invite in the week after the backup).
Today the preview gives only counts per table, and after the restore the names, phones and
schedules of what was removed are no longer in the app: the only copy is the pre-restore
snapshot, which the app cannot read. Nobody can rebuild what they cannot see.

### Suggestion

Two lists, captured **before** the write:

1. **People to re-invite:** name, phone, role, their events and their shifts.
2. **Shifts lost for people who stay:** person, event, work area, time.

Both:

- **(a) on the preview page, before the restore**, at the top of the "Restore this tenant"
  section, with copy/print. Frida sees exactly what she approves. Example:
  "10 people lose access and must be invited again", then the list.
- **(b) saved privately by the workflow just before the write**, and shown on the Backups
  page afterwards as "What the restore removed", so the list survives the restore and
  cannot be forgotten.

### What it costs

- **N68b:** the report needs per-person detail, not only counts. That is personal data
  (names, phones) in the preview, where today it holds ids and counts only. Either the
  report keeps ids and the page resolves names from live before the restore (enough for
  (a)), or the per-person detail lives only in (b)'s private file.
- **N68d:** a step that writes the list to private storage before the write.
- **N68f:** the list at the top of the restore section, and a "What the restore removed"
  view on the Backups page.
- **Retention:** (b) is names, phones and schedules in a private Blob file. Proposal: the
  same retention as the pre-restore snapshot (§5, 6), since it serves the same undo window.

### Decided

Decision 14 (§1): (b) only, as a separate card outside N68. Not (a).

## 7. Board and deploy

Decided 2026-12-16 (Eddo): each PR above merges to main and so reaches dev. Prod gets N68
in **one deploy at the end**, once N68a-f are all on dev. Only Eddo deploys to prod, so no
other deploy carries the parts early; if an unrelated fix is deployed first, the merged
parts go along, which is safe (every PR is safe in prod without the later ones).

Before that deploy: take a fresh prod snapshot and put its filename on N68a's `Data:` line.
The one taken on 2026-12-16 will be stale by then.

No sub-cards: progress is a dated note per part on N68 ("N68x on dev"). N68 is Done when the
final deploy is in prod and its DONE WHEN holds. The open decisions in §5 are not PRs; they
belong on N68 itself.

Follow-up card, outside N68:

- N95: save what the restore removes from people as a private file (decision 14, §6 (b)).
