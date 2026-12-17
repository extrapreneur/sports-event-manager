#!/usr/bin/env bash
# ==============================================================================
# scripts/ops/test/restore-harness.sh
#
# N68 test harness: two local, fully migrated databases to run the restore
# scripts against, without touching any real environment.
#
#   restore_harness_backup   stands in for the restored backup
#   restore_harness_live     stands in for live prod
#
# Both live inside the local Supabase stack (127.0.0.1:54322), next to the
# `postgres` database. Local only: the host is fixed below, nothing here reads
# a URL from the environment.
#
# USAGE:
#   scripts/ops/test/restore-harness.sh setup [fixture.sql]
#   scripts/ops/test/restore-harness.sh teardown
#
#   eval "$(scripts/ops/test/restore-harness.sh setup)"   # sets the two URLs
#   ... run diff-tenant.sh / the N68c write script against them ...
#   scripts/ops/test/restore-harness.sh teardown
#
# setup prints only `export BACKUP_DB_URL=...` / `export LIVE_DB_URL=...` on
# stdout (progress goes to stderr), so it can be eval'd. [fixture.sql] is
# applied to BOTH databases first, so they start identical and hold data.
# Run setup again any time: it tears down leftovers first.
#
# REQUIRES: the local stack running and migrated (`supabase start`), psql,
# pg_dump, pg_restore, the supabase CLI (global or node_modules/.bin), Docker.
#
# HOW THE DATABASES ARE MADE
# Not with `CREATE DATABASE ... TEMPLATE postgres`: Postgres refuses a template
# that has open connections, and the stack's own services (auth, storage,
# realtime, PostgREST, pg_cron) always hold some on `postgres`. Clearing them
# would mean terminating the stack's sessions, so instead `postgres` is copied
# with pg_dump / pg_restore into a new empty database. pg_cron is left out: it
# can only exist in one database and nothing here needs it. Both steps connect
# as supabase_admin (the local superuser, password postgres), because the
# extensions need a superuser; the new databases are owned by postgres.
#
# The backup database is then dumped like snapshot-prod-db.sh does (the same
# three `supabase db dump` calls, the same tar) and restored OVER ITSELF with
# restore-prod-db.sh, so that script is exercised exactly as in a real
# rehearsal: the target has run the migrations, and it is not dropped first.
#
# WINDOWS / GIT BASH: same fixes as snapshot-prod-db.sh needs there. GNU tar
# reads "C:/..." as a remote host (TAR_OPTIONS=--force-local), the Windows
# supabase CLI needs a Windows-style temp dir (TMPDIR), and the CLI lives in
# node_modules/.bin (PATH). Set below when running under MSYS.
# ==============================================================================

set -euo pipefail
# Dumps may hold prod-rehearsal data; keep them private like the sibling scripts' mktemp -d dirs.
umask 077

if [[ -n "${MSYSTEM:-}" ]]; then
  export MSYS2_ARG_CONV_EXCL="*"
  export TAR_OPTIONS="--force-local"
  export TMPDIR="$(cygpath -m "${LOCALAPPDATA}/Temp")"
fi

REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
export PATH="${REPO}/node_modules/.bin:${PATH}"

HOST="127.0.0.1:54322"
ADMIN_URL="postgresql://supabase_admin:postgres@${HOST}/postgres"
BACKUP_DB="restore_harness_backup"
LIVE_DB="restore_harness_live"
BACKUP_DB_URL="postgresql://postgres:postgres@${HOST}/${BACKUP_DB}"
LIVE_DB_URL="postgresql://postgres:postgres@${HOST}/${LIVE_DB}"
STATE_DIR="${TMPDIR:-/tmp}/restore-harness"

log() { echo "$@" >&2; }

need() {
  command -v "$1" >/dev/null 2>&1 || { log "ERROR: $1 not found on PATH."; exit 1; }
}

admin() { psql "${ADMIN_URL}" -X -q -v ON_ERROR_STOP=1 "$@" >&2; }

teardown() {
  need psql
  log "==> Tearing down ${BACKUP_DB} and ${LIVE_DB}..."
  admin -c "DROP DATABASE IF EXISTS ${BACKUP_DB} WITH (FORCE)" \
        -c "DROP DATABASE IF EXISTS ${LIVE_DB} WITH (FORCE)"
  rm -rf "${STATE_DIR}"
}

setup() {
  local fixture="${1:-}"
  need psql; need pg_dump; need pg_restore; need supabase; need tar
  if [[ -n "${fixture}" && ! -f "${fixture}" ]]; then
    log "ERROR: fixture file not found: ${fixture}"
    exit 1
  fi
  if ! psql "${ADMIN_URL}" -X -q -c 'SELECT 1' >/dev/null 2>&1; then
    log "ERROR: cannot reach the local stack at ${HOST}. Run 'supabase start' first."
    exit 1
  fi
  if ! docker info >/dev/null 2>&1; then
    log "ERROR: Docker is not running. 'supabase db dump' runs pg_dump inside a container."
    exit 1
  fi

  teardown
  mkdir -p "${STATE_DIR}"

  log "==> Copying the migrated local database into ${BACKUP_DB} and ${LIVE_DB}..."
  pg_dump "${ADMIN_URL}" -Fc --exclude-schema=cron --exclude-extension=pg_cron \
    -f "${STATE_DIR}/local.dump"
  for DB in "${BACKUP_DB}" "${LIVE_DB}"; do
    admin -c "CREATE DATABASE ${DB} OWNER postgres"
    pg_restore --exit-on-error --dbname "${ADMIN_URL%/postgres}/${DB}" "${STATE_DIR}/local.dump"
  done

  if [[ -n "${fixture}" ]]; then
    log "==> Applying ${fixture} to both..."
    # Windows psql cannot read an MSYS /c/... path (path conversion is off above).
    [[ -n "${MSYSTEM:-}" ]] && fixture="$(cygpath -m "${fixture}")"
    for URL in "${BACKUP_DB_URL}" "${LIVE_DB_URL}"; do
      psql "${URL}" -X -q -v ON_ERROR_STOP=1 -f "${fixture}" >&2
    done
  fi

  log "==> Dumping ${BACKUP_DB} like snapshot-prod-db.sh (roles, schema, data)..."
  local dump_dir="${STATE_DIR}/dump"
  mkdir -p "${dump_dir}"
  supabase db dump --db-url "${BACKUP_DB_URL}" -f "${dump_dir}/roles.sql" --role-only >&2
  supabase db dump --db-url "${BACKUP_DB_URL}" -f "${dump_dir}/schema.sql" >&2
  supabase db dump --db-url "${BACKUP_DB_URL}" -f "${dump_dir}/data.sql" --use-copy --data-only >&2
  local archive_name="harness_pre-migration_$(date -u +%Y-%m-%dT%H-%M-%SZ).tar.gz"
  tar -czf "${STATE_DIR}/${archive_name}" -C "${dump_dir}" roles.sql schema.sql data.sql

  log "==> Restoring the archive over ${BACKUP_DB} with restore-prod-db.sh..."
  # Run from the state dir: the script drops a restored-storage-* folder in cwd
  # if the archive has storage files.
  (
    cd "${STATE_DIR}"
    LOCAL_ARCHIVE_PATH="${STATE_DIR}/${archive_name}" RESTORE_CONFIRM=restore \
      "${REPO}/scripts/ops/restore-prod-db.sh" "${archive_name}" "${BACKUP_DB_URL}" >&2
  )

  log "==> Ready."
  echo "export BACKUP_DB_URL='${BACKUP_DB_URL}'"
  echo "export LIVE_DB_URL='${LIVE_DB_URL}'"
}

case "${1:-}" in
  setup) setup "${2:-}" ;;
  teardown) teardown ;;
  *)
    echo "Usage: $0 setup [fixture.sql] | teardown" >&2
    exit 2
    ;;
esac
