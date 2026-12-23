# Backup and restore — N9

This is a runbook, not a design doc. It is written for whoever has just lost
data in production and did not write any of this.

**Read section 2 first.** The fastest recovery path depends entirely on what
went wrong, and picking the wrong one wastes the window in which the other
would still have worked.

**Contents**

1. Status
2. Which recovery path — decide this first
3. Supabase scheduled backups
4. Restoring from a Supabase backup
   4b. The weekly slot backups
   4c. The freshness alert (N46)
5. The pre-migration snapshot path
6. Restoring a single tenant
7. Known gaps

## 1. Status

| Requirement (card N9)               | Today                                                                                                                                                                                                                                                                                            |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Backup at least once per day        | **Met** — Supabase Pro, daily, automatic                                                                                                                                                                                                                                                         |
| Kept 30 days                        | **Met for the database** — 7 days daily (Supabase) + 4 weekly slots (~28 days). **Partly met for Storage files**: the weekly slots carry them from ISO week 44; Supabase's daily backups never do (§7).                                                                                          |
| System admin can restore one tenant | **Met** — from the tenant's preview page, through the restore workflow (§6.2). First real restore in prod 2026-12-22 (test tenant, slot 3), followed by a fresh preview with no differences                                                                                                      |
| Restore has been tested             | **Partly** — snapshot path (Del 5, 2026-09-07) and weekly slot (Del 6, 2026-10-19) both rehearsed against a local stack, the latter finding a bug that made the restore script fail outright. The dashboard restore (§4) has been read through but never run: running it means overwriting prod. |

Two layers, with deliberately different shapes:

**Daily, last 7 days — Supabase Pro.** Run by the platform, not by anything in
this repo. Fine granularity, short reach. This is what recovers an ordinary
"we broke something yesterday".

**Weekly, last ~28 days — `.github/workflows/weekly-db-backup.yml`.** Ours.
Coarse granularity, long reach. This is what recovers a slow corruption nobody
noticed for a fortnight — the case Supabase's week cannot reach.

Point-in-time recovery would cover both with one mechanism, but it is a paid
add-on and is deliberately off (REL-04). The weekly job is the cheaper answer
to the same requirement; if PITR is ever enabled, the weekly job becomes
redundant and should be deleted rather than left running.

## 2. Which recovery path — decide this first

| What happened                                                                                   | Path                                                                   |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| A destructive migration ran against the wrong rows, and you took a snapshot before pushing      | §5 — the pre-migration snapshot. Closest to the damage, smallest loss. |
| Data loss from something other than a migration (bad write, deletion), discovered within 7 days | §4 — Supabase scheduled backup                                         |
| Data loss between 7 and ~28 days old                                                            | §4b — the weekly slot backups                                          |
| Data loss older than ~28 days                                                                   | **Nothing to restore from.** See §7.                                   |
| One tenant's data is wrong, every other tenant is fine                                          | §6 — read it before touching anything                                  |

**The deciding question is when, not what.** Within a week, Supabase's daily
backups give you a choice of days. Beyond that, the weekly slots give you a
choice of weeks — losing up to seven days of writes is the price of reaching
back that far. Beyond ~28 days nothing recovers it, and the sooner that is
known the sooner the conversation turns to what can be reconstructed by other
means.

## 3. Supabase scheduled backups

- **Where:** Supabase Dashboard → prod project (`rauvaxuypujbeintnnoe`) →
  Database → Backups → Scheduled backups.
  Direct link: https://supabase.com/dashboard/project/rauvaxuypujbeintnnoe/database/backups/scheduled
- **Frequency:** daily, automatic, run by the platform, around 03:35 UTC
  (observed 2026-10-19: eight consecutive nights all between 03:34 and 03:40).
  The dashboard says "around midnight of your project's region"; the project is
  in `eu-west-1`, so the times you see are those.
- **Retention:** 7 days (Pro plan) — but **eight** were listed on 2026-10-19
  (12–19 Oct). Treat 7 as the number you may rely on and anything beyond it as
  a bonus that may vanish without notice.
- **Point-in-time recovery:** **off.** Confirmed against the dashboard
  2026-10-19 — the "Point in time" tab exists for every Pro project whether or
  not it is bought, so its presence is not evidence that it is on. It is a paid
  add-on, deliberately not enabled on cost grounds — see REL-04 in
  `docs/quality-requirements.md`. Without it, recovery granularity is one
  backup per day, not one second.
- **Storage objects are NOT included.** The dashboard states this plainly and
  it is easy to miss: a database backup holds only the _metadata_ rows about
  files, never the files themselves. See §4, step 6.

The system health page (SYS-03) shows these facts and links to the dashboard.
It deliberately reports **no status**: this app holds no credential that could
ask Supabase whether last night's backup actually ran, and a green tick
asserted from a constant would be a claim nobody verified — the worst thing to
put on a page an operator consults during an incident.

**So the dashboard is the source of truth.** If it matters whether a specific
night's backup exists, open the link and look.

## 4. Restoring from a Supabase backup

> **A restore overwrites the entire database.** Every tenant, not just the one
> with the problem. Everything written since the backup point is gone. Read §6
> before restoring when only one tenant is affected.

1. **Stop writes if you can.** A restore while the app is live means anything
   written during it is lost anyway, and users see inconsistent state. For a
   short outage, scale the prod Container App to zero replicas:

   ```
   az containerapp update -n sports-event-manager-prod \
     -g sports-event-manager-prod-rg --min-replicas 0 --max-replicas 0
   ```

   Remember to put it back to `--min-replicas 2 --max-replicas 3` afterwards
   (see `docs/ops/operational-readiness.md` §9 for why those numbers).

2. **Take a snapshot of the current broken state first**, before overwriting
   it:

   ```
   scripts/ops/snapshot-prod-db.sh pre-restore-$(date -u +%Y%m%d)
   ```

   This feels redundant while you are trying to get rid of that exact state. It
   is not: if the restore turns out to be the wrong call, or the backup is
   older than you thought, this is the only way back to where you started.

3. **Restore** from the dashboard (Database → Backups → the chosen backup →
   Restore). Supabase runs it; there is no CLI path for scheduled backups.

4. **Verify before reopening.** At minimum: tenant count, and that the most
   recent event and its assignments look right.

   ```sql
   select count(*) from tenants;
   select max(created_at) from assignments;
   ```

   Expect 3 tenants (verified 2026-10-15), one event each.

5. **Bring the app back up** and confirm login works end to end — the auth
   schema is part of the restore, so sessions issued before it are invalid.

6. **Check the Storage buckets separately. The restore did not touch them.**

   A database backup contains the `storage.objects` metadata rows, not the
   files those rows point at. The dashboard says so on the Backups page, and it
   is the easiest thing on that page to skim past.

   What this means after a restore:
   - A file **deleted** since the backup point is gone for good. The restore
     brings back the row describing it, so the app will render a broken image
     rather than no image — a dangling reference, not a clean absence.
   - A file **uploaded** since the backup point still exists in Storage, but
     the row describing it is gone. The file is orphaned: present, paid for,
     unreachable from the app.

   Three public buckets, all small (verified on prod 2026-11-25):

   | Bucket              | Objects | What breaks if a file is missing                         |
   | ------------------- | ------- | -------------------------------------------------------- |
   | `logos`             | 6       | Event logo on INFO-01 renders broken                     |
   | `avatars`           | 3       | Official's or participant's avatar renders broken        |
   | `event-info-images` | 0       | Image in an event info section on INFO-01 renders broken |

   The weekly slots (§4b) carry these files from ISO week 44 onward, so if a
   slot is new enough you already have them. A **dashboard** restore is a
   different matter: it reaches back further than any slot, and Supabase's own
   backups never include files. So before one, **download every bucket** and
   re-upload whatever the restore orphans:

   ```
   supabase storage cp -r ss:///logos ./storage-backup/logos \
     --project-ref rauvaxuypujbeintnnoe --experimental
   supabase storage cp -r ss:///avatars ./storage-backup/avatars \
     --project-ref rauvaxuypujbeintnnoe --experimental
   supabase storage cp -r ss:///event-info-images ./storage-backup/event-info-images \
     --project-ref rauvaxuypujbeintnnoe --experimental
   ```

   **`--project-ref` is not optional here.** The repo's CLI is linked to the
   _dev_ project, so without it these commands quietly read the wrong
   environment's buckets — and during an incident the output would look
   perfectly plausible.

   No bucket holds anything irreplaceable — a logo can be re-uploaded by
   the tenant admin, an avatar by the official — so this is a cosmetic
   cleanup, not a data-loss event. It is listed here because discovering it
   mid-incident looks like the restore failed when it did not.

## 4b. The weekly slot backups

`.github/workflows/weekly-db-backup.yml` dumps prod every Sunday at 03:17 UTC
and uploads it to Azure Blob Storage, container `db-snapshots`, as one of four
rotating slots:

```
weekly-slot-0.tar.gz
weekly-slot-1.tar.gz
weekly-slot-2.tar.gz
weekly-slot-3.tar.gz
```

Each week writes the next slot, and the fifth overwrites the first: the slot is
a running count of weeks mod 4 (`scripts/ops/backup-slot.sh`). Through ISO year
2026 that equals the ISO week number mod 4 (week 47 → slot 3, week 48 → slot
0). It stops being equal at 2027-W01 on purpose (B23): under the old "ISO week
mod 4" rule, week 53 and the next week 1 shared slot 1, so a 53-week year lost
a backup after one week. **Once the job has run four times
there are four, and the oldest is overwritten by the newest** — the retention
policy lives in the names, so nothing has to delete anything.

Before that there are fewer, and that is not a fault: the job first ran in ISO
week 43 (2026-10-19), so the full set exists from week 46. **Seeing one or two
slots does not mean the others were lost.**

**First, the connection string.** Every `az` command in this section needs
`$BLOB_CONN_STR`. It lives in 1Password, in the **Work** account — not
Personal:

```
export BLOB_CONN_STR="$(op read \
  "op://Viadal Event Manager/Azure Blob sportsevtmgrprodsnaps/password" \
  --account extrapreneurab.1password.com)"
```

On Windows PowerShell, `export` does not exist. Set the variable with
`$env:BLOB_CONN_STR = op read "op://Viadal Event Manager/Azure Blob sportsevtmgrprodsnaps/password" --account extrapreneurab.1password.com`
and write `$env:BLOB_CONN_STR` where the commands below say `"$BLOB_CONN_STR"`.
Or skip the variable: copy the item's password field (it holds the whole
connection string) and paste it into the command in quotes, e.g.
`--connection-string "passwordhere"`. Keep the quotes: the string contains `;`.

**Which slot is newest?** Not obvious from the names, by design — they rotate.
Each blob carries metadata with the ISO week and capture timestamp:

```
az storage blob metadata show \
  --connection-string "$BLOB_CONN_STR" \
  --container-name db-snapshots --name weekly-slot-2.tar.gz
```

Or list all four with their upload times:

```
az storage blob list --connection-string "$BLOB_CONN_STR" \
  --container-name db-snapshots --prefix weekly-slot \
  --query "[].{name:name, modified:properties.lastModified}" -o table
```

**These slots also carry the Storage files**, from ISO week 44 onward: the job
downloads every bucket through the Storage API and puts them in the same
archive as the SQL, so one slot is one complete recovery point rather than a
database that no longer matches its images. The bucket list is asked from the
Storage API on every run (B27, 2026-11-25); until then it was hard-coded to
`logos` and `avatars`, so slots taken before B27 lack `event-info-images`
(which held no files then). Each bucket gets a folder in the slot even when
empty, and the log prints a file count per bucket, never paths: the Actions
logs are public and every path starts with a tenant id. Slots captured earlier — week 43's
slot 3 is the only one — contain the three SQL files and nothing else.

**Restoring one** is the same script as §5:

```
scripts/ops/restore-prod-db.sh weekly-slot-2.tar.gz <target-db-url>
```

It restores the database and then, if the archive has a `storage/` directory,
extracts it to `./restored-storage-<timestamp>/` and prints the upload
commands. **The files are not uploaded for you.** This script never writes
anywhere it was not explicitly pointed, and an automatic upload would have to
choose a Storage endpoint by itself — the same implicit targeting the prod
guard exists to prevent. Upload them deliberately, with `--project-ref`, and
delete the extracted copy afterwards: they are real prod files.

Remember the granularity: a weekly backup can be up to seven days stale. Check
its capture timestamp against when the damage started before choosing it over
a daily one.

**If the job fails**, the slot it was writing keeps last cycle's contents —
the upload only happens after the dump is verified non-empty, so a failed run
leaves a four-week-old backup in place rather than an empty file. That is the
intended failure mode, but it means a silently failing job degrades coverage
without any slot looking wrong. Check the workflow's run history if the dates
on the slots look stale.

## 4c. The freshness alert (N46)

Once a day (the 04:00 UTC `gdpr-warning` cron tick) the app lists the weekly
slots and checks how old the newest one is. If it is older than **7.5 days**,
or there are no slots, or the list call fails, it logs an error, and that
error reaches **Sentry**. Code: `src/lib/backup/check-freshness.ts`.

It checks the result, not the workflow, so it catches a failed run, a run
that never started (GitHub disables scheduled workflows in a public repo
after 60 days without commits), and a run that uploaded nothing.

**When it fires:** open the run history of `weekly-db-backup.yml`, fix the
cause, then run the workflow by hand (`workflow_dispatch` on `main`) so a
fresh slot exists. The next day's check clears it. Resolve the Sentry issue
then. Sentry alerts again if it comes back.

**The credential** is `PROD_BACKUP_SLOTS_LIST_URL`: the `db-snapshots`
container URL with a SAS token carrying only `l` (list). Listing returns names
and metadata; it **cannot download** an archive. That matters, because the
archives are full prod dumps with real phone numbers. Do not widen it to `r`,
and do not swap it for a role on the health-reader service principal:
Storage Blob Data Reader would let that principal download every dump.

Creating or renewing it (the token expires; an expired token fires the alert,
which is how you find out):

```
export BLOB_CONN_STR="$(op read \
  "op://Viadal Event Manager/Azure Blob sportsevtmgrprodsnaps/password" \
  --account extrapreneurab.1password.com)"
SAS="$(az storage container generate-sas --connection-string "$BLOB_CONN_STR" \
  --name db-snapshots --permissions l --https-only \
  --expiry "$(date -u -v+1y +%Y-%m-%dT%H:%MZ)" -o tsv)"
URL="https://sportsevtmgrprodsnaps.blob.core.windows.net/db-snapshots?${SAS}"

# Verify before storing it: listing must work, downloading must be refused.
curl -s "${URL}&restype=container&comp=list&prefix=weekly-slot&include=metadata" | grep -c '<Blob>'
curl -s -o /dev/null -w '%{http_code}\n' \
  "https://sportsevtmgrprodsnaps.blob.core.windows.net/db-snapshots/weekly-slot-0.tar.gz?${SAS}"   # expect 403

gh secret set PROD_BACKUP_SLOTS_LIST_URL --body "$URL"
```

Then redeploy prod: the value reaches the app as a runtime env var, set by
`deploy-prod.yml`. Note the expiry date in 1Password next to the
connection string.

If the secret is missing in prod, the check logs an error every day rather
than skipping quietly. Missing anywhere else (local, dev) is expected and
silent.

## 5. The pre-migration snapshot path

`scripts/ops/snapshot-prod-db.sh` takes a full roles + schema + data dump to
Azure Blob Storage. It is **not a scheduled backup** and is not part of any
policy — it exists for REL-04: a destructive migration that runs cleanly but
against the wrong rows.

It is run by hand, immediately before `supabase db push`, for any migration
classed `Forward-fix: destructive`. The `deploy-prod.yml` gate refuses to push
such a migration whose `Data:` line names no snapshot blob.

To restore one:

```
scripts/ops/restore-prod-db.sh <blob-name> <target-db-url> [--include-roles]
```

The target is an explicit argument, not a default — there is no form of this
command that picks a database for you.

> **The restore script refuses to target prod.** It guards on the prod project
> ref and hostname, by design — it was written for rehearsals and for
> inspecting a snapshot on a branch or dev. Restoring a snapshot into prod is
> therefore a deliberate manual operation, not a script you run under pressure.
> That is the intended friction. See the script header.

Requires: Docker, 1Password CLI signed in to `extrapreneurab.1password.com`,
and the `Viadal Event Manager` vault. Note the vault moved from the Personal
account — an `op` call against the wrong account fails confusingly.

## 6. Restoring a single tenant

**One tenant is restored in three steps, all started from System admin →
Backups (`/admin/backups`, SYS-04):**

1. Pick a slot. The page lists the weekly slots through the same list-only
   token as the freshness alert (§4c) and shows, for each of the last four ISO
   weeks, which slot holds it, or that the week has no backup at all.
2. Run a read-only preview of that slot for the tenant (below).
3. Restore: open the tenant's preview and follow _Restore this tenant_ at
   the bottom (N68f). It links to the workflow _Tenant restore (writes to
   prod)_ (§6.2), which runs behind an approval, with a snapshot of all of
   prod taken right before the write as the undo point.

**Why not a full restore?** A full restore to fix one tenant discards every
other tenant's writes since the backup point. With three tenants in prod
running real events, that turns one tenant's problem into three. And a
hand-written partial restore can leave dangling references (an assignment
pointing at an official the restore removed). The restore script avoids both:
one tenant, one transaction, every foreign key checked before the commit
(§6.1).

**The preview (step 2).** On the Backups page, copy the
tenant's id from _Restore previews_ and follow _Run a preview in GitHub_
(workflow _Tenant restore preview (read-only)_,
`.github/workflows/restore-tenant-diff.yml`) with a slot. The run restores the
slot into a throwaway local stack on the runner and compares the tenant's rows
with live prod, table by table: how many rows restoring would add, remove and
change, which columns change, which users the backup refers to that no longer
exist, and schema drift since the backup. Prod is only read, inside `READ ONLY`
transactions. When it finishes, _Open_ appears next to the tenant on the
Backups page. _Ready to restore_ shows next to it when the preview page would
offer the restore, that is when none of the reasons listed under _The restore
section_ below applies.

**The slot dropdown has five choices.** `0`-`3` are the weekly slots
(`weekly-slot-<n>.tar.gz`). `pre-restore` is the restore slot
(`pre-restore.tar.gz`): the state before the last successful restore. Pick it
to preview an undo. Until a first restore has been made the file does not
exist, and the run stops with "No restore has been made yet, so there is
nothing to undo." The report and the blob's metadata record which archive was
used (`source`, the blob name, and `source_etag`, the blob's ETag when the preview was made, quotes stripped; the restore refuses if it has changed).

Since N68b the report also holds what the restore itself needs, still ids and
counts only (the one exception: role names, e.g. `tenant_admin`, which are not personal data): a fingerprint of the tenant's live rows per restore table (the
restore refuses when live changed after the preview), which users regain or
lose access and whose roles change (`user_roles`), and which users regain or lose an event (`official_events`), which participants regain or lose an event (`participants`, since N68d), how many claim conflicts
come back, live columns the restore cannot fill (NOT NULL, no default, not in
the backup), and per bucket how many files the restored rows refer to, how
many of those are missing live and how many are missing from the archive.
Reports stored before N68d or N95 still open, but a restore needs a new preview.

**The restore section (N68f).** At the bottom of the preview page, _Restore
this tenant_ shows that report in words, read it before every run. Under the
title, which slot the preview is for and how old it is. Then, one card per
part, top to bottom:

- **Access**, titled with the number of changes ("3 access changes", or "No
  access changes"): counts of people who get access back (+), lose it (−) or
  change role (~), for tenant access, officials' events and participants'
  events.
- warnings: claim conflicts that come back as pending, restore tables that
  did not exist in the backup's week and **will be emptied** for the tenant
  (`new_in_live_fingerprints` in the report).
- **Files**: per bucket, files missing live and missing from the backup.
  After a real restore, the section shows the after-restore reason, and the
  Files card under it gives what the file step did.
- the three workflow inputs to enter (`slot`, `tenant_id`, `tenant_name`)
  and a link to the workflow.
- **Who gains or loses access (n)**, closed by default: one row per change,
  by name. Use it after the restore to add back anyone who lost access but
  should have it, and remove anyone who got access back but should not (N68
  decision 5). Names come from live at display time; someone with no live row
  left (often a removed official) shows as "No name in live (id …)".

When the restore would refuse the preview anyway, the section shows only the
reason (after a restore, also the Files card), and usually a _Run a new
preview_ link: a report from before N68d or N95, a restore already made from
the stored preview, a tenant deleted since, live columns the backup cannot fill, tables not yet
classified in `supabase/tenant-restore-tables.txt`, a source the workflow
does not offer, or the backup in the slot being replaced since the preview
(its ETag differs; the restore workflow refuses that too). One more reason
shows without the link when it is the only reason: the backups could not be
listed, so the page cannot tell whether the slot changed. A new preview does not help there; see §4c
(the access token may have expired). The page never starts anything (N68
option C).

The Backups page shows the **undo point** in the _Restoring a tenant_ card:
`Before the restore of <tenant>, <time>` from `pre-restore.tar.gz`'s metadata,
or "Empty: no restore yet". It is listed through the same list-only token as
the weekly slots, but apart from them, so the freshness alert never counts it.

**What a restore does with each table** is decided in
`supabase/tenant-restore-tables.txt`: `restore` (the tenant's rows become the
backup's) or `keep-live` (never restored). Decided 2026-11-24: tables that
record things that already happened (`audit_events`, `auth_events`,
`checklist_item_events`, `sms_queue`, `sms_usage`, `sms_cap_warnings`, and the
per-user `admin_guide_dismissals`) keep their live rows — an old `sms_queue`
row put back as pending would be sent again. The `tenants` row is kept live
too (2026-12-15, N68 decision 10): tier, name, slug and SMS settings are
system-admin decisions, not the club's data. The preview shows them in their
own "kept as in live" card. CI fails when a migration adds a tenant table
that is not in the file (`scripts/check-tenant-table-classification.sh`).

**The report never goes to GitHub.** The repository is public, and so are its
Actions logs, summaries and artifacts. The run stores the report (counts, ids
and column names, never values) as `preview-<tenant-id>.json` in the private
`restore-previews` container of the snapshot storage account, replacing that
tenant's previous one; it masks the tenant id in the log and does not print
the restore's output.

**When a run fails**, the log only says so. The restore's and the diff's raw
stderr go to the separate private `restore-errors` container as
`error-<tenant-id>.txt` (not in `restore-previews`, which the app's read token
can list). It holds raw stderr that may contain personal data, so open it
locally and do not paste it anywhere. Every file in `restore-errors` (this
one and the restore's `files-<tenant-id>.txt`) is deleted 28 days after it
was last written, by the Azure lifecycle rule `expire-restore-errors-28-days`
(checklist below). Download it before then if you still need it.

```
az storage blob download --connection-string "$BLOB_CONN_STR" \
  --container-name restore-errors --name "error-<tenant-id>.txt" \
  --file error.txt --only-show-errors
```

**The credential** the app reads previews with is
`PROD_RESTORE_PREVIEW_READ_URL`: the `restore-previews` container URL with a
SAS token carrying read + list on that container only. Creating or renewing
it (same connection string as §4c):

```
SAS="$(az storage container generate-sas --connection-string "$BLOB_CONN_STR" \
  --name restore-previews --permissions rl --https-only \
  --expiry "$(date -u -v+1y +%Y-%m-%dT%H:%MZ)" -o tsv)"
URL="https://sportsevtmgrprodsnaps.blob.core.windows.net/restore-previews?${SAS}"

# Verify: listing works, and the token cannot reach the dumps.
curl -s "${URL}&restype=container&comp=list" | grep -c EnumerationResults            # expect 1
curl -s -o /dev/null -w '%{http_code}\n' \
  "https://sportsevtmgrprodsnaps.blob.core.windows.net/db-snapshots/weekly-slot-0.tar.gz?${SAS}"   # expect 403

gh secret set PROD_RESTORE_PREVIEW_READ_URL --body "$URL"
```

Then redeploy prod. The first preview run creates the container if it does
not exist yet; create it by hand
(`az storage container create --name restore-previews --public-access off`)
if you make the token first.

**The removed-access list (N95).** A restore takes away whatever live has
and the backup lacks: a role, an official, a participant link, a shift. The
preview saves those rows, so N99 can later tell who lost access and give it
back. Before the report upload, the preview run writes them to the private
`restore-removed-access` container (created by the run if it does not exist):

- `pending/<tenant-id>-<run-id>-<attempt>.json`: one per preview run. The
  attempt keeps a "Re-run" from overwriting the first list. The report names
  its list with `preview_run_id` and `preview_run_attempt`.
- `restored/<tenant-id>-<restore-run-id>.json`: a copy the restore makes
  right after it saves the undo point, only when the write committed (not on
  a dry run). The file is the same as the pending one; the blob name carries
  the restore's run id.

The file holds, per table (`user_roles`, `officials`, `official_events`,
`official_unavailability`, `participants`, `participant_stages`,
`assignments`), each lost row as `missing_in_backup` (the live row) or
`changed` (the live and the backup row), and `access_lost`: each user who
loses access, with name, phone and the tables it was lost in. The report the
restore's own re-diff stores builds no list and is marked `made_by_restore`.
The Backups page then says "A restore was made from this preview", asks
for a new preview, and still shows the Files card with the file step's counts.

**It is personal data.** Names, phone numbers and whole rows, unlike the
report. So the container has no SAS token: not the app's, and no other until
N99 adds its own key, used only by its server code. Do not create one, and
open a downloaded file locally only. Every file is deleted 28 days after it
was last written, by the Azure lifecycle rule `expire-removed-access-28-days`
(checklist below). A pending list from a preview that is never restored lives
28 days from the preview. The `restored/` copy is a new file, so its 28 days
start at the restore; the pending original stays until its own 28 days run
out. Someone anonymised by the GDPR job in those days stays readable here
until the file expires (accepted, 2026-12-23: at most 28 days, inside GDPR's
one-month limit).

```
az storage blob download --connection-string "$BLOB_CONN_STR" \
  --container-name restore-removed-access \
  --name "restored/<tenant-id>-<restore-run-id>.json" \
  --file removed-access.json --only-show-errors
```

The same diff can be run by hand: `scripts/ops/diff-tenant.sh <restored-db-url>
<live-db-url> <tenant-id> <out-dir>`, after restoring a slot locally with
`restore-prod-db.sh`.

### 6.1 Writing a tenant back (N68c)

**Step 3 is the script `scripts/ops/restore-tenant.sh`.** It writes one tenant's
rows from a backup into the target database, in one transaction. Against prod
it runs only from the restore workflow (§6.2), which also takes the
pre-restore snapshot and re-runs the diff afterwards. Run by hand, it does
neither.

```
scripts/ops/restore-tenant.sh <backup-db> <target-db> <tenant-id> <preview.json> [--dry-run]
```

- `<backup-db>`: a **local** database holding the restored backup, the same
  one the preview compared against. Only read.
- `<target-db>`: the database to write into. Only `localhost` or the prod
  project are accepted (an allowlist: dev, perf and any new environment are
  refused).
- `<tenant-id>`: the tenant's uuid, lowercase.
- `<preview.json>`: the `report.json` from `diff-tenant.sh` for this tenant
  and this backup.
- `--dry-run`: runs the whole transaction, every check included, then rolls
  back. It takes the same locks, so other tenants' writes wait a few seconds.

Environment, for the audit row: `RESTORE_SOURCE` (the archive's blob name) and
`RESTORE_RUN_ID` (the GitHub run id, digits only). Both are required for a prod
run without `--dry-run`. When `RESTORE_SOURCE` is set, it must match the
preview's source, or the restore refuses. Restores run only from the workflow
(N68d), which sets both; this check is a guard against mistakes, not a lock.

**What it does, in order:**

1. Checks the arguments and the preview. Nothing is written yet.
2. Reads the tenant's rows out of the backup into private temp files.
3. Opens one transaction and locks every restore table. Reads go on; other
   tenants' writes wait until the commit.
4. Recomputes the fingerprints of the tenant's live rows. Any difference from
   the preview → "Refused: live changed since the preview", rolled back.
5. Deletes the tenant's rows in every `restore` table, then copies the
   backup's rows in. Restore tables the backup does not have are only emptied.
   `keep-live` tables and the `tenants` row are never written.
6. Handles rows left without their parent, by each foreign key's `ON DELETE`
   rule: delete, or set the key to null. This includes keep-live rows (an
   `sms_queue` row of an announcement the backup does not have is deleted)
   and links to users deleted since the backup (`officials.user_id` becomes
   null).
7. Checks every foreign key over the whole child table, all tenants.
8. Writes the audit row, then commits (or rolls back with `--dry-run`).

**It refuses, and writes nothing, when:**

- the target is not localhost or prod, the backup is not local, or both are
  the same database;
- the target is prod, it is not a dry run, and `RESTORE_RUN_ID` or
  `RESTORE_SOURCE` is missing, or `RESTORE_SOURCE` is not the preview's
  source;
- the preview is for another tenant, is not valid JSON, or predates N68b/N68c
  (no fingerprints) → "Run a new preview.";
- the tenant is not in live (a restore never creates the `tenants` row);
- live has a required column the backup cannot fill (the preview's
  `blocking` list);
- a tenant table in live is not classified in
  `supabase/tenant-restore-tables.txt`, or a restore table was created after
  the preview;
- live changed since the preview (step 4);
- a row of **another** tenant would lose its parent (step 6). A cascade would
  change that tenant silently;
- a foreign key is broken anywhere in the checked tables (step 7), even one
  the restore did not cause.

**Exit codes:**

| Code | Meaning                                         |
| ---- | ----------------------------------------------- |
| 0    | Committed, or a dry run that passed every check |
| 1    | Refused, nothing written                        |
| 2    | Usage: wrong arguments                          |
| 3    | Unexpected error, nothing written               |
| 4    | Commit state unknown: check for the audit row   |

**Exit 4 means the connection dropped (or psql was killed), so the result may be
unknown, perhaps during `COMMIT`.** A dry run never gets 4: it never commits.
Look for the audit row (below) before anything else. Running
the same command again is safe: if the first run committed, live no longer
matches the preview and the rerun refuses on the fingerprint. To see whether
it committed, look for its audit row (below).

**Output is counts only:** rows deleted and inserted per table, rows deleted
or nulled per foreign key. Errors name tables and constraints, never values.
The script sets psql to terse errors, because a failed `COPY` or constraint
would otherwise print the whole row (names, phone numbers). Still treat
stderr as private, as with the preview (§6, _When a run fails_).

**The audit row:** a committed restore writes one row to `audit_events` with
action `tenant_restored`, `actor_role` `system_admin`, the tenant as
`tenant_id` and `target_id`. Its `detail` holds `source`,
`preview_generated_at` and `run_id` (null only for local and dry runs: a prod run requires it).

```sql
SELECT created_at, detail FROM audit_events
WHERE action = 'tenant_restored' AND tenant_id = '<tenant-id>'
  AND actor_user_id IS NULL AND detail->>'run_id' = '<run id>'
ORDER BY created_at DESC LIMIT 5;
```

Count only rows with `actor_user_id IS NULL`: the restore writes that, while
a row inserted through the app carries the user's id while that user exists,
so a tenant admin could forge one.

### 6.2 Restoring for real: the restore workflow (N68d)

Workflow _Tenant restore (writes to prod)_,
`.github/workflows/restore-tenant.yml`. It runs `restore-tenant.sh` (§6.1)
against prod, behind an approval, with the pre-restore snapshot as the undo
point.

Files (avatars, logos, info images) are uploaded by the run itself since N68e
(step 7 below). That uses the repository secrets `PROD_SUPABASE_URL` and
`PROD_SUPABASE_SERVICE_ROLE_KEY`, the same ones `weekly-db-backup.yml` uses.
A job in an environment also gets the repository's secrets, so nothing is
copied into `tenant-restore`. A real run stops at the name check when either
is missing, before anything is written.

**Click path:**

- System admin → Backups → _Restore previews_ → run a preview of the slot for
  the tenant → open it and read it, down to _Restore this tenant_.
- Click _Open the restore workflow in GitHub_ → Run workflow, on `main`.
- Enter the three values the section shows: `slot`, `tenant_id`,
  `tenant_name`. Leave _Dry run_ ticked the first time.
- The run waits for approval. Approve it, same as a prod deploy.
- The dry run passes → run it again with _Dry run_ unticked.
- When it is done, the Backups page shows the new preview: nothing left to
  restore.

**Approval.** The `tenant-restore` environment has the same reviewers as
`production`: Frida or Eddo, one approval, and whoever started the run may
approve it (N68 decision 11). The write credential, `RESTORE_DB_URL`, is a
secret of that environment only, so no other workflow can reach it.

**What the run does, in order:**

1. Checks the stored preview: it is for this slot, and the slot's archive has
   the same ETag as when the preview was made. How old the preview is does
   not matter (N68 decision 15), but its removed-access list (§6) must exist
   and be less than 27 days old, so the lifecycle rule cannot delete it
   during the run.
2. Checks the typed name against the tenant's name in prod (read-only).
3. Downloads the archive with `--if-match` on that ETag, so Azure refuses the
   download if the weekly job replaced the slot in between, and restores it
   into a throwaway local stack.
4. Dumps all of prod (`scripts/ops/dump-prod-db.sh`) and uploads it as
   `pre-restore-pending.tar.gz` in `db-snapshots`, with metadata `tenant`,
   `source`, `runid`, `capturedat`, and checks its size. Skipped on a dry run.
5. Runs `restore-tenant.sh`. On a dry run the transaction is rolled back.
6. Only if the write committed: copies the pending file over
   `pre-restore.tar.gz` (its metadata comes along, and the run checks that it
   did), then deletes the pending file. Then copies the preview's
   removed-access list from `pending/` to `restored/` (§6). This comes before
   steps 7 and 8 on purpose: once the write has committed, the undo point and
   the list are saved even if the check fails.
7. Restores the files (N68e, `restore-tenant-files.sh`): uploads the files the
   restored rows point at that are missing live, from the archive's `storage/`
   folder. It never overwrites or deletes a file, only touches `<tenant-id>/`
   paths, and skips avatars of rows the GDPR cleanup is about to remove. The
   log shows counts only; the path list is the blob `files-<tenant-id>.txt` in
   `restore-errors`. The counts are also stored in the new report as
   `files_restore`. If some uploads fail, the database stays restored and the
   run fails: upload the missing files by hand (the path list shows which).
   Do not rerun the restore for them: a rerun takes a new snapshot that
   replaces the undo point. Skipped when the source is `pre-restore` (an
   undo has no files).
8. Diffs the tenant again and stores that report as the tenant's new preview.
9. Fails if a restore table still differs from the backup (see below).

Steps 6-9 are skipped on a dry run.

**It refuses, and writes nothing, when:**

- there is no preview for the tenant, or it is for another slot → run a new
  preview of this slot;
- the stored preview is from an older version (made before N68d, or before
  N95 so it names no removed-access list, so it lacks what the restore
  needs): "The stored preview is from an older version. Run a new preview."
  → run a new preview;
- a restore was already made from the stored preview (the restore stores its
  own report as the new preview): "A restore was made from this preview. Run
  a new preview to restore again." → run a new preview;
- the preview's removed-access list is missing (it expires after 28 days):
  "The preview's removed-access list is missing (it expires after 28 days).
  Run a new preview." Or it is more than 27 days old: "The preview's
  removed-access list is more than 27 days old and could expire during this
  run. Run a new preview." → run a new preview;
- the archive changed since the preview (ETag), at the check or at the
  download, with a different message at each step. At the check (_Check the
  stored preview_): "The backup changed since the preview. Run a new
  preview." At the download (`--if-match`): "Download refused or failed. If
  the backup changed since the preview, run a new preview. Details:
  container restore-errors.";
- `pre-restore` is picked and no restore has been made yet;
- the typed name does not match prod;
- `pre-restore-pending.tar.gz` exists: an earlier restore did not finish
  cleanly (see _When a run fails_). Dry runs still run;
- `restore-tenant.sh` refuses (§6.1, _It refuses_).

**Undo.** Run a preview with slot `pre-restore`, then the restore with slot
`pre-restore`. Only the latest restore can be undone: each successful restore
overwrites the slot, an undo too (undoing again redoes). The slot and any
leftover pending file are deleted after 28 days by an Azure lifecycle rule.

**Nothing prod-derived goes to GitHub**, as with the preview: the tenant id
and name are masked, the scripts' output goes to files, and on failure those
are stored in the private `restore-errors` container as
`error-<tenant-id>.txt` (§6, _When a run fails_). The error file also lists
each step's outcome and the write's exit code.

**When a run fails:**

| Where it failed                                      | What is true                                                                          | What to do                                                                                                                                                                                                                                                            |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Before the write (checks, download, snapshot)        | Nothing written. This run's pending file, if it uploaded one, is deleted.             | Fix the cause, run again.                                                                                                                                                                                                                                             |
| Refused: `pre-restore-pending.tar.gz` already exists | Nothing written. The pending file is kept: it may be an earlier run's undo point.     | Investigate that run first (exit-4 row). Never delete it before checking.                                                                                                                                                                                             |
| The write, exit 1–3                                  | Nothing written. The pending file is deleted.                                         | Read `error-<tenant-id>.txt`.                                                                                                                                                                                                                                         |
| The write, exit 4, or the run cancelled during it    | The write may have committed. The pending file is kept.                               | Look for the `tenant_restored` audit row with this run id, `actor_user_id IS NULL` only (§6.1). Committed: save the undo point by hand (below), and also copy the pending removed-access list to `restored/` by hand (below). Not committed: delete the pending file. |
| Saving the undo point, after a commit                | Restore committed. The pending file is kept: it is the undo point.                    | Save the undo point by hand (below).                                                                                                                                                                                                                                  |
| Copying the removed-access list, after a commit      | Restore committed, undo point saved. The list is still under `pending/`.              | Copy it to `restored/` by hand (below), before the pending list's 28 days run out. The error message names both blobs.                                                                                                                                                |
| Restoring the files, after a commit                  | Restore committed, undo point saved, new preview stored. Some files are missing live. | Upload the missing files by hand (path list: `files-<tenant-id>.txt` in `restore-errors`). Do not rerun: a rerun's snapshot replaces the undo point.                                                                                                                  |
| The check after the restore                          | Restore committed, undo point saved, new preview stored.                              | See below.                                                                                                                                                                                                                                                            |

**"N restore table(s) still differ from the backup."** Expected when the
preview listed users deleted since the backup: their rows are deleted or
unlinked by each foreign key's `ON DELETE` rule (N68 decision 8). The same
goes for rows pointing at a row that no longer exists (a distance whose stage
is gone gets `stage_id` null). Otherwise, open the new preview and compare.

**Saving the undo point by hand** (same connection string as §4c):

```
az storage blob copy start --connection-string "$BLOB_CONN_STR" \
  --source-container db-snapshots --source-blob pre-restore-pending.tar.gz \
  --destination-container db-snapshots --destination-blob pre-restore.tar.gz
# Expect "success" and the run id of the restore:
az storage blob show --connection-string "$BLOB_CONN_STR" \
  --container-name db-snapshots --name pre-restore.tar.gz \
  --query "[properties.copy.status, metadata.runid]" -o tsv
az storage blob delete --connection-string "$BLOB_CONN_STR" \
  --container-name db-snapshots --name pre-restore-pending.tar.gz
```

**Copying the removed-access list by hand** (same connection string). The run
ids are in the error message: the preview's run id and attempt, and this
restore's run id. Do not delete the pending list afterwards: the lifecycle
rule does.

```
az storage blob copy start --connection-string "$BLOB_CONN_STR" \
  --source-container restore-removed-access \
  --source-blob "pending/<tenant-id>-<preview-run-id>-<attempt>.json" \
  --destination-container restore-removed-access \
  --destination-blob "restored/<tenant-id>-<restore-run-id>.json"
# Expect "success":
az storage blob show --connection-string "$BLOB_CONN_STR" \
  --container-name restore-removed-access \
  --name "restored/<tenant-id>-<restore-run-id>.json" \
  --query properties.copy.status -o tsv
```

**What a dry run tests, and what it does not.** It tests every check, the
`--if-match` download, the local restore and the whole transaction. It does
not test the snapshot, its upload, the copy to `pre-restore.tar.gz` with its
metadata, or the diff afterwards: those are skipped. The copy's metadata is
tested by hand once, with a throwaway blob:

```
echo test > copytest.txt
az storage blob upload --connection-string "$BLOB_CONN_STR" \
  --container-name db-snapshots --name n68d-copytest-src.txt --file copytest.txt \
  --metadata runid=123 capturedat=2026-12-18T00:00:00Z
ETAG="$(az storage blob show --connection-string "$BLOB_CONN_STR" \
  --container-name db-snapshots --name n68d-copytest-src.txt --query properties.etag -o tsv)"
az storage blob copy start --connection-string "$BLOB_CONN_STR" \
  --source-container db-snapshots --source-blob n68d-copytest-src.txt \
  --source-if-match "$ETAG" \
  --destination-container db-snapshots --destination-blob n68d-copytest-dst.txt
# Expect runid 123 and capturedat, as on the source:
az storage blob metadata show --connection-string "$BLOB_CONN_STR" \
  --container-name db-snapshots --name n68d-copytest-dst.txt
az storage blob delete --connection-string "$BLOB_CONN_STR" \
  --container-name db-snapshots --name n68d-copytest-src.txt
az storage blob delete --connection-string "$BLOB_CONN_STR" \
  --container-name db-snapshots --name n68d-copytest-dst.txt
rm copytest.txt
```

**Not needed in the environment:** `PROD_BLOB_CONNECTION_STRING`,
`PROD_DB_URL`, `PROD_SUPABASE_URL` and `PROD_SUPABASE_SERVICE_ROLE_KEY`. A job
in an environment also gets the repository's secrets, and these already exist
there (the weekly backup and the preview use them). Do not copy them into
`tenant-restore`: two copies of one key drift apart when one is rotated.
`PROD_DB_URL` is used for the read-only checks, the snapshot, the files step
and the diff; only `RESTORE_DB_URL` writes.

**Setup, by hand (not in the repo):**

- [x] GitHub environment `tenant-restore`, deployment branches: `main` only
      (2026-12-21).
- [x] Required reviewers as on `production`: `fridisbredis` and
      `eduardoOlguin`, one approval, "Prevent self-review" off (2026-12-21).
- [x] Environment secret `RESTORE_DB_URL`: the prod database URL as the
      `postgres` role (N68 decision 12), direct connection or session-mode
      pooler, not transaction mode. Set 2026-12-21: session pooler, port
      5432, tested to connect as `postgres`.
- [x] Azure lifecycle rule `expire-pre-restore-28-days` on the snapshot
      storage account (2026-12-21): prefixes `db-snapshots/pre-restore.` and
      `db-snapshots/pre-restore-pending.`, delete 28 days after last
      modification. Not the bare `pre-restore`: it also matches manual dumps
      named `pre-restore-<date>_...` (§4). It sits next to the older rule
      `expire-db-snapshots-90-days` (all of `db-snapshots/`, 90 days), which
      must stay. `az storage account management-policy create` replaces the
      whole policy, so any change must include every rule (this one,
      `expire-db-snapshots-90-days`, `expire-restore-errors-28-days` and,
      since N95, `expire-removed-access-28-days`).
- [x] Azure lifecycle rule `expire-restore-errors-28-days` on the same
      storage account (2026-12-22, B55): prefix `restore-errors/` (the whole
      container, so both `error-<tenant-id>.txt` and `files-<tenant-id>.txt`),
      delete 28 days after last modification. The files can quote backup rows
      with personal data, including people the GDPR job has since
      anonymised. 28 days matches the backup slot rotation. Azure runs the
      rules about once a day, so a file may live a day longer.
- [x] Azure lifecycle rule `expire-removed-access-28-days` on the same
      storage account (N95, 2026-12-23), **before the N95 merge**, or the first lists
      outlive their 28 days: prefix `restore-removed-access/` (the whole container,
      `pending/` and `restored/`), delete 28 days after last modification.
      The lists hold personal data (§6, _The removed-access list_). Add it
      to the policy that is there, so the other three rules stay:

      ```
      RG="$(az storage account show --name sportsevtmgrprodsnaps --query resourceGroup -o tsv)"
      az storage account management-policy show --account-name sportsevtmgrprodsnaps \
        --resource-group "$RG" --query policy > policy.json
      jq '.rules += [{"name": "expire-removed-access-28-days", "enabled": true,
        "type": "Lifecycle", "definition": {
          "filters": {"blobTypes": ["blockBlob"], "prefixMatch": ["restore-removed-access/"]},
          "actions": {"baseBlob": {"delete": {"daysAfterModificationGreaterThan": 28}}}}}]' \
        policy.json > policy-new.json
      jq -r '.rules[].name' policy-new.json   # expect all four names
      az storage account management-policy create --account-name sportsevtmgrprodsnaps \
        --resource-group "$RG" --policy @policy-new.json
      az storage account management-policy show --account-name sportsevtmgrprodsnaps \
        --resource-group "$RG" --query "policy.rules[].name" -o tsv   # four names again
      ```

- [x] Blob versioning and soft delete off on the same storage account (N95,
      checked 2026-12-23: both off),
      before the N95 merge. With either on, a list the lifecycle rule
      deletes survives as an old version or a soft-deleted blob, with its
      names and phone numbers, past the 28 days. Check:

      ```
      az storage account blob-service-properties show --account-name sportsevtmgrprodsnaps         --resource-group "$RG"         --query "{versioning: isVersioningEnabled, softDelete: deleteRetentionPolicy.enabled}"
      # expect both false (or null)
      ```

      If either is on, stop and decide before the merge: turning it off
      changes every container on the account, the dumps included.

- [ ] The copy-metadata test above.
- [ ] N68a (`tenant_restored` audit action) in prod before the first run,
      dry runs included: the audit insert comes before the dry-run rollback.
      Without it the run fails and rolls back (exit 3).

## 7. Known gaps

- **Coverage ends at ~28 days.** Anything older is unrecoverable.
- **No PITR.** Granularity is one backup per day within the first week, and one
  per week beyond it. A loss at 23:00 costs a full day of writes, not a few
  minutes — and reaching back three weeks costs up to seven days.
- **A failed weekly job is caught only by the freshness alert (§4c).** It
  fires about a day after a missed Sunday, not when the run fails. It was
  added after the runs on 2026-11-08 and 2026-11-15 both failed (an unpinned
  CLI version, since pinned) and nobody noticed until the Del 6 step A
  rehearsal on 2026-11-16 found two of four slots missing. It covers only
  the weekly slots. Supabase's daily backups are still unmonitored (see the
  last item).
- **Storage files are not in Supabase's own backups** — only in ours, and
  only from ISO week 44 onward. A Supabase scheduled backup (§4) contains the
  `storage.objects` metadata rows, never the files; restoring from the
  dashboard therefore leaves dangling references whatever else is true. The
  weekly slot job now downloads every bucket into the same archive as the SQL
  (§4b), so a slot from week 44 on is a complete recovery point. **Slot 3 from
  week 43 is not** — it predates the change. Within Supabase's 7-day window
  the files are simply not covered by any automatic backup, which is the
  remaining hole: close it by taking a weekly slot manually
  (`workflow_dispatch`) before anything risky, or accept that logos and
  avatars are re-uploadable by the people who own them. That tolerance ends
  if participant photos or documents are ever added.
- **One restore path has never been exercised: the Supabase dashboard restore
  (§4)** — and it is the one a normal data loss would actually use. The other
  two have been: the snapshot path (§5) in `rollback-rehearsal.md` Del 5
  (2026-09-07), and a weekly slot (§4b) in Del 6 (2026-10-19), which found and
  fixed a bug that made `restore-prod-db.sh` fail outright. The dashboard
  restore cannot be rehearsed without overwriting prod, so the realistic
  substitute is the read-through done on 2026-10-19: confirm the backup list,
  know which one you would pick, and know what picking it costs.
- **Nothing alerts on a failed backup.** Supabase does not notify on one, and
  the health page cannot see them (§3). A silent run of failures would only be
  discovered when a restore is attempted.
