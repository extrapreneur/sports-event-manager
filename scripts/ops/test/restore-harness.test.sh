#!/usr/bin/env bash
# ==============================================================================
# scripts/ops/test/restore-harness.test.sh
#
# N68 harness self-test. Builds the two local databases (restore-harness.sh),
# changes live, runs the unchanged scripts/ops/diff-tenant.sh against them and
# checks its JSON report. Run with: npm run test:restore-harness
#
# What it proves: the harness gives two migrated databases that the restore
# scripts accept, and diff-tenant.sh sees exactly the live changes made to the
# tenant (and none made to another tenant). Local stack only; see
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

echo "==> Running diff-tenant.sh (unchanged)..."
# Windows only. diff-tenant.sh was written for Linux/macOS and two things in
# Windows psql break it: it cannot read the /tmp paths \copy uses (a Windows-
# style TMPDIR makes mktemp hand out paths it can read), and it ends every
# output line with CRLF when piped (a wrapper first on PATH strips the CR).
if [[ -n "${MSYSTEM:-}" ]]; then
  export TMPDIR="$(cygpath -m "${LOCALAPPDATA}/Temp")"
  mkdir -p "${OUT}/bin"
  cat >"${OUT}/bin/psql" <<SHIM
#!/usr/bin/env bash
set -o pipefail
"$(command -v psql)" "\$@" | tr -d '\r'
SHIM
  chmod +x "${OUT}/bin/psql"
  export PATH="${OUT}/bin:${PATH}"
fi
"${REPO}/scripts/ops/diff-tenant.sh" "${BACKUP_DB_URL}" "${LIVE_DB_URL}" "${TENANT_A}" "${OUT}" >/dev/null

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
check "no table would add or remove rows" \
  "NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r -> 'tables') x
               WHERE (x ->> 'would_add')::int > 0 OR (x ->> 'would_remove')::int > 0)"
check "tenant is in live" "(r ->> 'tenant_in_live')::boolean"

if [[ ${FAILED} -ne 0 ]]; then
  echo "RESULT: FAIL"
  exit 1
fi
echo "RESULT: PASS"
