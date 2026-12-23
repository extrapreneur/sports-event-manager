#!/usr/bin/env bash
# ==============================================================================
# scripts/ops/test/restore-tenant.test.sh
#
# N68c test for the write: scripts/ops/restore-tenant.sh against the restore
# harness (restore-harness.sh). Changes live after the "backup", takes a
# preview with diff-tenant.sh, then runs the restore in every mode and checks
# the databases and exit codes. Plan: docs/plans/n68-tenant-restore-write-plan.md
# §N68c "Local test". Run with: npm run test:restore-tenant
#
# Cases, in run order (each one needs a fresh preview, except where noted):
#   1. a target that is neither localhost nor prod: refused (exit 1)
#   2. --dry-run: exit 0, nothing written
#   3. live changed after the preview: refused (exit 1), nothing written
#   4. an orphan in tenant B: refused (exit 1), nothing written
#   5. a lock the restore cannot get: error (exit 3), nothing written
#   6. the connection drops mid-run: commit state unknown (exit 4), "connection lost"
#   7. the real run: exit 0, then
#      - tenant A's restore tables equal the backup (fingerprints)
#      - tenant B unchanged, every tenant_id table
#      - keep-live rows unchanged, except the cascades below
#      - an announcement created after the backup: it and its sms_queue rows gone
#      - a user deleted after the backup: officials.user_id null, user_roles gone
#      - a backup distance pointing at a missing stage: stage_id null, tenant_id kept
#      - a restore table missing from the backup: tenant A's rows gone, B's kept
#      - one audit row with the right fields
#   8. a rerun with the same preview: refused (exit 1), no second audit row
#   9. a prod target without RESTORE_RUN_ID, with a non-digit one, or without
#      RESTORE_SOURCE: refused (exit 1) before connecting
#  10. RESTORE_SOURCE that is not the preview's source: refused (exit 1), nothing written
#  11. a target that cannot be reached: unexpected failure (exit 3)
#
# Local stack only; see restore-harness.sh for requirements. The harness uses
# fixed database names: run one harness test at a time.
# ==============================================================================

set -euo pipefail

# The script reads these from the environment. Clear them so a value left in
# the caller's shell can never change a case, or let case 9 reach prod.
unset RESTORE_SOURCE RESTORE_RUN_ID

DIR="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${DIR}/../../.." && pwd)"
HARNESS="${DIR}/restore-harness.sh"
RESTORE="${REPO}/scripts/ops/restore-tenant.sh"
DIFF="${REPO}/scripts/ops/diff-tenant.sh"

FAILED=0
SETUP_OK=0
LOCKER=""
OUT="$(mktemp -d)"
cleanup() {
  local rc=$?
  if [[ -n "${LOCKER}" ]]; then kill "${LOCKER}" 2>/dev/null || true; fi
  if [[ ${SETUP_OK} -eq 1 ]]; then
    "${HARNESS}" teardown >/dev/null 2>&1 || echo "WARNING: teardown failed; run ${HARNESS} teardown" >&2
  else
    if [[ -s "${OUT}/setup.log" ]]; then
      echo "Setup failed. Last lines of setup.log:" >&2
      tail -n 20 "${OUT}/setup.log" >&2
    fi
    "${HARNESS}" teardown >/dev/null 2>&1 || true
  fi
  rm -rf "${OUT}"
  if [[ ${rc} -ne 0 && ${FAILED} -eq 0 ]]; then echo "RESULT: FAIL (script error, exit ${rc})"; fi
}
trap cleanup EXIT

pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1"; FAILED=1; }
# $1 = description, $2 = got, $3 = want
check() {
  if [[ "$2" == "$3" ]]; then pass "$1"; else fail "$1 (got '$2', want '$3')"; fi
}
# $1 = description, $2 = file, $3 = grep pattern
check_out() {
  if grep -q -- "$3" "$2"; then pass "$1"; else
    fail "$1 (no '$3' in output)"
    sed 's/^/      /' "$2" | tail -n 5
  fi
}

echo "==> Building the harness (log: setup.log)..."
# Plain assignment keeps setup's exit status under set -e.
SETUP_ENV="$("${HARNESS}" setup "${DIR}/restore-harness-fixture.sql" 2>"${OUT}/setup.log")"
eval "${SETUP_ENV}"
SETUP_OK=1

sql_live() { psql "${LIVE_DB_URL}" -X -At -v ON_ERROR_STOP=1 "$@" | tr -d '\r'; }
sql_backup() { psql "${BACKUP_DB_URL}" -X -At -v ON_ERROR_STOP=1 "$@" | tr -d '\r'; }
both() { # same SQL on both databases
  psql "${BACKUP_DB_URL}" -X -q -v ON_ERROR_STOP=1 "$@" >/dev/null
  psql "${LIVE_DB_URL}" -X -q -v ON_ERROR_STOP=1 "$@" >/dev/null
}

TENANT_A="$(sql_live -c "SELECT id FROM public.tenants WHERE slug = 'harness-a'")"
TENANT_B="$(sql_live -c "SELECT id FROM public.tenants WHERE slug = 'harness-b'")"
EVENT_A1="$(sql_live -c "SELECT md5('harness-a1')::uuid")"
OFFICIAL="$(sql_live -c "SELECT md5('harness-official')::uuid")"
DEL_USER="$(sql_live -c "SELECT md5('harness-deleted-user')::uuid")"
ANN="$(sql_live -c "SELECT md5('harness-announcement')::uuid")"
DIST="$(sql_live -c "SELECT md5('harness-orphan-distance')::uuid")"
echo "Tenant A: ${TENANT_A}  Tenant B: ${TENANT_B}"

# ------------------------------------------------------------------------------
# The "backup" and live differ in these ways.
# ------------------------------------------------------------------------------
echo "==> Preparing backup and live..."

# A user with an official row and a role in tenant A, in both. Deleted in
# live later: the restore brings back rows that point at a user who is gone.
both -c "INSERT INTO auth.users (id) VALUES ('${DEL_USER}')" \
  -c "UPDATE public.officials SET user_id = '${DEL_USER}' WHERE id = '${OFFICIAL}'" \
  -c "INSERT INTO public.user_roles (user_id, tenant_id, role) VALUES ('${DEL_USER}', '${TENANT_A}', 'tenant_admin')"

# Stages, tasks and items in both (fixed ids and timestamps, so no difference),
# for the tick rows below.
both -c "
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
         (md5('harness-item-b1')::uuid, md5('harness-b')::uuid, md5('harness-b1')::uuid, md5('harness-task-b')::uuid, 'Item B1', 0, '2000-01-01', '2000-01-01')"

# Backup only, with triggers and FKs off: a distance whose stage does not
# exist. The restore copies it in; the orphan step must null stage_id ONLY
# (event_distances_stage_tenant_fkey is SET NULL (stage_id)), keeping
# tenant_id. This replaces the plan's "stage deleted after the backup" case,
# which cannot happen: the stage is restored with its distances.
psql "${BACKUP_DB_URL}" -X -q -v ON_ERROR_STOP=1 >/dev/null <<SQL
BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO public.event_distances (id, tenant_id, event_id, stage_id, label, created_at)
VALUES ('${DIST}', '${TENANT_A}', '${EVENT_A1}', md5('harness-missing-stage')::uuid, 'Orphan distance', '2000-01-01');
COMMIT;
SQL

# Restore tables the backup predates: live has them, the backup does not
# (decision 5). Ticks for both tenants in live; A's must go, B's must stay.
sql_live -c "INSERT INTO public.task_item_ticks (item_id, task_id, event_id, tenant_id, ticked_by_name, ticked_at)
  VALUES (md5('harness-item-a1')::uuid, md5('harness-task-a')::uuid, md5('harness-a1')::uuid, '${TENANT_A}', 'Tick A1', '2000-01-03'),
         (md5('harness-item-b1')::uuid, md5('harness-task-b')::uuid, md5('harness-b1')::uuid, '${TENANT_B}', 'Tick B1', '2000-01-05')" >/dev/null
sql_backup -c "DROP TABLE public.task_item_ticks" -c "DROP TABLE public.task_item_events" >/dev/null

# Live changes to tenant A after the backup.
sql_live -c "UPDATE public.events SET name = 'Changed in live' WHERE id = '${EVENT_A1}'" >/dev/null
sql_live -c "DELETE FROM public.official_events WHERE official_id = '${OFFICIAL}'" >/dev/null
# A keep-live table: the restore must not touch it.
sql_live -c "UPDATE public.sms_usage SET status = 'failed' WHERE tenant_id = '${TENANT_A}'" >/dev/null
# An announcement created after the backup, with a queued SMS (decision 2).
sql_live -c "INSERT INTO public.announcements (id, tenant_id, event_id, body, channel, published_at)
             VALUES ('${ANN}', '${TENANT_A}', '${EVENT_A1}', 'New in live', 'officials', now())" \
  -c "INSERT INTO public.sms_queue (tenant_id, announcement_id, recipient_phone)
      VALUES ('${TENANT_A}', '${ANN}', '+46700000002')" >/dev/null
# The user deleted after the backup (FKs on: live cascades as the app would).
sql_live -c "DELETE FROM auth.users WHERE id = '${DEL_USER}'" >/dev/null

# ------------------------------------------------------------------------------
# Helpers over the databases.
# ------------------------------------------------------------------------------

# Every row of every public tenant_id table for one tenant, one md5 per table.
# $1 = database url, $2 = tenant id.
tenant_rows() {
  psql "$1" -X -At -v ON_ERROR_STOP=1 <<SQL | tr -d '\r'
SELECT string_agg(format(
         'SELECT %L, md5(coalesce(string_agg(x::text, %L ORDER BY x::text), %L)) FROM public.%I x WHERE tenant_id = %L',
         c.table_name, '|', '', c.table_name, '$2'), ' UNION ALL ' ORDER BY c.table_name)
FROM information_schema.columns c
JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'
\gexec
SQL
}

# tenant-fingerprint.sql for tenant A's rows of one table. $1 = url, $2 = table.
fingerprint() {
  local ORDER
  ORDER="$(psql "$1" -X -At -v ON_ERROR_STOP=1 -c "SELECT string_agg(quote_ident(a.attname), ',' ORDER BY k.ord)
      FROM pg_index i CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
      WHERE i.indrelid = 'public.$2'::regclass AND i.indisprimary" | tr -d '\r')"
  psql "$1" -X -At -v ON_ERROR_STOP=1 -v table="$2" -v filter="tenant_id = '${TENANT_A}'" -v order_by="${ORDER}" \
    -f "${REPO}/scripts/ops/tenant-fingerprint.sql" | tr -d '\r'
}

audits() { sql_live -c "SELECT count(*) FROM public.audit_events WHERE action = 'tenant_restored'"; }
event_name() { sql_live -c "SELECT name FROM public.events WHERE id = '${EVENT_A1}'"; }
queued_sms() { sql_live -c "SELECT count(*) FROM public.sms_queue WHERE announcement_id = '${ANN}' AND tenant_id = '${TENANT_A}'"; }
# Nothing was written: the live changes are all still there, no audit row.
check_nothing_written() {
  check "$1: event name unchanged" "$(event_name)" "Changed in live"
  check "$1: queued SMS still there" "$(queued_sms)" "1"
  check "$1: no audit row" "$(audits)" "0"
}

preview() {
  rm -rf "${OUT}/p"
  # As the preview workflow runs it (N95): with a run id, so the report names
  # its removed-access list and the audit row records the run.
  DIFF_SOURCE=weekly-slot-0.tar.gz DIFF_RUN_ID=777 DIFF_RUN_ATTEMPT=1 DIFF_LIST_FILE="${OUT}/list.json"     "${DIFF}" "${BACKUP_DB_URL}" "${LIVE_DB_URL}" "${TENANT_A}" "${OUT}/p" >/dev/null 2>"${OUT}/preview.err" ||
    {
      echo "preview failed:"
      cat "${OUT}/preview.err"
      exit 1
    }
}
# $1 = output file; rest = extra arguments. Sets RC.
restore() {
  local F="$1"
  shift
  RC=0
  "${RESTORE}" "${BACKUP_DB_URL}" "${LIVE_DB_URL}" "${TENANT_A}" "${OUT}/p/report.json" "$@" >"${OUT}/${F}" 2>&1 || RC=$?
}

# Holds a SHARE lock on events from a background session until killed. Reads
# pass, so the restore's read-only prep runs and its own LOCK waits. (An
# ACCESS EXCLUSIVE lock would block the prep too: the restore would just wait.)
hold_lock() {
  psql "${LIVE_DB_URL}" -X -q -c "BEGIN; LOCK TABLE public.events IN SHARE MODE; SELECT pg_sleep(120); COMMIT;" >/dev/null 2>&1 &
  LOCKER=$!
  local I
  for I in $(seq 1 60); do
    [[ "$(sql_live -c "SELECT count(*) FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
                       WHERE c.relname = 'events' AND l.mode = 'ShareLock' AND l.granted")" == "1" ]] && return 0
    sleep 0.5
  done
  echo "could not take the test lock"
  exit 1
}
release_lock() {
  kill "${LOCKER}" 2>/dev/null || true
  sql_live -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity
               WHERE query LIKE '%pg_sleep(120)%' AND pid <> pg_backend_pid()" >/dev/null
  wait "${LOCKER}" 2>/dev/null || true
  LOCKER=""
}

B_BEFORE="$(tenant_rows "${LIVE_DB_URL}" "${TENANT_B}")"
SMS_USAGE_BEFORE="$(sql_live -c "SELECT status FROM public.sms_usage WHERE tenant_id = '${TENANT_A}'")"
preview

# ------------------------------------------------------------------------------
echo "==> 1. A target that is neither localhost nor prod"
RC=0
"${RESTORE}" "${BACKUP_DB_URL}" "postgresql://postgres:x@db.notprod.supabase.co:5432/postgres" "${TENANT_A}" \
  "${OUT}/p/report.json" >"${OUT}/1.out" 2>&1 || RC=$?
check "other target: exit 1" "${RC}" "1"
check_out "other target: says why" "${OUT}/1.out" "target-db must be localhost or the prod project"

echo "==> 2. Dry run"
restore 2.out --dry-run
check "dry run: exit 0" "${RC}" "0"
check_out "dry run: integrity check ran" "${OUT}/2.out" "Integrity check passed"
check_out "dry run: says rolled back" "${OUT}/2.out" "Dry run: every check passed"
check_nothing_written "dry run"

echo "==> 3. Live changed after the preview"
sql_live -c "UPDATE public.events SET name = 'Changed again' WHERE id = '${EVENT_A1}'" >/dev/null
restore 3.out
check "live changed: exit 1" "${RC}" "1"
check_out "live changed: says why" "${OUT}/3.out" "live changed since the preview"
check "live changed: event name unchanged" "$(event_name)" "Changed again"
check "live changed: no audit row" "$(audits)" "0"
sql_live -c "UPDATE public.events SET name = 'Changed in live' WHERE id = '${EVENT_A1}'" >/dev/null

echo "==> 4. An orphan in tenant B"
# A tenant B row pointing at tenant A's live-only announcement, which the
# restore deletes: the cascade would change tenant B, so it must refuse.
sql_live -c "INSERT INTO public.sms_queue (id, tenant_id, announcement_id, recipient_phone)
             VALUES (md5('harness-b-orphan')::uuid, '${TENANT_B}', '${ANN}', '+46700000003')" >/dev/null
preview
restore 4.out
check "orphan in B: exit 1" "${RC}" "1"
check_out "orphan in B: says why" "${OUT}/4.out" "outside the tenant would lose their parent"
check_nothing_written "orphan in B"
check "orphan in B: B's row still there" \
  "$(sql_live -c "SELECT count(*) FROM public.sms_queue WHERE id = md5('harness-b-orphan')::uuid")" "1"
sql_live -c "DELETE FROM public.sms_queue WHERE id = md5('harness-b-orphan')::uuid" >/dev/null

echo "==> 5. A lock the restore cannot get (lock_timeout)"
preview
hold_lock
restore 5.out
release_lock
check "lock timeout: exit 3" "${RC}" "3"
check_out "lock timeout: says rolled back" "${OUT}/5.out" "rolled back. Nothing was written"
check_nothing_written "lock timeout"

echo "==> 6. The connection drops mid-run"
# The restore waits on the test lock; its backend is killed while it waits.
# psql exits 2 (connection lost), the script exits 4 (commit state unknown) and
# says what to check.
# This tests that path; it cannot time a drop exactly at the COMMIT.
hold_lock
RC=0
"${RESTORE}" "${BACKUP_DB_URL}" "${LIVE_DB_URL}" "${TENANT_A}" "${OUT}/p/report.json" >"${OUT}/6.out" 2>&1 &
RESTORER=$!
KILLED=0
# Poll until the restore exits: its read-only prep takes a while before the
# LOCK, and the LOCK gives up after lock_timeout (10s).
while kill -0 "${RESTORER}" 2>/dev/null; do
  if [[ "$(sql_live -c "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity
                        WHERE wait_event_type = 'Lock' AND query LIKE '%IN SHARE ROW EXCLUSIVE MODE%'
                          AND pid <> pg_backend_pid()")" != "0" ]]; then
    KILLED=1
    break
  fi
  sleep 0.25
done
wait "${RESTORER}" || RC=$?
release_lock
check "dropped connection: the waiting backend was found and killed" "${KILLED}" "1"
check "dropped connection: exit 4" "${RC}" "4"
check_out "dropped connection: says the connection was lost" "${OUT}/6.out" "connection to the target was lost"
check_out "dropped connection: says how to check" "${OUT}/6.out" "tenant_restored row with this run id"
check_nothing_written "dropped connection"

echo "==> 7. The real run"
preview
RC=0
RESTORE_SOURCE=weekly-slot-0.tar.gz RESTORE_RUN_ID=12345 \
  "${RESTORE}" "${BACKUP_DB_URL}" "${LIVE_DB_URL}" "${TENANT_A}" "${OUT}/p/report.json" >"${OUT}/7.out" 2>&1 || RC=$?
check "real run: exit 0" "${RC}" "0"
check_out "real run: committed" "${OUT}/7.out" "Committed. The tenant is restored"
if grep -q "REFUSED\|ERROR" "${OUT}/7.out"; then fail "real run: no errors in the output"; else pass "real run: no errors in the output"; fi

for T in events event_stages official_events; do
  check "tenant A equals the backup: ${T}" "$(fingerprint "${LIVE_DB_URL}" "${T}")" "$(fingerprint "${BACKUP_DB_URL}" "${T}")"
done
check "tenant A: the event name is the backup's" "$(event_name)" "Harness event 1"
check "tenant A: the official is back on event 1" \
  "$(sql_live -c "SELECT count(*) FROM public.official_events WHERE official_id = '${OFFICIAL}' AND event_id = '${EVENT_A1}'")" "1"
check "tenant B unchanged (every tenant_id table)" "$(tenant_rows "${LIVE_DB_URL}" "${TENANT_B}")" "${B_BEFORE}"
check "keep-live sms_usage unchanged" \
  "$(sql_live -c "SELECT status FROM public.sms_usage WHERE tenant_id = '${TENANT_A}'")" "${SMS_USAGE_BEFORE}"

check "announcement created after the backup: gone" \
  "$(sql_live -c "SELECT count(*) FROM public.announcements WHERE id = '${ANN}'")" "0"
check "announcement created after the backup: its sms_queue rows gone" "$(queued_sms)" "0"

check "deleted user: the official's row is back, user_id null" \
  "$(sql_live -c "SELECT coalesce(user_id::text, 'null') FROM public.officials WHERE id = '${OFFICIAL}'")" "null"
check "deleted user: the user_roles row is gone" \
  "$(sql_live -c "SELECT count(*) FROM public.user_roles WHERE user_id = '${DEL_USER}'")" "0"

check "distance with a missing stage: stage_id null, tenant_id kept" \
  "$(sql_live -c "SELECT concat_ws('|', coalesce(stage_id::text, 'null'), tenant_id) FROM public.event_distances WHERE id = '${DIST}'")" \
  "null|${TENANT_A}"

check "table missing from the backup: tenant A's ticks gone" \
  "$(sql_live -c "SELECT count(*) FROM public.task_item_ticks WHERE tenant_id = '${TENANT_A}'")" "0"
check "table missing from the backup: tenant B's tick kept" \
  "$(sql_live -c "SELECT count(*) FROM public.task_item_ticks WHERE tenant_id = '${TENANT_B}'")" "1"

check "audit: one tenant_restored row" "$(audits)" "1"
check "audit: the row's fields" \
  "$(sql_live -c "SELECT concat_ws('|', actor_user_id IS NULL, actor_role, tenant_id = '${TENANT_A}', target_type,
       target_id = '${TENANT_A}', detail ->> 'source', detail ->> 'run_id', (detail ->> 'preview_generated_at') IS NOT NULL,
       detail ->> 'preview_run_id')
     FROM public.audit_events WHERE action = 'tenant_restored'")" \
  "t|system_admin|t|tenant|t|weekly-slot-0.tar.gz|12345|t|777"

echo "==> 8. A rerun with the same preview"
restore 8.out
check "rerun: exit 1 (live changed since the preview: the restore itself)" "${RC}" "1"
check_out "rerun: says why" "${OUT}/8.out" "live changed since the preview"
check "rerun: still one audit row" "$(audits)" "1"

echo "==> 9. A prod target without the workflow's RESTORE_RUN_ID / RESTORE_SOURCE"
# Refused before any connection. PROD_URL is the real prod host (the script's
# PROD_REF) with a bogus password: the guard must stop the run before it connects.
PROD_REF="$(grep -m1 '^PROD_REF=' "${RESTORE}" | cut -d'"' -f2)"
PROD_URL="postgresql://postgres:x@db.${PROD_REF}.supabase.co:5432/postgres"
RC=0
RESTORE_SOURCE=weekly-slot-0.tar.gz "${RESTORE}" "${BACKUP_DB_URL}" "${PROD_URL}" "${TENANT_A}" "${OUT}/p/report.json" >"${OUT}/9.out" 2>&1 || RC=$?
check "prod without run id: exit 1" "${RC}" "1"
check_out "prod without run id: says why" "${OUT}/9.out" "REFUSED: a restore on prod needs RESTORE_RUN_ID"
RC=0
RESTORE_RUN_ID=123 "${RESTORE}" "${BACKUP_DB_URL}" "${PROD_URL}" "${TENANT_A}" "${OUT}/p/report.json" >"${OUT}/9b.out" 2>&1 || RC=$?
check "prod without source: exit 1" "${RC}" "1"
check_out "prod without source: says why" "${OUT}/9b.out" "REFUSED: a restore on prod needs RESTORE_SOURCE"
RC=0
RESTORE_RUN_ID=abc RESTORE_SOURCE=weekly-slot-0.tar.gz "${RESTORE}" "${BACKUP_DB_URL}" "${PROD_URL}" "${TENANT_A}" "${OUT}/p/report.json" >"${OUT}/9c.out" 2>&1 || RC=$?
check "prod with non-digit run id: exit 1" "${RC}" "1"
check_out "prod with non-digit run id: says why" "${OUT}/9c.out" "REFUSED: a restore on prod needs RESTORE_RUN_ID"

echo "==> 10. RESTORE_SOURCE that is not the preview's source"
preview
RC=0
RESTORE_SOURCE=other-archive.tar.gz RESTORE_RUN_ID=12346   "${RESTORE}" "${BACKUP_DB_URL}" "${LIVE_DB_URL}" "${TENANT_A}" "${OUT}/p/report.json" >"${OUT}/10.out" 2>&1 || RC=$?
check "source mismatch: exit 1" "${RC}" "1"
check_out "source mismatch: says why" "${OUT}/10.out" "RESTORE_SOURCE does not match the preview's source"
check "source mismatch: still one audit row (the real run's)" "$(audits)" "1"

echo "==> 11. A target that cannot be reached"
RC=0
"${RESTORE}" "${BACKUP_DB_URL}" "postgresql://postgres:x@127.0.0.1:1/postgres" "${TENANT_A}"   "${OUT}/p/report.json" >"${OUT}/11.out" 2>&1 || RC=$?
check "unreachable target: exit 3" "${RC}" "3"
check_out "unreachable target: says unexpected failure" "${OUT}/11.out" "unexpected failure, nothing was written"

if [[ ${FAILED} -ne 0 ]]; then
  echo "RESULT: FAIL"
  exit 1
fi
echo "RESULT: PASS"
