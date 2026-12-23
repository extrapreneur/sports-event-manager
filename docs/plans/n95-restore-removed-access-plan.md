# N95: save what a tenant restore removes

Board card N95. Follow-up to N68 (decision 14, section 6 (b) of
`n68-tenant-restore-write-plan.md`). The file this card saves is read by N99,
which shows it on the Backups page and lets the admin choose who gets put back.

## The flow

1. I'm a system admin. I run a preview (`restore-tenant-diff.yml`).
2. The preview stores `preview-<tenant-id>.json` (ids only, as today) **and** the
   new full list, `removed-access-<tenant-id>-<preview-run-id>.json`, both in the
   private `restore-previews` container.
3. I run the restore (`restore-tenant.yml`). It only writes if live is unchanged
   since the preview, so the list matches exactly what the restore removes.
4. After the restore, `preview-<tenant-id>.json` is overwritten (as today). The
   full list is not touched.
5. N99 (later card) reads the full list and lets me choose who gets put back.

## Why the preview is the right place

- Every restore needs a preview. The restore refuses without one, and refuses if
  any restore table changed since it: the preview stores a fingerprint per restore
  table (`live_fingerprint`, plus `new_in_live_fingerprints` for rows only in
  live), and the write recomputes them inside its transaction
  (`scripts/ops/restore-tenant.sh:255-261`, `:403-409`,
  `scripts/ops/tenant-fingerprint.sql`).
- So a list built during the preview is exactly what that restore removes, or the
  restore does not run.
- The preview already has live and backup side by side: that is how it finds who
  loses access (`scripts/ops/diff-tenant.sh`).
- At preview time nobody has been removed yet, so names and phones can be read
  from live.
- The restore workflow is not changed: no split of `restore-tenant.sh`, no upload
  inside it.

## Decisions (Eddo, 2026-12-23)

1. **A separate file, not more fields in the preview report.** The restore
   overwrites `preview-<tenant-id>.json` after the write
   (`restore-tenant.yml:520-550`), and the preview report stays ids-only (N68
   decision 14).
2. **One file per preview run.** Several previews give several files. Each expires
   on its own after 28 days.
3. **A preview with no restore leaves a file.** Accepted: it expires after 28
   days. N99 must skip any person or row that already exists (see "What N99 must
   do").
4. **`roles` is a list.** `officials` has no role column. Roles live in
   `user_roles`, and one user can hold more than one role in a tenant.
5. **Task assignees are out of scope.** `task_assignees.official_id` rows are
   also lost when an official goes, but they are not in the three lists. N99
   cannot put them back. Carried as a known gap into N99.

## File shape

Ids over display text, so N99 can re-create rows with their original ids. Names
and phones are stored, never looked up live afterwards.

```json
{
  "tenant_id": "…",
  "source": "<backup slot blob>",
  "preview_run_id": "…",
  "created_at": "…",
  "officials": [
    {
      "user_id": "…",
      "official_id": "…",
      "name": "…",
      "phone": "…",
      "roles": ["…"],
      "privacy_accepted_at": "…",
      "events": ["<event_id>"]
    }
  ],
  "participants": [
    {
      "participant_id": "…",
      "user_id": "…",
      "card_removed": true,
      "card": { "…": "every participants column" },
      "stages": ["<stage_id>"]
    }
  ],
  "shifts": [
    {
      "assignment_id": "…",
      "official_id": "…",
      "event_id": "…",
      "workstation_id": "…",
      "timeslot_start": "…",
      "timeslot_end": "…",
      "slot_index": 0
    }
  ]
}
```

- `card_removed: true` means the participant row is not in the backup.
- `card_removed: false` means the row is in the backup too, but the backup's
  `user_id` differs (null or another user), so only the link to the login breaks.
- Shifts are keyed by `assignments.id`: live ids minus backup ids. That is
  exactly the set of rows the restore drops.

## Which file belongs to the restore that ran

The restore always uses the latest `preview-<tenant-id>.json`
(`restore-tenant.yml:163`). N99 needs to find the full list from that same
preview. **To check when implementing:**

- Add `preview_run_id` to the preview report too, and have the restore record it
  (for example in its `tenant_restored` audit row's `detail`, next to `run_id`).
  Then N99 opens `removed-access-<tenant-id>-<preview_run_id>.json`.
- Before adding a field to the preview report, check every reader of it (the
  restore's `preview_sql` reads, the app's parser for the Backups page) accepts an
  extra field.

## Log safety (the repo is public)

`restore-tenant-diff.yml` already keeps results out of GitHub: no artifact, no
summary beyond "done", the tenant id masked. The new list follows the same rules:

- The JSON only goes to a file (psql `\o`, or the existing way `diff-tenant.sh`
  writes `report.json`). No bare `SELECT` that prints rows, no bash variable
  holding it that is later echoed, no `set -x` around it.
- Log lines are counts only: `officials: N, participants: N, shifts: N`.
- The upload uses `az storage blob upload … --only-show-errors`, next to the
  existing `preview-<tenant-id>.json` upload (`restore-tenant-diff.yml:211-219`).
- The failure step must never cat or upload the JSON itself, only the step's own
  stdout/stderr files.

## Steps

- [ ] 1. `scripts/ops/diff-tenant.sh` (or a new helper SQL it runs, in the style
     of `tenant-orphans.sql`): build the three lists while live and backup are
     side by side, and write the JSON to a file next to `report.json`.
- [ ] 2. `.github/workflows/restore-tenant-diff.yml`: upload it to
     `restore-previews/removed-access-<tenant-id>-<run-id>.json`, right after the
     preview upload. The existing connection string can already write there.
- [ ] 3. Preview id link: add `preview_run_id` to the preview report and record it
     in the restore (see "Which file belongs to the restore that ran").
- [ ] 4. `docs/ops/backup-and-restore.md`: describe the file (name, shape,
     retention) next to the `preview-<tenant-id>.json` section, and add the 4th
     lifecycle rule to the checklist.
- [ ] 5. Harness tests (`scripts/ops/test/`): add rows that exist only in live,
     after the backup is taken:
  - a new official with `user_roles` and `official_events` → in `officials`
  - a new participant with `participant_stages` → `card_removed: true`
  - a participant in both, with a different `user_id` in the backup →
    `card_removed: false`
  - a new `assignments` row for an official who stays → in `shifts`

  Assert that the preview writes exactly these entries. Also check that a
  following restore succeeds and does not touch the file.

- [ ] 6. Run the restore harness locally. One harness session at a time (fixed DB
     names).

## Manual steps (Eddo)

- Azure lifecycle rule `expire-removed-access-28-days` on the snapshot storage
  account: prefix `restore-previews/removed-access-`, delete 28 days after last
  modification. `az storage account management-policy create` replaces the whole
  policy, so send it together with the existing three rules.
- No secret or SAS change. The preview workflow writes with the existing
  connection string. The app's `PROD_RESTORE_PREVIEW_READ_URL` SAS is
  container-level (`rl`), so it already covers the new blob names.

## What N99 must do (carried forward)

- Use the list from the preview the restore actually used (`preview_run_id`).
- Skip any person or row that already exists. A list can come from a preview that
  was never restored, or someone may have been put back already. Re-insert with the
  original ids, so an existing row is a conflict, not a duplicate.
- Task assignees cannot be put back from this file (decision 5).

## Risks

- A preview with no restore leaves a list with names and phones for 28 days, in a
  private container. Accepted (decision 3).
- A slightly longer preview run (one extra read and upload).
- No migration: the list only reads existing tables.
