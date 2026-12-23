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
check "no DIFF_RUN_ID: the report is marked made_by_restore, with no preview_run_id" \
  "(r ->> 'made_by_restore')::boolean AND NOT r ? 'preview_run_id'"

echo "==> The list of what the restore removes (N95)..."
# More live changes, made after the checks above so their counts stay as they
# are. Rows with a user_id get the user in both databases.
NEW_OFF_USER="$(sql_live -c "SELECT md5('n95-new-official-user')::uuid")"
SAME_ROLE_USER="$(sql_live -c "SELECT md5('n95-same-role-user')::uuid")"
# A backslash, a single and a double quote: the list must stay valid JSON.
ODD_NAME='N95 O'"'"'Brien \ "q"'
for URL in "${BACKUP_DB_URL}" "${LIVE_DB_URL}"; do
  psql "${URL}" -X -q -v ON_ERROR_STOP=1 \
    -c "INSERT INTO auth.users (id) VALUES ('${NEW_OFF_USER}'), ('${SAME_ROLE_USER}')" \
    -c "INSERT INTO public.official_events (official_id, event_id, tenant_id, created_at)
        VALUES (md5('harness-official')::uuid, md5('harness-a2')::uuid, '${TENANT_A}', '2000-01-01')" \
    -c "INSERT INTO public.assignments (id, tenant_id, event_id, official_id, slot_index, status,
                                        timeslot_start, timeslot_end, created_at)
        VALUES (md5('n95-moved-shift')::uuid, '${TENANT_A}', '${EVENT_A1}', md5('harness-official')::uuid, 0,
                'available', '2000-01-05 10:00', '2000-01-05 11:00', '2000-01-01')"
done
# Same user, same role, another user_roles.id: overwritten, but no loss.
psql "${BACKUP_DB_URL}" -X -q -v ON_ERROR_STOP=1 -c "INSERT INTO public.user_roles (id, user_id, tenant_id, role, created_at)
  VALUES (md5('n95-role-backup')::uuid, '${SAME_ROLE_USER}', '${TENANT_A}', 'tenant_admin', '2000-01-01')"
sql_live -c "INSERT INTO public.user_roles (id, user_id, tenant_id, role, created_at)
  VALUES (md5('n95-role-live')::uuid, '${SAME_ROLE_USER}', '${TENANT_A}', 'tenant_admin', '2000-01-01')"
# The tenant admin with only a user_roles row (case 4): its phone is in auth.users.
sql_live -c "UPDATE auth.users SET phone = '46700000099' WHERE id = '${NEW_USER}'"
# A new official (odd name) with an event, an absence and a user role.
sql_live -v name="${ODD_NAME}" <<SQL
INSERT INTO public.officials (id, tenant_id, user_id, name, phone, invite_status, created_at)
VALUES (md5('n95-new-official')::uuid, '${TENANT_A}', '${NEW_OFF_USER}', :'name', '+46700000002', 'confirmed', '2000-01-01');
INSERT INTO public.official_events (official_id, event_id, tenant_id, created_at)
VALUES (md5('n95-new-official')::uuid, '${EVENT_A1}', '${TENANT_A}', '2000-01-01');
INSERT INTO public.official_unavailability (id, tenant_id, official_id, starts_at, ends_at, created_by_role, created_at, updated_at)
VALUES (md5('n95-absence')::uuid, '${TENANT_A}', md5('n95-new-official')::uuid,
        '2000-01-05 08:00', '2000-01-05 12:00', 'official', '2000-01-01', '2000-01-01');
INSERT INTO public.user_roles (user_id, tenant_id, role) VALUES ('${NEW_OFF_USER}', '${TENANT_A}', 'official');
SQL
sql_live -q \
  -c "UPDATE public.officials SET invite_status = 'confirmed' WHERE id = md5('harness-official')::uuid" \
  -c "UPDATE public.official_events SET seen_at = '2000-01-06' WHERE official_id = md5('harness-official')::uuid AND event_id = md5('harness-a2')::uuid" \
  -c "UPDATE public.assignments SET official_id = md5('n95-new-official')::uuid WHERE id = md5('n95-moved-shift')::uuid" \
  -c "INSERT INTO public.assignments (id, tenant_id, event_id, official_id, slot_index, status, timeslot_start, timeslot_end, created_at)
      VALUES (md5('n95-new-shift')::uuid, '${TENANT_A}', '${EVENT_A1}', md5('harness-official')::uuid, 0,
              'available', '2000-01-05 12:00', '2000-01-05 13:00', '2000-01-01')" \
  -c "INSERT INTO public.participants (id, tenant_id, event_id, name, created_at)
      VALUES (md5('n95-new-part')::uuid, '${TENANT_A}', '${EVENT_A1}', 'N95 new participant', '2000-01-01')" \
  -c "INSERT INTO public.participant_stages (participant_id, stage_id, tenant_id, created_at)
      VALUES (md5('n95-new-part')::uuid, md5('harness-stage-a')::uuid, '${TENANT_A}', '2000-01-01')" \
  -c "ALTER TABLE public.participants ADD COLUMN harness_note text" \
  -c "UPDATE public.participants SET harness_note = 'set in live' WHERE id = md5('harness-part-never')::uuid"

mkdir -p "${OUT}/n95" "${OUT}/n95-rediff"
DIFF_SOURCE=weekly-slot-0.tar.gz DIFF_RUN_ID=123 DIFF_RUN_ATTEMPT=2 DIFF_LIST_FILE="${OUT}/n95/list.json" \
  "${REPO}/scripts/ops/diff-tenant.sh" "${BACKUP_DB_URL}" "${LIVE_DB_URL}" "${TENANT_A}" "${OUT}/n95" >/dev/null
# The restore's re-diff: no DIFF_RUN_ID. DIFF_LIST_FILE alone must not make a list.
DIFF_SOURCE=weekly-slot-0.tar.gz DIFF_LIST_FILE="${OUT}/n95-rediff/list.json" \
  "${REPO}/scripts/ops/diff-tenant.sh" "${BACKUP_DB_URL}" "${LIVE_DB_URL}" "${TENANT_A}" "${OUT}/n95-rediff" >/dev/null

# Checked in Postgres, like the report. The files go in on stdin as dollar-
# quoted literals: as psql -v they pass Windows' command-line length limit.
# Local test data only, never prod.
lit() { printf '$n95$%s$n95$::jsonb' "$(cat "$1")"; }
list() {
  printf 'SELECT (%s) FROM (SELECT %s AS l, %s AS r, %s AS d) s' "$1" \
    "$(lit "${OUT}/n95/list.json")" "$(lit "${OUT}/n95/report.json")" "$(lit "${OUT}/n95-rediff/report.json")" |
    psql "${BACKUP_DB_URL}" -X -At -v ON_ERROR_STOP=1 | tr -d '\r'
}
lcheck() { # $1 = description, $2 = SQL expression over l (list), r (report), d (re-diff report)
  if [[ "$(list "$2")" == "t" ]]; then pass "$1"; else fail "$1"; fi
}
# One entry of a list table, by the live row's key.
entry() { echo "(SELECT e FROM jsonb_array_elements(l -> 'tables' -> '$1') e WHERE $2)"; }
lost() { echo "(SELECT a FROM jsonb_array_elements(l -> 'access_lost') a WHERE a ->> 'user_id' = '$1')"; }

if printf 'SELECT %s IS NOT NULL' "$(lit "${OUT}/n95/list.json")" |
  psql "${BACKUP_DB_URL}" -X -At -v ON_ERROR_STOP=1 >/dev/null 2>&1; then
  pass "list: the file parses as JSON"
else
  fail "list: the file parses as JSON"
fi
lcheck "list: header fields" \
  "l ->> 'tenant_id' = '${TENANT_A}' AND l ->> 'source' = 'weekly-slot-0.tar.gz'
   AND l ->> 'preview_run_id' = '123' AND l ->> 'preview_run_attempt' = '2'
   AND l -> 'restore_run_id' = 'null'::jsonb AND l ? 'created_at'"
lcheck "list: all 7 tables are present" \
  "(SELECT count(*) FROM jsonb_object_keys(l -> 'tables')) = 7"
lcheck "report: preview_run_id and attempt, no made_by_restore" \
  "r ->> 'preview_run_id' = '123' AND r ->> 'preview_run_attempt' = '2' AND NOT r ? 'made_by_restore'"
lcheck "the list does not change the report (same as the re-diff, but for the N95 fields)" \
  "(r - 'generated_at' - 'preview_run_id' - 'preview_run_attempt') = (d - 'generated_at' - 'made_by_restore')"
if [[ ! -e "${OUT}/n95-rediff/list.json" ]]; then
  pass "re-diff: no DIFF_RUN_ID, no list"
else
  fail "re-diff: no DIFF_RUN_ID, no list"
fi
lcheck "re-diff: made_by_restore" "(d ->> 'made_by_restore')::boolean"

lcheck "tenant admin with only user_roles: missing_in_backup" \
  "$(entry user_roles "e -> 'live' ->> 'user_id' = '${NEW_USER}'") ->> 'kind' = 'missing_in_backup'"
lcheck "tenant admin with only user_roles: in access_lost, phone from auth.users, no name" \
  "$(lost "${NEW_USER}") ->> 'phone' = '46700000099' AND $(lost "${NEW_USER}") -> 'name' = 'null'::jsonb
   AND $(lost "${NEW_USER}") -> 'tables' = '[\"user_roles\"]'::jsonb"
lcheck "role change: user_roles changed, live official, backup tenant_admin" \
  "$(entry user_roles "e -> 'live' ->> 'user_id' = '${CHANGE_USER}'") ->> 'kind' = 'changed'
   AND $(entry user_roles "e -> 'live' ->> 'user_id' = '${CHANGE_USER}'") -> 'live' ->> 'role' = 'official'
   AND $(entry user_roles "e -> 'live' ->> 'user_id' = '${CHANGE_USER}'") -> 'backup' ->> 'role' = 'tenant_admin'"
lcheck "role change: in access_lost" "$(lost "${CHANGE_USER}") IS NOT NULL"
lcheck "new official: officials, official_events and official_unavailability are missing_in_backup" \
  "$(entry officials "e -> 'live' ->> 'id' = md5('n95-new-official')::uuid::text") ->> 'kind' = 'missing_in_backup'
   AND $(entry official_events "e -> 'live' ->> 'official_id' = md5('n95-new-official')::uuid::text") ->> 'kind' = 'missing_in_backup'
   AND $(entry official_unavailability "e -> 'live' ->> 'id' = md5('n95-absence')::uuid::text") ->> 'kind' = 'missing_in_backup'"
lcheck "new official: whole row saved (sms_opt_out, invite_status)" \
  "$(entry officials "e -> 'live' ->> 'id' = md5('n95-new-official')::uuid::text") -> 'live' ?& ARRAY['sms_opt_out', 'invite_status', 'created_at']"
lcheck "odd name: backslash and quotes come back unchanged, in the row and in access_lost" \
  "$(entry officials "e -> 'live' ->> 'id' = md5('n95-new-official')::uuid::text") -> 'live' ->> 'name' = \$n\$${ODD_NAME}\$n\$
   AND $(lost "${NEW_OFF_USER}") ->> 'name' = \$n\$${ODD_NAME}\$n\$
   AND $(lost "${NEW_OFF_USER}") ->> 'phone' = '+46700000002'"
lcheck "new official: access_lost lists every table they lose a row in" \
  "$(lost "${NEW_OFF_USER}") -> 'tables' = '[\"assignments\", \"official_events\", \"official_unavailability\", \"officials\", \"user_roles\"]'::jsonb"
lcheck "official in both, invite_status differs: changed, with the backup row" \
  "$(entry officials "e -> 'live' ->> 'id' = md5('harness-official')::uuid::text") ->> 'kind' = 'changed'
   AND $(entry officials "e -> 'live' ->> 'id' = md5('harness-official')::uuid::text") -> 'backup' ->> 'invite_status' = 'invited'"
lcheck "official_events differing only in seen_at: changed, but the official is not in access_lost" \
  "$(entry official_events "e -> 'live' ->> 'official_id' = md5('harness-official')::uuid::text AND e -> 'live' ->> 'event_id' = md5('harness-a2')::uuid::text") ->> 'kind' = 'changed'
   AND $(lost "${OFFICIAL_USER}") IS NULL"
lcheck "new participant and its stage: missing_in_backup" \
  "$(entry participants "e -> 'live' ->> 'id' = md5('n95-new-part')::uuid::text") ->> 'kind' = 'missing_in_backup'
   AND $(entry participant_stages "e -> 'live' ->> 'participant_id' = md5('n95-new-part')::uuid::text") ->> 'kind' = 'missing_in_backup'"
lcheck "participant linked in live only: changed, in access_lost" \
  "$(entry participants "e -> 'live' ->> 'id' = md5('harness-part-lose')::uuid::text") ->> 'kind' = 'changed'
   AND $(lost "${PART_LOSE_USER}") IS NOT NULL"
lcheck "participant linked in the backup only: not in the list" \
  "$(entry participants "e -> 'live' ->> 'id' = md5('harness-part-regain')::uuid::text") IS NULL"
lcheck "new shift for an official who stays: missing_in_backup" \
  "$(entry assignments "e -> 'live' ->> 'id' = md5('n95-new-shift')::uuid::text") ->> 'kind' = 'missing_in_backup'"
lcheck "shift moved to another official: changed, with the backup's official" \
  "$(entry assignments "e -> 'live' ->> 'id' = md5('n95-moved-shift')::uuid::text") ->> 'kind' = 'changed'
   AND $(entry assignments "e -> 'live' ->> 'id' = md5('n95-moved-shift')::uuid::text") -> 'backup' ->> 'official_id' = md5('harness-official')::uuid::text"
lcheck "column only in live, set on an otherwise equal row: changed, and the live row has it" \
  "$(entry participants "e -> 'live' ->> 'id' = md5('harness-part-never')::uuid::text") ->> 'kind' = 'changed'
   AND $(entry participants "e -> 'live' ->> 'id' = md5('harness-part-never')::uuid::text") -> 'live' ->> 'harness_note' = 'set in live'"
lcheck "same user, same role, other user_roles.id: in tables, not in access_lost" \
  "$(entry user_roles "e -> 'live' ->> 'user_id' = '${SAME_ROLE_USER}'") ->> 'kind' = 'changed'
   AND $(lost "${SAME_ROLE_USER}") IS NULL"
lcheck "access_lost is exactly lose + role_changes + event_lose + participant_event_lose" \
  "(SELECT coalesce(jsonb_agg(a ->> 'user_id' ORDER BY a ->> 'user_id'), '[]') FROM jsonb_array_elements(l -> 'access_lost') a)
   = (SELECT coalesce(jsonb_agg(u ORDER BY u), '[]') FROM (
        SELECT jsonb_array_elements_text(r -> 'access' -> 'lose') AS u
        UNION SELECT x ->> 'user_id' FROM jsonb_array_elements(r -> 'access' -> 'role_changes') x
        UNION SELECT x ->> 'user_id' FROM jsonb_array_elements(r -> 'access' -> 'event_lose') x
        UNION SELECT x ->> 'user_id' FROM jsonb_array_elements(r -> 'access' -> 'participant_event_lose') x) s)"

echo "==> A list table the backup lacks (N95)..."
# The restore empties a restore table the backup lacks, so every live row of
# the tenant is lost. Last, on purpose: it drops the table from the backup.
UNAVAIL_A="$(sql_live -c "SELECT count(*) FROM public.official_unavailability WHERE tenant_id = '${TENANT_A}'")"
psql "${BACKUP_DB_URL}" -X -q -v ON_ERROR_STOP=1 -c "DROP TABLE public.official_unavailability"
mkdir -p "${OUT}/n95-no-table"
DIFF_SOURCE=weekly-slot-0.tar.gz DIFF_RUN_ID=124 DIFF_RUN_ATTEMPT=1 DIFF_LIST_FILE="${OUT}/n95-no-table/list.json" \
  "${REPO}/scripts/ops/diff-tenant.sh" "${BACKUP_DB_URL}" "${LIVE_DB_URL}" "${TENANT_A}" "${OUT}/n95-no-table" >/dev/null
ncheck() { # $1 = description, $2 = SQL expression over l (this run's list), r (its report)
  if [[ "$(printf 'SELECT (%s) FROM (SELECT %s AS l, %s AS r) s' "$2" \
    "$(lit "${OUT}/n95-no-table/list.json")" "$(lit "${OUT}/n95-no-table/report.json")" |
    psql "${BACKUP_DB_URL}" -X -At -v ON_ERROR_STOP=1 | tr -d '\r')" == "t" ]]; then
    pass "$1"
  else
    fail "$1"
  fi
}
ncheck "table missing from the backup: in tables_new_in_live" \
  "r ->> 'tables_new_in_live' LIKE '%official_unavailability%'"
ncheck "table missing from the backup: every live row of tenant A, as missing_in_backup" \
  "${UNAVAIL_A} > 0
   AND jsonb_array_length(l -> 'tables' -> 'official_unavailability') = ${UNAVAIL_A}
   AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(l -> 'tables' -> 'official_unavailability') e
                   WHERE e ->> 'kind' <> 'missing_in_backup' OR e -> 'live' ->> 'tenant_id' <> '${TENANT_A}'
                      OR coalesce(e -> 'backup', 'null'::jsonb) <> 'null'::jsonb)"
ncheck "table missing from the backup: the whole live row is saved" \
  "$(entry official_unavailability "e -> 'live' ->> 'id' = md5('n95-absence')::uuid::text") -> 'live'
   ?& ARRAY['official_id', 'starts_at', 'ends_at', 'created_by_role']"
ncheck "table missing from the backup: its rows' owner is in access_lost, with the table" \
  "$(lost "${NEW_OFF_USER}") -> 'tables' ? 'official_unavailability'"

if [[ ${FAILED} -ne 0 ]]; then
  echo "RESULT: FAIL"
  exit 1
fi
echo "RESULT: PASS"
