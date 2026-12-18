#!/usr/bin/env bash
# ==============================================================================
# scripts/ops/test/restore-harness.test.sh
#
# N68 harness self-test. Builds the two local databases (restore-harness.sh),
# changes live, runs scripts/ops/diff-tenant.sh (the script under test, not
# modified for the harness) against them and checks its JSON report.
# Run with: npm run test:restore-harness
#
# What it proves: the harness gives two migrated databases that the restore
# scripts accept, and diff-tenant.sh sees exactly the live changes made to the
# tenant (and none made to another tenant). It also checks the N68b fields:
# source and source_etag, live fingerprints, access (user_roles,
# official_events and, since N68d, participants), claim conflicts, blocking columns and the Storage file
# check, with and without the archive's files. Local stack only; see
# restore-harness.sh for requirements.
# ==============================================================================

set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${DIR}/../../.." && pwd)"
HARNESS="${DIR}/restore-harness.sh"

FAILED=0
SETUP_OK=0
OUT="$(mktemp -d)"
cleanup() {
  local rc=$?
  if [[ ${SETUP_OK} -eq 1 ]]; then
    "${HARNESS}" teardown >/dev/null 2>&1 || echo "WARNING: teardown failed; run ${HARNESS} teardown" >&2
  else
    # Setup failed: clean any half-built DBs if possible, no warning.
    "${HARNESS}" teardown >/dev/null 2>&1 || true
  fi
  rm -rf "${OUT}"
  if [[ ${rc} -ne 0 && ${FAILED} -eq 0 ]]; then echo "RESULT: FAIL (script error, exit ${rc})"; fi
}
trap cleanup EXIT

pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1"; FAILED=1; }

# Plain assignment keeps setup's exit status under set -e (eval "$(...)" would hide it).
SETUP_ENV="$("${HARNESS}" setup "${DIR}/restore-harness-fixture.sql")"
eval "${SETUP_ENV}"
SETUP_OK=1

sql_live() { psql "${LIVE_DB_URL}" -X -At -v ON_ERROR_STOP=1 "$@"; }

# The report is checked with Postgres, not jq (diff-tenant.sh avoids jq too).
# $1 = SQL expression over the report as jsonb `r`; prints true or false.
report() {
  # SQL goes in on stdin: psql only substitutes :'report' there, not in -c.
  psql "${BACKUP_DB_URL}" -X -At -v ON_ERROR_STOP=1 -v report="$(cat "${OUT}/report.json")" \
    <<<"SELECT ($1) FROM (SELECT :'report'::jsonb AS r) s" | tr -d '\r'
}
# One table's entry in the report.
tbl() { echo "(SELECT x FROM jsonb_array_elements(r -> 'tables') x WHERE x ->> 'table' = '$1')"; }

TENANT_A="$(sql_live -c "SELECT id FROM public.tenants WHERE slug = 'harness-a'")"
TENANT_B="$(sql_live -c "SELECT id FROM public.tenants WHERE slug = 'harness-b'")"
echo "Tenant A: ${TENANT_A}  Tenant B: ${TENANT_B}"

echo "==> Changing live..."
# 1. A restore table, tenant A: change one column of one row.
sql_live -c "UPDATE public.events SET name = 'Changed in live'
             WHERE id = (SELECT id FROM public.events WHERE tenant_id = '${TENANT_A}' ORDER BY id LIMIT 1)"
# 2. Tenant B: add a row. It must not show up in A's report.
sql_live -c "INSERT INTO public.events (tenant_id, name, event_type) VALUES ('${TENANT_B}', 'B only in live', 'other')"
# 3. A keep-live table, tenant A: touch the row.
sql_live -c "UPDATE public.sms_usage SET status = 'failed' WHERE tenant_id = '${TENANT_A}'"

# 4. A user added to tenant A after the backup: loses access on restore.
NEW_USER="$(sql_live -c "SELECT md5('harness-new-user')::uuid")"
sql_live -c "INSERT INTO auth.users (id) VALUES ('${NEW_USER}')"
sql_live -c "INSERT INTO public.user_roles (user_id, tenant_id, role) VALUES ('${NEW_USER}', '${TENANT_A}', 'tenant_admin')"
# 5. A column added to live since the backup, NOT NULL without a default: the
#    restore's COPY could not fill it.
sql_live -c "ALTER TABLE public.events ADD COLUMN harness_required text NOT NULL DEFAULT 'x'" \
  -c "ALTER TABLE public.events ALTER COLUMN harness_required DROP DEFAULT"
# 6. An official's user exists in both databases (auth.users is not restored
#    from the archive, so it is added here, not in the fixture).
for URL in "${BACKUP_DB_URL}" "${LIVE_DB_URL}"; do
  psql "${URL}" -X -q -v ON_ERROR_STOP=1 \
    -c "INSERT INTO auth.users (id) VALUES (md5('harness-official-user')::uuid)" \
    -c "UPDATE public.officials SET user_id = md5('harness-official-user')::uuid WHERE id = md5('harness-official')::uuid"
done
# 6b. An official's event membership removed in live: regains the event on restore.
sql_live -c "DELETE FROM public.official_events WHERE official_id = md5('harness-official')::uuid"
OFFICIAL_USER="$(sql_live -c "SELECT md5('harness-official-user')::uuid")"
EVENT_A1="$(sql_live -c "SELECT md5('harness-a1')::uuid")"

# 7. A user with a role in the backup but none in live: regains access.
#    Another with different roles in backup and live: a role change.
REGAIN_USER="$(sql_live -c "SELECT md5('harness-regain-user')::uuid")"
CHANGE_USER="$(sql_live -c "SELECT md5('harness-change-user')::uuid")"
for URL in "${BACKUP_DB_URL}" "${LIVE_DB_URL}"; do
  psql "${URL}" -X -q -v ON_ERROR_STOP=1 \
    -c "INSERT INTO auth.users (id) VALUES ('${REGAIN_USER}'), ('${CHANGE_USER}')"
done
psql "${BACKUP_DB_URL}" -X -q -v ON_ERROR_STOP=1 \
  -c "INSERT INTO public.user_roles (user_id, tenant_id, role) VALUES
        ('${REGAIN_USER}', '${TENANT_A}', 'tenant_admin'),
        ('${CHANGE_USER}', '${TENANT_A}', 'tenant_admin')"
sql_live -c "INSERT INTO public.user_roles (user_id, tenant_id, role) VALUES ('${CHANGE_USER}', '${TENANT_A}', 'official')"

# 8. Participants read an event through participants.user_id. The same three
#    rows in both databases, only user_id differs: one linked in the backup
#    only (regains the event), one linked in live only (loses it), one never
#    linked (in neither list).
PART_REGAIN_USER="$(sql_live -c "SELECT md5('harness-part-regain-user')::uuid")"
PART_LOSE_USER="$(sql_live -c "SELECT md5('harness-part-lose-user')::uuid")"
for URL in "${BACKUP_DB_URL}" "${LIVE_DB_URL}"; do
  psql "${URL}" -X -q -v ON_ERROR_STOP=1 \
    -c "INSERT INTO auth.users (id) VALUES ('${PART_REGAIN_USER}'), ('${PART_LOSE_USER}')" \
    -c "INSERT INTO public.participants (id, tenant_id, event_id, name, created_at) VALUES
          (md5('harness-part-regain')::uuid, '${TENANT_A}', '${EVENT_A1}', 'Part regain', '2000-01-01'),
          (md5('harness-part-lose')::uuid, '${TENANT_A}', '${EVENT_A1}', 'Part lose', '2000-01-01'),
          (md5('harness-part-never')::uuid, '${TENANT_A}', '${EVENT_A1}', 'Part never', '2000-01-01')"
done
psql "${BACKUP_DB_URL}" -X -q -v ON_ERROR_STOP=1 \
  -c "UPDATE public.participants SET user_id = '${PART_REGAIN_USER}' WHERE id = md5('harness-part-regain')::uuid"
sql_live -c "UPDATE public.participants SET user_id = '${PART_LOSE_USER}' WHERE id = md5('harness-part-lose')::uuid"

# A stand-in for the archive's Storage files as restore-prod-db.sh extracts
# them (<dir>/<bucket>/<name>), holding the fixture's logo.
LOGO="$(sql_live -c "SELECT substring(logo_url from '/public/logos/(.+)$') FROM public.events
                     WHERE tenant_id = '${TENANT_A}' AND logo_url IS NOT NULL")"
mkdir -p "$(dirname "${OUT}/storage/logos/${LOGO}")"
: >"${OUT}/storage/logos/${LOGO}"

# Tick rows, so the new-in-live fingerprint is not the fingerprint of an empty
# set (a wrong filter, key or order would still match md5('')). The parents
# (stage, task, items) go into BOTH databases with fixed ids and timestamps, so
# they add no differences; only the ticks are live-only. Two ticks for tenant A
# (order matters), one for tenant B (the filter matters).
for URL in "${BACKUP_DB_URL}" "${LIVE_DB_URL}"; do
  psql "${URL}" -X -q -v ON_ERROR_STOP=1 -c "
    INSERT INTO public.event_stages (id, tenant_id, event_id, name, position, created_at)
    VALUES (md5('harness-stage-a')::uuid, md5('harness-a')::uuid, md5('harness-a1')::uuid, 'Harness stage A', 0, '2000-01-01'),
           (md5('harness-stage-b')::uuid, md5('harness-b')::uuid, md5('harness-b1')::uuid, 'Harness stage B', 0, '2000-01-01');
    INSERT INTO public.tasks (id, tenant_id, event_id, stage_id, name, deadline, created_at, updated_at)
    VALUES (md5('harness-task-a')::uuid, md5('harness-a')::uuid, md5('harness-a1')::uuid, md5('harness-stage-a')::uuid,
            'Harness task A', '2000-01-02', '2000-01-01', '2000-01-01'),
           (md5('harness-task-b')::uuid, md5('harness-b')::uuid, md5('harness-b1')::uuid, md5('harness-stage-b')::uuid,
            'Harness task B', '2000-01-02', '2000-01-01', '2000-01-01');
    INSERT INTO public.task_items (id, tenant_id, event_id, task_id, label, position, created_at, updated_at)
    VALUES (md5('harness-item-a1')::uuid, md5('harness-a')::uuid, md5('harness-a1')::uuid, md5('harness-task-a')::uuid, 'Item A1', 0, '2000-01-01', '2000-01-01'),
           (md5('harness-item-a2')::uuid, md5('harness-a')::uuid, md5('harness-a1')::uuid, md5('harness-task-a')::uuid, 'Item A2', 1, '2000-01-01', '2000-01-01'),
           (md5('harness-item-b1')::uuid, md5('harness-b')::uuid, md5('harness-b1')::uuid, md5('harness-task-b')::uuid, 'Item B1', 0, '2000-01-01', '2000-01-01')"
done
sql_live -c "INSERT INTO public.task_item_ticks (item_id, task_id, event_id, tenant_id, ticked_by_name, ticked_at)
  VALUES (md5('harness-item-a1')::uuid, md5('harness-task-a')::uuid, md5('harness-a1')::uuid, '${TENANT_A}', 'Tick A1', '2000-01-03'),
         (md5('harness-item-a2')::uuid, md5('harness-task-a')::uuid, md5('harness-a1')::uuid, '${TENANT_A}', 'Tick A2', '2000-01-04'),
         (md5('harness-item-b1')::uuid, md5('harness-task-b')::uuid, md5('harness-b1')::uuid, '${TENANT_B}', 'Tick B1', '2000-01-05')"

# Restore tables the backup predates, as prod's slots predate N86's tables:
# live has them, the backup does not. Nothing references either table.
# task_item_ticks is a restore table (gets a fingerprint); task_item_events is
# keep-live (listed as new in live, but gets no fingerprint).
psql "${BACKUP_DB_URL}" -X -q -v ON_ERROR_STOP=1 -c "DROP TABLE public.task_item_ticks" -c "DROP TABLE public.task_item_events"

echo "==> Running diff-tenant.sh..."
# No Windows workaround here: diff-tenant.sh handles Windows psql itself
# (N68b), and this run proves it.
DIFF_SOURCE=weekly-slot-0.tar.gz DIFF_SOURCE_ETAG=0x8DEHARNESS DIFF_STORAGE_DIR="${OUT}/storage" \
  "${REPO}/scripts/ops/diff-tenant.sh" "${BACKUP_DB_URL}" "${LIVE_DB_URL}" "${TENANT_A}" "${OUT}" >/dev/null

# The same diff for an archive without Storage files: DIFF_STORAGE_DIR unset.
mkdir -p "${OUT}/nofiles"
DIFF_SOURCE=weekly-slot-0.tar.gz \
  "${REPO}/scripts/ops/diff-tenant.sh" "${BACKUP_DB_URL}" "${LIVE_DB_URL}" "${TENANT_A}" "${OUT}/nofiles" >/dev/null

# live's events fingerprint, computed directly, to compare with the report's.
FP_EVENTS="$(sql_live -v table=events -v filter="tenant_id = '${TENANT_A}'" -v order_by='"id"' \
  -f "${REPO}/scripts/ops/tenant-fingerprint.sql")"

FP_TICKS="$(sql_live -v table=task_item_ticks -v filter="tenant_id = '${TENANT_A}'" \
  -v order_by="$(sql_live -c "SELECT string_agg(quote_ident(a.attname), ',' ORDER BY k.ord)
      FROM pg_index i CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
      WHERE i.indrelid = 'public.task_item_ticks'::regclass AND i.indisprimary")" \
  -f "${REPO}/scripts/ops/tenant-fingerprint.sql")"

check() { # $1 = description, $2 = SQL expression, $3 = table to show on failure
  if [[ "$(report "$2")" == "t" ]]; then
    pass "$1"
    return
  fi
  fail "$1"
  if [[ -n "${3:-}" ]]; then echo "      report entry: $(report "($(tbl "$3"))::text")"; fi
}

check "events: would_change is 1" "$(tbl events) ->> 'would_change' = '1'" events
check "events: changed_columns is exactly {name: 1}" "$(tbl events) -> 'changed_columns' = '{\"name\": 1}'::jsonb" events
check "events: not a keep-live table" "($(tbl events) ->> 'keep_live')::boolean = false"
check "events: tenant B's extra row is not counted (live_rows = backup_rows = 2)" \
  "$(tbl events) ->> 'live_rows' = '2' AND $(tbl events) ->> 'backup_rows' = '2'"
check "events: nothing added or removed" \
  "$(tbl events) ->> 'would_add' = '0' AND $(tbl events) ->> 'would_remove' = '0'"
check "sms_usage: keep_live is true" "($(tbl sms_usage) ->> 'keep_live')::boolean = true"
check "sms_usage: change is reported (would_change 1, status)" \
  "$(tbl sms_usage) ->> 'would_change' = '1' AND $(tbl sms_usage) -> 'changed_columns' ? 'status'"
check "no table but user_roles and official_events would add or remove rows" \
  "NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r -> 'tables') x
               WHERE x ->> 'table' NOT IN ('user_roles', 'official_events')
                 AND ((x ->> 'would_add')::int > 0 OR (x ->> 'would_remove')::int > 0))"
check "tenant is in live" "(r ->> 'tenant_in_live')::boolean"
check "tenants: keep-live (N68 decision 10)" "($(tbl tenants) ->> 'keep_live')::boolean = true" tenants

echo "==> New fields (N68b)..."
check "source is the blob name" "r ->> 'source' = 'weekly-slot-0.tar.gz'"
check "source_etag is passed through" "r ->> 'source_etag' = '0x8DEHARNESS'"
check "events: live_fingerprint equals tenant-fingerprint.sql on live" \
  "$(tbl events) ->> 'live_fingerprint' = '${FP_EVENTS}'" events
check "every restore table has a live_fingerprint" \
  "NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r -> 'tables') x
               WHERE NOT (x ->> 'keep_live')::boolean
                 AND NOT coalesce((x ->> 'missing_in_live')::boolean, false)
                 AND coalesce(x ->> 'live_fingerprint', '') !~ '^[0-9a-f]{32}$')"
check "task_item_ticks (dropped from the backup) is new in live" \
  "' ' || (r ->> 'tables_new_in_live') || ' ' LIKE '% task_item_ticks %'"
check "new in live: task_item_ticks has a fingerprint equal to tenant-fingerprint.sql on live" \
  "r -> 'new_in_live_fingerprints' ->> 'task_item_ticks' = '${FP_TICKS}'"
check "new in live: the task_item_ticks fingerprint is not that of an empty set"   "r -> 'new_in_live_fingerprints' ->> 'task_item_ticks' <> 'd41d8cd98f00b204e9800998ecf8427e'"
check "keep-live task_item_events (dropped from the backup) is new in live"   "' ' || (r ->> 'tables_new_in_live') || ' ' LIKE '% task_item_events %'"
check "new in live: a keep-live table gets no fingerprint"   "NOT (r -> 'new_in_live_fingerprints' ? 'task_item_events')"
check "keep-live tables have no live_fingerprint" \
  "NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r -> 'tables') x
               WHERE (x ->> 'keep_live')::boolean AND x ? 'live_fingerprint')"
# The participant users are here too: linking a participant writes a
# 'participant' user_roles row (trigger, migration 20261106120000). Compared as
# sets, since the list is ordered by user id.
check "access: the user added in live, and the participant linked only in live, lose access" \
  "r -> 'access' -> 'lose' @> '[\"${NEW_USER}\", \"${PART_LOSE_USER}\"]'::jsonb
   AND r -> 'access' -> 'lose' <@ '[\"${NEW_USER}\", \"${PART_LOSE_USER}\"]'::jsonb"
check "access: the user with a role only in the backup, and the participant linked only there, regain access" \
  "r -> 'access' -> 'regain' @> '[\"${REGAIN_USER}\", \"${PART_REGAIN_USER}\"]'::jsonb
   AND r -> 'access' -> 'regain' <@ '[\"${REGAIN_USER}\", \"${PART_REGAIN_USER}\"]'::jsonb"
check "access: the user with other roles in live is a role change, with both role lists" \
  "r -> 'access' -> 'role_changes' = '[{\"user_id\": \"${CHANGE_USER}\", \"backup_roles\": [\"tenant_admin\"], \"live_roles\": [\"official\"]}]'::jsonb"
check "access: the official's removed membership is in event_regain, nothing in event_lose" \
  "r -> 'access' -> 'event_regain' = '[{\"user_id\": \"${OFFICIAL_USER}\", \"event_id\": \"${EVENT_A1}\"}]'::jsonb
   AND r -> 'access' -> 'event_lose' = '[]'::jsonb"
check "access: the participant linked only in the backup is in participant_event_regain" \
  "r -> 'access' -> 'participant_event_regain' = '[{\"user_id\": \"${PART_REGAIN_USER}\", \"event_id\": \"${EVENT_A1}\"}]'::jsonb"
check "access: the participant linked only in live is in participant_event_lose" \
  "r -> 'access' -> 'participant_event_lose' = '[{\"user_id\": \"${PART_LOSE_USER}\", \"event_id\": \"${EVENT_A1}\"}]'::jsonb"
check "access: participants stay out of event_regain / event_lose (officials only)" \
  "NOT (r -> 'access' -> 'event_regain') @> '[{\"user_id\": \"${PART_REGAIN_USER}\"}]'::jsonb
   AND NOT (r -> 'access' -> 'event_lose') @> '[{\"user_id\": \"${PART_LOSE_USER}\"}]'::jsonb"
if grep -qF "participants: 1 regain an event, 1 lose an event" "${OUT}/report.md"; then
  pass "report.md: the Access line counts the participants who regain and lose an event"
else
  fail "report.md: the Access line counts the participants who regain and lose an event"
fi
check "participants: would_change is 2 (the never-linked participant is unchanged)" \
  "$(tbl participants) ->> 'would_change' = '2'" participants
check "official_events: would_add is 1" "$(tbl official_events) ->> 'would_add' = '1'" official_events
check "user_roles: would_add is 3 (regain user, change user's backup role, backup-only participant) and would_remove is 3 (new user, change user's live role, live-only participant)" \
  "$(tbl user_roles) ->> 'would_add' = '3' AND $(tbl user_roles) ->> 'would_remove' = '3'" user_roles
check "claim_conflicts_returning is 0" "r -> 'claim_conflicts_returning' = '0'::jsonb"
check "blocking: exactly events.harness_required" \
  "r -> 'blocking' = '[{\"table\": \"events\", \"columns\": \"harness_required\"}]'::jsonb"
check "files: the logo is referenced, missing live, present in the archive" \
  "r -> 'files' = '[{\"bucket\": \"logos\", \"referenced\": 1, \"missing_live\": 1, \"missing_from_archive\": 0}]'::jsonb
   AND (r ->> 'archive_has_files')::boolean"

echo "==> Without the archive's files (DIFF_STORAGE_DIR unset)..."
cp "${OUT}/nofiles/report.json" "${OUT}/report.json"
check "no archive files: archive_has_files is false" "NOT (r ->> 'archive_has_files')::boolean"
check "no archive files: missing_from_archive is JSON null" \
  "r -> 'files' -> 0 -> 'missing_from_archive' = 'null'::jsonb"
check "no archive files: the same logo is still referenced and missing live" \
  "r -> 'files' -> 0 ->> 'referenced' = '1' AND r -> 'files' -> 0 ->> 'missing_live' = '1'"

if [[ ${FAILED} -ne 0 ]]; then
  echo "RESULT: FAIL"
  exit 1
fi
echo "RESULT: PASS"
