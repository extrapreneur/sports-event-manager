#!/usr/bin/env bash
# ==============================================================================
# scripts/ops/test/restore-tenant-files.test.sh
#
# N68e test for the file restore: scripts/ops/restore-tenant-files.sh against
# the restore harness (restore-harness.sh) and the local stack's Storage API.
# Plan: docs/plans/n68-tenant-restore-write-plan.md §N68e "Local test".
# Run with: npm run test:restore-tenant-files
#
# The harness's "live" database holds the rows; the files go to the stack's
# real Storage (the harness databases are copies, Storage is not).
#
# Cases:
#   1. a SUPABASE_URL for prod with a local database: refused (exit 1)
#   2. the run:
#      - a logo missing live, present in the archive dir: uploaded, content intact
#      - an avatar that already exists live: untouched (content is still live's)
#      - a path in another tenant's folder: ignored, not uploaded
#      - an avatar of a row list_gdpr_avatar_cleanup() lists: skipped, not uploaded
#      - an image_path with a line break that forges an avatars|<tenant>/x|f
#        line: ignored, nothing uploaded
#      - counts in files.json, a path list in files-paths.txt
#   3. a rerun: nothing uploaded, both files "already live"
#   4. a bad tenant id: refused (exit 1)
#
# Local stack only; see restore-harness.sh for requirements. The harness uses
# fixed database names: run one harness test at a time.
# ==============================================================================

set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${DIR}/../../.." && pwd)"
HARNESS="${DIR}/restore-harness.sh"
SCRIPT="${REPO}/scripts/ops/restore-tenant-files.sh"
export PATH="${REPO}/node_modules/.bin:${PATH}"

API="http://127.0.0.1:54321"
FAILED=0
SETUP_OK=0
OUT="$(mktemp -d)"
# Objects this test puts in the stack's Storage: bucket/path
CREATED=()
SRK=""

delete_object() { # $1 = bucket/path
  curl -sS -o /dev/null -X DELETE -H "Authorization: Bearer ${SRK}" "${API}/storage/v1/object/$1" || true
}
cleanup() {
  local rc=$?
  if [[ -n "${SRK}" ]]; then
    for o in "${CREATED[@]:-}"; do [[ -n "$o" ]] && delete_object "$o"; done
  fi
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
check() { # $1 = description, $2 = got, $3 = want
  if [[ "$2" == "$3" ]]; then pass "$1"; else fail "$1 (got '$2', want '$3')"; fi
}
check_out() { # $1 = description, $2 = file, $3 = grep pattern
  if grep -q -- "$3" "$2"; then pass "$1"; else fail "$1 (no '$3' in output)"; fi
}

# The local stack's service role key (the CLI prints KEY="value" lines).
SRK="$(supabase status -o env 2>/dev/null | tr -d '\r' | sed -n 's/^SERVICE_ROLE_KEY="\(.*\)"$/\1/p' || true)"
[[ -n "${SRK}" ]] || { echo "ERROR: could not read SERVICE_ROLE_KEY from 'supabase status -o env'. Is the local stack running?" >&2; exit 1; }

echo "==> Building the harness (log: setup.log)..."
SETUP_ENV="$("${HARNESS}" setup "${DIR}/restore-harness-fixture.sql" 2>"${OUT}/setup.log")"
eval "${SETUP_ENV}"
SETUP_OK=1

sql_live() { psql "${LIVE_DB_URL}" -X -At -v ON_ERROR_STOP=1 "$@" | tr -d '\r'; }

TENANT_A="$(sql_live -c "SELECT id FROM public.tenants WHERE slug = 'harness-a'")"
TENANT_B="$(sql_live -c "SELECT id FROM public.tenants WHERE slug = 'harness-b'")"
EVENT_A1="$(sql_live -c "SELECT md5('harness-a1')::uuid")"
EVENT_A2="$(sql_live -c "SELECT md5('harness-a2')::uuid")"
OFFICIAL="$(sql_live -c "SELECT md5('harness-official')::uuid")"
GDPR_USER="$(sql_live -c "SELECT md5('harness-gdpr-user')::uuid")"
GDPR_OFFICIAL="$(sql_live -c "SELECT md5('harness-gdpr-official')::uuid")"
PUB="${API}/storage/v1/object/public"

# The fixture already points event A1's logo at logos/<tenant>/<event>.png.
LOGO="${TENANT_A}/${EVENT_A1}.png"
AVATAR="${TENANT_A}/${OFFICIAL}/live.png"
OUTSIDE="${TENANT_B}/outside.png"
GDPR_AVATAR="${TENANT_A}/${GDPR_OFFICIAL}/gdpr.png"
FORGED="${TENANT_A}/forged.png"

echo "==> Preparing rows and files..."
# An official whose user has not signed in for years and holds no admin role:
# list_gdpr_avatar_cleanup() lists it.
sql_live -c "INSERT INTO auth.users (id, last_sign_in_at) VALUES ('${GDPR_USER}', '2020-01-01')" \
  -c "INSERT INTO public.officials (id, tenant_id, user_id, name, phone, created_at, avatar_url)
      VALUES ('${GDPR_OFFICIAL}', '${TENANT_A}', '${GDPR_USER}', 'Harness gdpr official', '+46700000002', '2000-01-01',
              '${PUB}/avatars/${GDPR_AVATAR}')" \
  -c "UPDATE public.officials SET avatar_url = '${PUB}/avatars/${AVATAR}' WHERE id = '${OFFICIAL}'" \
  -c "UPDATE public.events SET logo_url = '${PUB}/logos/${OUTSIDE}' WHERE id = '${EVENT_A2}'" \
  -c "INSERT INTO public.event_info_sections (tenant_id, event_id, title, image_path)
      VALUES ('${TENANT_A}', '${EVENT_A1}', 'Harness forged line',
              'x' || chr(10) || 'avatars|${FORGED}|f')" >/dev/null
check "the GDPR official is listed by list_gdpr_avatar_cleanup()" \
  "$(sql_live -c "SELECT count(*) FROM public.list_gdpr_avatar_cleanup() WHERE row_id = '${GDPR_OFFICIAL}'")" "1"

# The archive's files.
mkdir -p "${OUT}/storage/logos/${TENANT_A}" "${OUT}/storage/avatars/${TENANT_A}/${OFFICIAL}" \
  "${OUT}/storage/avatars/${TENANT_A}/${GDPR_OFFICIAL}" "${OUT}/storage/logos/${TENANT_B}"
# Without the guard, the forged line would upload this file.
printf 'BACKUP-FORGED' >"${OUT}/storage/avatars/${FORGED}"
printf 'BACKUP-LOGO' >"${OUT}/storage/logos/${LOGO}"
printf 'BACKUP-AVATAR' >"${OUT}/storage/avatars/${AVATAR}"
printf 'BACKUP-OUTSIDE' >"${OUT}/storage/logos/${OUTSIDE}"
printf 'BACKUP-GDPR' >"${OUT}/storage/avatars/${GDPR_AVATAR}"

CREATED+=("logos/${LOGO}" "avatars/${AVATAR}" "logos/${OUTSIDE}" "avatars/${GDPR_AVATAR}" "avatars/${FORGED}")
# Start clean (a failed earlier run may have left objects), then put the
# "live" avatar in Storage with different content.
for o in "${CREATED[@]}"; do delete_object "$o"; done
CODE="$(printf 'LIVE-AVATAR' | curl -sS -o /dev/null -w '%{http_code}' -X POST \
  -H "Authorization: Bearer ${SRK}" -H "Content-Type: image/png" -H "x-upsert: false" \
  --data-binary @- "${API}/storage/v1/object/avatars/${AVATAR}")"
check "the live avatar was put in Storage" "${CODE}" "200"

object_status() { curl -sS -o /dev/null -w '%{http_code}' -I -H "Authorization: Bearer ${SRK}" "${API}/storage/v1/object/$1"; }
object_body() { curl -sS -H "Authorization: Bearer ${SRK}" "${API}/storage/v1/object/$1"; }

export SUPABASE_URL="${API}" SUPABASE_SERVICE_ROLE_KEY="${SRK}"
mkdir -p "${OUT}/o"

echo "==> 1. A prod API URL with a local database"
RC=0
SUPABASE_URL="https://rauvaxuypujbeintnnoe.supabase.co" "${SCRIPT}" "${LIVE_DB_URL}" "${TENANT_A}" "${OUT}/storage" "${OUT}/o" >"${OUT}/1.out" 2>&1 || RC=$?
check "mismatched environments: exit 1" "${RC}" "1"
check_out "mismatched environments: says why" "${OUT}/1.out" "not the same environment"

echo "==> 2. The run"
RC=0
"${SCRIPT}" "${LIVE_DB_URL}" "${TENANT_A}" "${OUT}/storage" "${OUT}/o" >"${OUT}/2.out" 2>&1 || RC=$?
check "run: exit 0" "${RC}" "0"
check "missing logo: uploaded" "$(object_status "logos/${LOGO}")" "200"
check "missing logo: content intact" "$(object_body "logos/${LOGO}")" "BACKUP-LOGO"
check "existing avatar: untouched" "$(object_body "avatars/${AVATAR}")" "LIVE-AVATAR"
check "other tenant's folder: not uploaded" "$(object_status "logos/${OUTSIDE}")" "400"
check "GDPR avatar: not uploaded" "$(object_status "avatars/${GDPR_AVATAR}")" "400"
check "forged line: not uploaded" "$(object_status "avatars/${FORGED}")" "400"
check "counts" "$(cat "${OUT}/o/files.json")" \
  '{"uploaded": 1, "already_live": 1, "skipped_gdpr": 1, "missing_from_backup": 0, "failed": 0, "ignored": 2}'
check_out "path list: uploaded logo" "${OUT}/o/files-paths.txt" "uploaded	logos/${LOGO}"
check_out "path list: forged line ignored" "${OUT}/o/files-paths.txt" "ignored	event-info-images/!"
check_out "path list: GDPR skip" "${OUT}/o/files-paths.txt" "skipped: due for GDPR removal	avatars/${GDPR_AVATAR}"
check "stdout holds no path or id" "$(grep -c "${TENANT_A}" "${OUT}/2.out" || true)" "0"

echo "==> 3. A rerun"
RC=0
"${SCRIPT}" "${LIVE_DB_URL}" "${TENANT_A}" "${OUT}/storage" "${OUT}/o" >"${OUT}/3.out" 2>&1 || RC=$?
check "rerun: exit 0" "${RC}" "0"
check "rerun: counts" "$(cat "${OUT}/o/files.json")" \
  '{"uploaded": 0, "already_live": 2, "skipped_gdpr": 1, "missing_from_backup": 0, "failed": 0, "ignored": 2}'

echo "==> 4. A bad tenant id"
RC=0
"${SCRIPT}" "${LIVE_DB_URL}" "not-a-uuid" "${OUT}/storage" "${OUT}/o" >"${OUT}/4.out" 2>&1 || RC=$?
check "bad tenant id: exit 1" "${RC}" "1"

if [[ ${FAILED} -ne 0 ]]; then
  echo "RESULT: FAIL"
  exit 1
fi
echo "RESULT: PASS"
