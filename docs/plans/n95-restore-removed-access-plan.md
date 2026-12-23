# N95: save what a tenant restore removes

Board card N95. Follow-up to N68 (decision 14, section 6 (b) of
`n68-tenant-restore-write-plan.md`). The file this card saves is read by N99,
which shows it on the Backups page and lets the admin choose who gets put back.

Revised 2026-12-23 after three evaluations, a path sweep (see "Path sweep") and
a recheck of step 1 ("Where the rows are read from"). Any
change to the flow must be checked against that table again.

## The flow

1. I'm a system admin. I run a preview (`restore-tenant-diff.yml`).
2. The preview stores the full list first, as
   `pending/<tenant-id>-<preview-run-id>-<attempt>.json` in the new private
   container `restore-removed-access`. Only then does it store
   `preview-<tenant-id>.json` (ids only, as today) in `restore-previews`, now
   carrying `preview_run_id` and `preview_run_attempt`. If the list upload fails,
   the preview fails and stores nothing.
3. I run the restore (`restore-tenant.yml`). It refuses a preview without
   `preview_run_id`. It only writes if live is unchanged since the preview, so the
   list matches exactly what the restore removes.
4. After the write commits, the restore copies the pending list to
   `restored/<tenant-id>-<restore-run-id>.json`. That is a new blob, so its 28
   days start at the restore.
5. N99 (later card) reads the `restored/` file and lets me choose who gets put
   back.

## Why the preview is the right place

- Every restore needs a preview (`restore-tenant.yml:163-167`). The restore
  refuses if any restore table changed since it: the preview stores a whole-row
  fingerprint per restore table, and the write recomputes them under a lock inside
  its transaction (`scripts/ops/restore-tenant.sh:255-261`, `:274-284`,
  `:403-420`, `scripts/ops/tenant-fingerprint.sql`).
- All seven tables the lists use are `restore` class with `tenant_id`, so all are
  fingerprinted (`supabase/tenant-restore-tables.txt`).
- The fingerprint is taken before the list is read. If live changes in between,
  the fingerprint no longer matches live and the restore refuses. So: the list is
  exactly what the restore removes, or the restore does not run.
- At preview time nobody has been removed yet, so names and phones can be read
  from live.

## Decisions (Eddo, 2026-12-23)

1. **A separate file, not more fields in the preview report.** The restore
   overwrites `preview-<tenant-id>.json` after the write
   (`restore-tenant.yml:540-550`), and the preview report stays ids-only (N68
   decision 14).
2. **A new private container, `restore-removed-access`.** `restore-previews` was
   kept free of personal data on purpose: the app's read SAS lists and reads that
   whole container (`restore-tenant-diff.yml:241-244`,
   `docs/ops/backup-and-restore.md:464-476`). The new container gets no SAS in
   N95. N99 adds its own key, used only by its server code.
3. **The 28 days count from the restore**, through the copy to `restored/` (step 4
   of the flow). A pending list from a preview that was never restored expires 28
   days after the preview.
4. **Whole rows, not picked fields.** N99 must be able to re-create each row with
   its original ids and every column (`sms_opt_out`, `invite_status`, `seen_at`,
   `status`, …). Example: dropping `sms_opt_out` would bring back an opted-out
   person as opted in.
5. **Absences are in the lists** (`official_unavailability`).
6. **Task assignees are out of scope.** `task_assignees` rows are also lost, but
   are not saved. N99 cannot put them back. Carried as a known gap into N99.
   `participant_claim_conflicts` is not saved either (temporary claim state).

## What goes in the list

One rule for every table: **every live row the restore deletes or overwrites.**
That is, a live row whose key is not in the backup, or whose row differs from the
backup's.

| Table                     | Key compared             | Why                                     |
| ------------------------- | ------------------------ | --------------------------------------- |
| `user_roles`              | `(user_id, tenant_id)`   | Unique per user and tenant. Ids differ. |
| `officials`               | `id`                     | Covers a changed `user_id` or invite.   |
| `official_events`         | primary key              | Events lost, also for people who stay.  |
| `official_unavailability` | primary key              | Absences (decision 5).                  |
| `participants`            | `id`                     | Covers a lost card or a broken link.    |
| `participant_stages`      | primary key              | Stages lost, also for people who stay.  |
| `assignments`             | `id`, then the whole row | Shifts lost or moved to someone else.   |

- Each entry is `{ "kind": "missing_in_backup" | "changed", "live": <whole live row> }`.
  For `changed`, also the backup's row, so N99 can see what changes.
- `user_roles`: one row per user and tenant (`0001_initial_schema.sql:35`). A
  role change on restore (admin in live, official in the backup) is `changed`.
  The same user with the same role but another `id` or `created_at` is in
  `tables` (the row is overwritten), but is not a loss for `access_lost`.
- Participant link-only loss is `changed` with live `user_id` not null and
  backup `user_id` null or another user. Live `user_id` null against a backup user
  is a gain, not a loss: leave it out.
- Officials with `invite_status` `pending` or `removed` are included too. The list
  is about rows, and N99 decides what to offer.
- On top, an `access_lost` summary keyed by `user_id` (name, phone, which tables).
  It holds exactly the users who lose something: the preview's `access.lose`,
  `event_lose` and `participant_event_lose`, plus `access.role_changes`. Not
  every user with an entry in `tables`: a row that differs only in a timestamp
  or `seen_at` is overwritten, but its person loses nothing. `tables` stays
  complete, for re-creating rows.
- Where `access_lost` gets name and phone: from the person's `officials` or
  `participants` row. A user with only a `user_roles` row (for example a tenant
  admin with no roster row) has neither: take the phone from `auth.users`, and
  leave the name empty. `user_roles` holds no name or phone
  (`0001_initial_schema.sql:30-36`).

## Where the rows are read from

- `diff-tenant.sh` already copies live into the scratch schema `n25_live` next to
  the backup (`public.*`) in the local stack DB, in the "Diff the tenant against
  live prod" step (`diff-tenant.sh:164-231`, `restore-tenant-diff.yml:165-188`).
- But `n25_live` only holds the columns both sides share (`diff-tenant.sh:190`),
  and only tables the backup has (`:173`). A table or column that exists only in
  live would be missing, yet the restore empties or overwrites it
  (`restore-tenant.sh:337-342`).
- So: in the same loop, right after a table's `n25_live` copy
  (`diff-tenant.sh:228`), copy the **full** live rows of the 7 tables into a
  second local scratch schema, `n95_live`. Then do the work locally. No lost
  keys are sent back into a live query (the one exception is the phone lookup
  below).
  - **Not into `n25_live`.** Its compare takes `SELECT *` from `n25_live` against
    the backup's shared columns (`:247-251`). Extra columns there would make
    every row look changed, in the preview and in the re-diff after a restore.
    `n25_live` stays exactly as today.
  - **One `jsonb` per row:** `\copy (SELECT to_jsonb(t) FROM public."<table>" t
WHERE <filter>) TO … WITH CSV`, into a local table `(row jsonb)`. A typed
    copy cannot hold columns the local stack lacks.
  - **"Lost" is decided from the typed copy, not from the JSON.** Keys and
    `changed` come from the existing typed compare (`n25_live` against
    `public.*`), plus the live-only rule below. JSON from two databases is not
    reliably equal: a timestamp is written in the session's time zone, so the
    same moment can be two strings. The `jsonb` row is only the `live` payload
    that gets saved.
  - **Timing:** the extra read runs after that table's fingerprint, so a change
    in between makes the restore refuse, as for the existing copy.
- **Live-only columns count as a change.** `changed` today compares only the
  shared columns (`diff-tenant.sh:244-249`). If a migration after the backup added
  a column, the restore resets it on every row, but no row would show as changed.
  So a row also counts as `changed` when any live-only column (the script's own
  `ONLY_LIVE` list, `:192`) is not null in its `jsonb` row.
- Tables new in live (the loop at `:148`, fingerprints only): copy the full rows
  there too, for any of the 7 tables. All their rows are `missing_in_backup`.
  Tables dropped from live are skipped (`:195`): nothing is lost there.
- Phone for `access_lost` when the person has no roster row: from **live**
  `auth.users`. The local stack has the backup's users, so a new admin is not
  there. The user ids go into that query as text, the same pattern as the
  missing-users check (`:300-306`), already accepted.
- Write the list to a path the workflow passes in (`DIFF_LIST_FILE`, under
  `$RUNNER_TEMP`), not into `$WORK`: `$WORK` is deleted when the script exits
  (`:82`). `set -euo pipefail` (`:52`) already fails the preview when the list
  build fails.
- The new SQL must run before the scratch schemas are dropped
  (`diff-tenant.sh:406`), and must drop `n95_live` the same way.
- The restore re-runs `diff-tenant.sh` after the write (`restore-tenant.yml:502`).
  Gate the new list on an explicit `DIFF_RUN_ID`, set only in
  `restore-tenant-diff.yml`. The re-diff then builds no list and stores a preview
  with no `preview_run_id`, so a second restore needs a new preview.

## File shape

```json
{
  "tenant_id": "…",
  "source": "<backup slot blob>",
  "preview_run_id": "…",
  "preview_run_attempt": "…",
  "restore_run_id": null,
  "created_at": "…",
  "tables": {
    "user_roles": [{ "kind": "changed", "live": {}, "backup": {} }],
    "officials": [{ "kind": "missing_in_backup", "live": {} }],
    "official_events": [],
    "official_unavailability": [],
    "participants": [],
    "participant_stages": [],
    "assignments": []
  },
  "access_lost": [{ "user_id": "…", "name": "…", "phone": "…", "tables": ["officials"] }]
}
```

The restore's copy may leave `restore_run_id` null. The `restored/` blob name
carries it.

## Linking the restore to its list

- Preview report: add `preview_run_id` and `preview_run_attempt` (a "Re-run" keeps
  the same `run_id`, so the attempt keeps names unique). Adding fields is safe for
  every reader: the zod schema strips unknown keys (`restore-previews.ts:100-136`),
  `preview_sql` reads named keys (`restore-tenant.sh:215-251`), and the jq gate
  uses `has(...)`.
- Require it: add `has("preview_run_id")` to the jq gate
  (`restore-tenant.yml:196-206`) and to `needsNewPreview`
  (`src/lib/backup/restore-previews.ts:149`). Old previews then ask for a new
  preview, the same way the other `has(...)` checks do.
- **The after-restore preview needs its own message.** The restore's re-diff
  stores a preview with no `preview_run_id`, on purpose. Without a fix, the
  Backups page would show "This preview is from an older version…"
  (`restore-section.ts:60`, `admin.json:1120`) after **every** restore, about a
  preview that is brand new. So: mark the re-diff's report (for example
  `"made_by_restore": true`), and add a blocker `after-restore` to
  `restoreBlockers`, checked before `old-format`, with its own text: "A restore
  was made from this preview. Run a new preview to restore again." In both
  locales.
- **Where the copy step gets the ids:** the "Check the stored preview" step reads
  `preview_run_id` and `preview_run_attempt` from `preview.json` and outputs
  them, next to its existing outputs. The copy step builds the blob name from
  those outputs, never from the preview file again.
- `restore-tenant.sh`/the workflow refuses a `preview_run_id` or
  `preview_run_attempt` that is not digits. Both go into the blob name.
- **The pending list must still exist before the write.** A preview has no age
  limit: the "Check the stored preview" step (`restore-tenant.yml:113-215`)
  checks the slot, the version tag and the old-preview gate, not age. A preview on
  day 1 and a restore on day 30 would commit after the 28-day rule deleted the
  pending list, and the list would be gone for good. So that step refuses unless
  `restore-removed-access/pending/<tenant>-<preview_run_id>-<attempt>.json`
  exists ("Run a new preview"). It runs before the pre-restore snapshot (`:298`).
- **It must also be younger than 27 days.** A pending list 27.9 days old passes an
  "exists" check, and the 28-day rule can delete it during the restore run (which
  includes a dump of all of prod). The write would commit and the copy fail. So
  the same step refuses a pending list whose last-modified time is more than 27
  days ago ("Run a new preview"), read with the same `az storage blob show` call.
- After a real write commits, copy
  `pending/<tenant>-<preview_run_id>-<attempt>.json` to
  `restored/<tenant>-<restore-run-id>.json`. Record `preview_run_id` in the
  `tenant_restored` audit row's `detail`. If the copy fails, the step fails red
  and the run says so. The pending file still exists until its own 28 days run
  out.
- **The copy step's place and condition:** right after "Save the undo point"
  (`restore-tenant.yml:390`), with
  `if: ${{ !inputs.dry_run && steps.write.outputs.code == '0' && !cancelled() }}`,
  the same condition as the re-diff (`:492`).
  - `!inputs.dry_run`: a dry run is the default (`:61`), and its write step also
    outputs `code=0` (`:374`). Without this, a dry run would put a list in
    `restored/` for a restore that never happened.
  - `!cancelled()`: without a status function, GitHub adds `success()`, so a
    failed "Save the undo point" would skip the copy after a committed restore.
  - Not the files step's condition (`:440`): it skips undos, and undos must make
    a list.
- **How to copy:** `az storage blob copy start` returns before the copy is done.
  Reuse the start → wait-for-status loop of "Save the undo point"
  (`restore-tenant.yml:398-422`), with `--source-if-match` on the pending blob's
  ETag.
- **Exit 4 (commit state unknown), or a run cancelled after the commit,** skips
  the copy: it only runs on exit 0 (`:385`) and not when cancelled. If the write
  did commit, copy the pending list by hand. Add that to the exit-4 and
  "cancelled during the write" row of the runbook
  (`docs/ops/backup-and-restore.md:725`), next to "save the undo point by hand".
- **An undo makes a list too.** An undo is a preview and a restore with slot
  `pre-restore` (`docs/ops/backup-and-restore.md:707`), so it also writes a
  `restored/` list. That is intended: if N99 has put people back and the restore
  is then undone, the list catches them again.

## Log safety (the repo is public)

`restore-tenant-diff.yml` already keeps results out of GitHub: no artifact, no
summary beyond "done", the tenant id masked, `diff-tenant.sh` stdout to
`/dev/null` (`:185`). On top:

- Write the list with `psql -At -c "SELECT …" -o <file>` (or `\o`). **Not**
  `\copy … TO`: it escapes backslashes, so any `\n` or `\"` in the JSON comes out
  doubled and the file is no longer valid JSON. (Reading the live rows in with
  `\copy … WITH CSV` is fine: CSV does not escape backslashes.) **Never** pass the list
  or report into a query as a variable (`-v x="$(cat file)"`, the `report.md`
  pattern at `diff-tenant.sh:487`): if that query fails, psql's error quotes the
  whole value, names and phones included, into stderr and from there into
  `restore-errors`.
- Even without `-v`, a psql error can quote a row value (for example a failed
  uuid or date conversion prints the bad value). That text goes to
  `restore-errors`, which is private with no SAS: accepted.
- No `set -x`, no bash variable holding rows.
- Uploads and the copy use `--only-show-errors`.
- The failure step never cats or uploads the list itself.

## Steps

- [x] 1. `scripts/ops/diff-tenant.sh` (or a new helper SQL it runs, style of
     `tenant-orphans.sql`): when `DIFF_RUN_ID` is set, copy the full live rows of
     the 7 tables into `n95_live` as `jsonb` (not into `n25_live`), find the lost
     rows per table from the typed compare (see "Where the rows are read from",
     live-only columns included), build `access_lost`, and write the JSON with
     `psql -o` (not `\copy`) to `DIFF_LIST_FILE` under `$RUNNER_TEMP`, not
     `report/` or `$WORK`. Before the
     scratch schemas are dropped. Without `DIFF_RUN_ID` (the re-diff), mark the
     report `made_by_restore`.
- [x] 2. `.github/workflows/restore-tenant-diff.yml`: set `DIFF_RUN_ID` and the
     attempt. Create the container `restore-removed-access` if missing, like
     `restore-previews` (`restore-tenant-diff.yml:207-210`). Upload the list to
     `pending/…` **before** the preview upload, fail the step if it fails, and
     delete the local file after the upload. Pass `DIFF_RUN_ATTEMPT` and
     `DIFF_LIST_FILE` too: `diff-tenant.sh` itself writes `preview_run_id` and
     `preview_run_attempt` into the report (done in step 1).
- [x] 3. `.github/workflows/restore-tenant.yml` and `scripts/ops/restore-tenant.sh`:
     jq gate requires `preview_run_id` and `preview_run_attempt` (digits only).
     "Check the stored preview" refuses when the pending list is missing or more
     than 27 days old, and outputs `preview_run_id` and the attempt. New copy step right after "Save the undo point", with
     `!inputs.dry_run && steps.write.outputs.code == '0' && !cancelled()`: copy the
     pending list to `restored/…` with the wait loop. Record `preview_run_id` in
     the audit `detail`.
- [x] 4. App: `src/lib/backup/restore-previews.ts` — `needsNewPreview` requires
     `preview_run_id`, and the schema reads `made_by_restore`.
     `src/lib/backup/restore-section.ts` — new blocker `after-restore`, checked
     before `old-format`. Its text in `public/locales/en/admin.json` and
     `public/locales/sv/admin.json`. Update the tests of both files.
- [x] 5. `docs/ops/backup-and-restore.md`: the new container, the file (names,
     shape, retention), the privacy rule (personal data, no SAS until N99), and
     the 4th lifecycle rule in the checklist. In the §6 runbook's exit-4 /
     cancelled-during-the-write row: "if committed, also copy the pending list to
     `restored/` by hand". A new row "Copying the removed-access list, after a
     commit": copy `pending/` to `restored/` by hand, before the pending list's 28
     days run out.
- [ ] 6. Harness tests (`scripts/ops/test/`). Insert the live-only rows in the
     test scripts, not the fixture (the fixture is applied to both DBs). Rows with
     a `user_id` need `auth.users` in both DBs. Cases:
  - a tenant admin who only has a `user_roles` row in live
  - a role change (admin in live, official in the backup) → `changed`
  - a new official with `official_events` and `official_unavailability`
  - an official in both whose `user_id` or `invite_status` differs → `changed`
  - a new participant with `participant_stages` → `missing_in_backup`
  - a participant linked in live, unlinked in the backup → `changed`
  - a participant unlinked in live, linked in the backup → **not** in the list
  - a new shift and a shift moved to another official, for an official who stays
  - every user in `access.lose`, `event_lose` and `participant_event_lose` is in
    `access_lost`
  - the restore's re-diff (no `DIFF_RUN_ID`) builds no list and marks the report
    `made_by_restore`
  - a column added to live after the backup, not null on a row that is otherwise
    the same → `changed`, and the saved `live` row includes that column
  - the same user, same role, another `user_roles.id` → in `tables`, not in
    `access_lost`
  - an official row that differs only in `seen_at` → in `tables`, not in
    `access_lost`
  - a name with a backslash and a quote in it → the list file parses as JSON
    (`jq -e .`) and the value comes back unchanged
  - the preview and the re-diff still give the same report as before N95 for
    every table (`n25_live` unchanged)
  - the `tenant_restored` audit assertion in `restore-tenant.test.sh` case 7
    includes `preview_run_id`
  - one of the 7 list tables missing from the backup (exists in live only) →
    its live rows are in the list as `missing_in_backup` (review finding 3 on
    steps 1-3, 2026-12-23: moved here, skip it in `/fix`)

  The pending-list checks (missing, older than 27 days) and the copy are
  workflow steps against Azure. The harness cannot run them: see step 8.

- [ ] 7. Run `npm run test:restore-harness`, then `npm run test:restore-tenant`,
     one after the other: both use fixed DB names. Run the app tests for
     `restore-previews.ts`.
- [ ] 8. After merge, test the Azure steps on the "Eddo testar" tenant in prod
     (free for live tests). Eddo runs the workflows:
  - a preview → a `pending/` list exists
  - a restore as a dry run → passes the checks, and **no** `restored/` list
  - a real restore → a `restored/` list, a copy of the pending one
  - the Backups page (after the next prod deploy) → "A restore was made from this
    preview…", not "older version"

## Path sweep

Every new step against every path. "ok" means no effect or already handled; the
fix for each ✗ is in "Linking the restore to its list". If the flow changes,
fill this table in again before building.

| Step             | Fails | Exit 4 | Dry run | Undo | Late | Re-run | Parallel |
| ---------------- | ----- | ------ | ------- | ---- | ---- | ------ | -------- |
| Build list       | ok¹   | n/a    | n/a     | ok   | n/a  | ok     | ok⁴      |
| Upload pending   | ok¹   | n/a    | n/a     | ok   | n/a  | ok²    | ok⁴      |
| Upload preview   | ok⁷   | n/a    | n/a     | ok   | n/a  | ok     | ok⁴      |
| Gate             | ok    | n/a    | ok      | ok   | ✗ c  | ok     | ok⁴      |
| Write            | ok    | ✗ d    | ok      | ok   | n/a  | ok³    | ok⁴      |
| Copy             | ok⁵   | ✗ d    | ✗ a     | ✗ b  | ✗ c  | ok³    | ok⁴      |
| Re-diff / report | ok⁶   | n/a    | n/a     | ok   | n/a  | ok     | ok⁴      |

- ✗ a: a dry run would copy → `!inputs.dry_run` on the copy step.
- ✗ b: the files step's condition skips undos → do not reuse it for the copy.
- ✗ c: a list near 28 days old can expire mid-run → refuse older than 27 days.
- ✗ d: exit 4, or cancelled after the commit → copy by hand (runbook).

1. The preview fails and stores nothing. Its error output goes to the private
   `restore-errors` container.
2. A re-run keeps the run id. The attempt number in the blob name keeps it
   unique.
3. A re-run of a committed restore is refused: the preview was replaced without
   `preview_run_id`, the fingerprints no longer match, or `pre-restore-pending`
   exists. Nothing is copied twice.
4. Both workflows share the concurrency group `restore-tenant-diff`
   (`restore-tenant.yml:68-70`, `restore-tenant-diff.yml:51-53`), so they never
   overlap.
5. The copy step fails red. The re-diff still runs, because it uses
   `!cancelled()`.
6. If the re-diff fails, the old preview stays. A second restore is then refused
   by the fingerprint check.
7. A leftover pending list, harmless. It expires after 28 days.

Two more checks, not workflow paths (added after the third evaluation):

- **Readers of changed data.** The preview report gains `preview_run_id`,
  `preview_run_attempt` and `made_by_restore`. Its readers: the restore's jq
  gate, `restore-tenant.sh`'s `preview_sql`, and the app (`restore-previews.ts`,
  `restore-section.ts`, the Backups page). Without a fix, the after-restore
  preview would show "older version" → the `after-restore` blocker.
- **Merge-day order.** The workflows run from main as soon as the PR merges, and
  the app only changes at the next prod deploy.
  - The preview creates the container itself, so nothing fails on merge day.
  - The lifecycle rule must exist **before merge**. Otherwise the first lists
    have no expiry.
  - Between merge and the next prod deploy, the old app shows old previews as
    "Ready to restore", but the workflow refuses them ("Run a new preview").
    Harmless: say so in the PR.

The sweep covers when and how each step runs. It does not re-check what gets
saved ("What goes in the list"). That is covered by the harness cases in step 6.

## Manual steps (Eddo)

- **Before merge:** Azure lifecycle rule `expire-removed-access-28-days`: the
  whole `restore-removed-access` container (`pending/` and `restored/`), delete 28
  days after last modification. `az storage account management-policy create`
  replaces the whole policy, so send it together with the existing three rules.
  **Educated guess:** the rule can be created before the container exists (it is
  a name-prefix filter). Check with `az storage account management-policy show`
  afterwards.
- No container to create by hand: the preview creates `restore-removed-access`
  (private) on its first run, like `restore-previews`. The workflows write with
  the existing `PROD_BLOB_CONNECTION_STRING`, which covers any container in the
  account.
- No SAS in N95. N99 creates one for this container.

## What N99 must do (carried forward)

- Open `restored/<tenant>-<restore-run-id>.json` for the restore it puts people
  back from.
- Skip any row that already exists, by primary key **and** by unique keys:
  `user_roles (user_id, tenant_id)`, `participants (event_id, user_id)`,
  `officials (tenant_id, phone)` where not removed.
- Skip rows whose parent is gone after the restore (event, stage, work area,
  todo).
- Skip people anonymised or deleted since the list was made (GDPR job, deleted
  `auth.users`).
- Task assignees cannot be put back from this file (decision 6).
- Expect lists from undos too (slot `pre-restore`), and `access_lost` entries with
  an empty name.

## Risks

- A preview with no restore leaves a pending list with names and phones for 28
  days, in a private container with no SAS. Accepted.
- The GDPR anonymisation job does not know about these files. A person
  anonymised in the 28 days stays readable here until the file expires.
  Accepted (Eddo, 2026-12-23): at most 28 days, inside GDPR's one-month erasure
  window, and the backups already hold the same data. N99 skips anonymised
  people, so the file cannot bring them back.
- A row added and then removed again between the preview and the restore ends up
  in the list, though the restore does not remove it. Very unlikely. Accepted:
  N99 skips rows that already exist anyway.
- A slightly longer preview run (one extra copy of 7 tables and one upload).
- No migration: the list only reads existing tables.
