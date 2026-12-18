#!/usr/bin/env bash
# ==============================================================================
# scripts/ops/dump-prod-db.sh
#
# Dumps a Postgres database into three files — roles.sql, schema.sql,
# data.sql — the shape every prod snapshot and weekly backup slot has, so
# restore-prod-db.sh can restore any of them.
#
# Shared by:
#   - scripts/ops/snapshot-prod-db.sh (by hand, before a destructive migration)
#   - the tenant restore workflow (the pre-restore snapshot, N68d)
#
# It only dumps. Getting the URL (1Password, an Actions secret), packing the
# files and uploading them stay with the caller, so this script runs the same
# on a laptop and in GitHub Actions.
#
# REQUIRES:
#   - Docker running (supabase db dump runs pg_dump inside a container)
#   - supabase CLI on PATH (on Windows: node_modules/.bin)
#
# USAGE:
#   DB_URL=<connection string> scripts/ops/dump-prod-db.sh <out-dir>
#
# The URL comes from the environment, not an argument, so it never lands in a
# command line that a log or `set -x` would print. <out-dir> must exist.
#
# WINDOWS / GIT BASH: path conversion is turned off (see snapshot-prod-db.sh's
# MSYS GUARD), so <out-dir> is turned into a C:/... path here — the Windows
# supabase CLI cannot read an MSYS /c/... path.
# ==============================================================================

set -euo pipefail

if [[ -n "${MSYSTEM:-}" ]]; then
  export MSYS2_ARG_CONV_EXCL="*"
fi

OUT_DIR="${1:-}"

if [[ -z "${OUT_DIR}" ]]; then
  echo "Usage: DB_URL=<connection string> $0 <out-dir>" >&2
  exit 1
fi

if [[ ! -d "${OUT_DIR}" ]]; then
  echo "ERROR: output directory does not exist: ${OUT_DIR}" >&2
  exit 1
fi

# Never echo the value: it holds the database password.
if [[ -z "${DB_URL:-}" ]]; then
  echo "ERROR: DB_URL is not set." >&2
  exit 1
fi

if [[ -n "${MSYSTEM:-}" ]]; then
  OUT_DIR="$(cygpath -m "${OUT_DIR}")"
fi

# --role-only first: roles must exist before a schema that grants to them can
# be replayed.
supabase db dump --db-url "${DB_URL}" -f "${OUT_DIR}/roles.sql" --role-only
supabase db dump --db-url "${DB_URL}" -f "${OUT_DIR}/schema.sql"
supabase db dump --db-url "${DB_URL}" -f "${OUT_DIR}/data.sql" --use-copy --data-only
