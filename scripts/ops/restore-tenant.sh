#!/usr/bin/env bash
# ==============================================================================
# scripts/ops/restore-tenant.sh
#
# N68c: restore ONE tenant from a backup into the target database, in one
# transaction. The tenant's restore tables become the backup's rows; keep-live
# tables are never written; the tenants row is never written (decision 10).
# Overwrite, never merge. See docs/plans/n68-tenant-restore-write-plan.md §N68c.
#
# USAGE:
#   scripts/ops/restore-tenant.sh <backup-db> <target-db> <tenant-id> <preview.json> [--dry-run]
#
#   <backup-db>     a LOCAL database holding the restored backup (the same one
#                   the preview diffed against). Only read.
#   <target-db>     the database to restore into: localhost, or prod.
#   <tenant-id>     the tenant's uuid.
#   <preview.json>  the preview's report.json (diff-tenant.sh) for this tenant
#                   and this backup. The restore refuses when live changed
#                   since it (fingerprints).
#   --dry-run       run the whole transaction, every check included, then
#                   roll back. Takes the same locks.
#
# Optional environment (set by the workflow, N68d):
#   RESTORE_SOURCE  the archive's blob name, for the audit row.
#   RESTORE_RUN_ID  the GitHub run id, for the audit row.
#
# OUTPUT: counts only, never row values. Errors name tables and constraints,
# never values: the rows hold names and phone numbers, and the workflow's log
# is public.
# ==============================================================================

set -euo pipefail
export LC_ALL=C
# The rows copied out of the backup hold names and phone numbers: private files.
umask 077

# The prod Supabase project. The ONLY remote target this script accepts.
PROD_REF="rauvaxuypujbeintnnoe"

usage() {
  echo "Usage: $0 <backup-db> <target-db> <tenant-id> <preview.json> [--dry-run]" >&2
  exit 2
}

DRY_RUN="false"
ARGS=()
for A in "$@"; do
  if [[ "$A" == "--dry-run" ]]; then DRY_RUN="true"; else ARGS+=("$A"); fi
done
[[ ${#ARGS[@]} -eq 4 ]] || usage
BACKUP="${ARGS[0]}"
TARGET="${ARGS[1]}"
TENANT="${ARGS[2]}"
PREVIEW="${ARGS[3]}"

refuse() {
  echo "REFUSED: $*" >&2
  exit 1
}

# ------------------------------------------------------------------------------
# Guards on the arguments. Nothing has connected anywhere yet.
# ------------------------------------------------------------------------------

# Interpolated into SQL below, so it must be exactly a uuid (as diff-tenant.sh).
if ! [[ "$TENANT" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]]; then
  refuse "tenant-id must be a lowercase uuid."
fi

# Splits a postgres:// URL into user, host, port and database name, as
# "user|host|port|db". Only the URL form is accepted: a keyword/value
# connection string would get past a host check written for URLs. Never
# echoes the URL itself, which holds the password.
parse_url() {
  local URL="$1" REST USERINFO HOSTPORT DB HOST PORT USER
  [[ "$URL" =~ ^postgres(ql)?:// ]] || return 1
  REST="${URL#*://}"
  if [[ "$REST" == *@* ]]; then
    USERINFO="${REST%@*}"
    REST="${REST##*@}"
  else
    USERINFO=""
  fi
  USER="${USERINFO%%:*}"
  HOSTPORT="${REST%%[/?]*}"
  DB=""
  if [[ "$REST" == */* ]]; then
    DB="${REST#*/}"
    DB="${DB%%\?*}"
  fi
  if [[ "$HOSTPORT" == \[*\]* ]]; then
    HOST="${HOSTPORT%%]*}"
    HOST="${HOST#[}"
    PORT="${HOSTPORT##*]}"
    PORT="${PORT#:}"
  else
    HOST="${HOSTPORT%%:*}"
    PORT=""
    [[ "$HOSTPORT" == *:* ]] && PORT="${HOSTPORT#*:}"
  fi
  [[ -n "$HOST" ]] || return 1
  HOST="$(echo "$HOST" | tr '[:upper:]' '[:lower:]')"
  echo "${USER}|${HOST}|${PORT:-5432}|${DB:-postgres}"
}

is_local_host() {
  [[ "$1" == "localhost" || "$1" == "127.0.0.1" || "$1" == "::1" ]]
}

TARGET_PARTS="$(parse_url "$TARGET")" || refuse "target-db must be a postgres:// or postgresql:// URL."
BACKUP_PARTS="$(parse_url "$BACKUP")" || refuse "backup-db must be a postgres:// or postgresql:// URL."
IFS='|' read -r T_USER T_HOST T_PORT T_DB <<<"$TARGET_PARTS"
IFS='|' read -r B_USER B_HOST B_PORT B_DB <<<"$BACKUP_PARTS"

# Target: an ALLOWLIST, not a deny list of dev and perf, which would let any
# new environment through. Prod is reached directly (db.<ref>.supabase.co) or
# through the Supabase pooler, where the ref is in the user name
# (<role>.<ref>@<region>.pooler.supabase.com).
TARGET_IS_PROD="false"
if is_local_host "$T_HOST"; then
  :
elif [[ "$T_HOST" == "db.${PROD_REF}.supabase.co" ]]; then
  TARGET_IS_PROD="true"
elif [[ "$T_HOST" == *.pooler.supabase.com && "$T_USER" == *".${PROD_REF}" ]]; then
  TARGET_IS_PROD="true"
else
  refuse "target-db must be localhost or the prod project. Got host: $T_HOST"
fi

# Backup: local only, and never the target itself.
is_local_host "$B_HOST" || refuse "backup-db must be a local database. Got host: $B_HOST"
norm_host() { is_local_host "$1" && echo "local" || echo "$1"; }
if [[ "$(norm_host "$B_HOST")|$B_PORT|$B_DB" == "$(norm_host "$T_HOST")|$T_PORT|$T_DB" ]]; then
  refuse "backup-db and target-db are the same database."
fi

[[ -r "$PREVIEW" ]] || refuse "preview.json not found or not readable: $PREVIEW"

# ------------------------------------------------------------------------------
# Connections. Windows psql ends piped lines with CRLF: strip the \r.
# ------------------------------------------------------------------------------

backup() { psql "$BACKUP" -X -q -v ON_ERROR_STOP=1 "$@" | tr -d '\r'; }
# Reads of the target before the transaction run READ ONLY, as the preview's
# reads of prod do: Postgres refuses any write there, whatever the role.
target_ro() {
  psql "$TARGET" -X -q -v ON_ERROR_STOP=1 \
    -c 'SET default_transaction_read_only = on' \
    -c 'BEGIN READ ONLY' "$@" -c 'COMMIT' | tr -d '\r'
}

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
# Windows (Git Bash): native psql cannot open /tmp/... paths (as diff-tenant.sh).
if command -v cygpath >/dev/null 2>&1; then
  WORK="$(cygpath -m "$WORK")"
fi
chmod 700 "$WORK"

SCOPE_SQL_FILE="$(dirname "$0")/tenant-scope.sql"
CLASSIFICATION="$(dirname "$0")/../../supabase/tenant-restore-tables.txt"
KEEP_LIVE=" $(sed 's/#.*//' "$CLASSIFICATION" | awk '$2 == "keep-live" { print $1 }' | paste -sd' ' -) "
RESTORE=" $(sed 's/#.*//' "$CLASSIFICATION" | awk '$2 == "restore" { print $1 }' | paste -sd' ' -) "

# ------------------------------------------------------------------------------
# Guards on the preview. Parsed by Postgres on the (local) backup database, as
# diff-tenant.sh renders its markdown: no jq needed.
# ------------------------------------------------------------------------------

backup -At -c 'SELECT 1' >/dev/null || refuse "cannot connect to backup-db."

REPORT="$(cat "$PREVIEW")"
# On stdin, not -c: psql does not interpolate :'report' in a -c command.
preview_sql() { echo "$1" | backup -At -v report="$REPORT"; }

if ! preview_sql "SELECT (:'report')::jsonb IS NOT NULL" >/dev/null 2>&1; then
  refuse "preview.json is not valid JSON. Run a new preview."
fi

[[ "$(preview_sql "SELECT (:'report')::jsonb ->> 'tenant_id'")" == "$TENANT" ]] ||
  refuse "the preview is for another tenant. Run a new preview for this one."

[[ "$(preview_sql "SELECT coalesce((:'report')::jsonb ->> 'tenant_in_live', '')")" == "true" ]] ||
  refuse "the tenant is not in live (or the preview predates that field). A restore never creates the tenants row (decision 10)."

# Columns the COPY cannot fill: in live only, NOT NULL, no default.
BLOCKING="$(preview_sql "
  SELECT coalesce(string_agg(format('%s (%s)', b ->> 'table', b ->> 'columns'), ', '), '')
  FROM jsonb_array_elements(coalesce((:'report')::jsonb -> 'blocking', '[]')) AS b")"
[[ -z "$BLOCKING" ]] || refuse "live has required columns the backup cannot fill: $BLOCKING"

# table|fingerprint per table the preview compared and live still has. Keep-
# live tables have no fingerprint; a table dropped from live is missing_in_live.
preview_sql "
  SELECT x ->> 'table', coalesce(x ->> 'live_fingerprint', '')
  FROM jsonb_array_elements(coalesce((:'report')::jsonb -> 'tables', '[]')) AS x
  WHERE NOT coalesce((x ->> 'missing_in_live')::boolean, false)" |
  sed '/^$/d' >"$WORK/preview_fingerprints"
# Restore tables live has but the backup lacks: the restore empties them for
# the tenant (decision 5). The preview fingerprints their live rows separately.
NEW_IN_LIVE=" $(preview_sql "SELECT coalesce((:'report')::jsonb ->> 'tables_new_in_live', '')") "
for T in $NEW_IN_LIVE; do
  [[ "$RESTORE" == *" $T "* ]] || continue
  echo "$T|$(preview_sql "SELECT coalesce((:'report')::jsonb -> 'new_in_live_fingerprints' ->> '$T', '')")" >>"$WORK/preview_fingerprints"
done
sort -o "$WORK/preview_fingerprints" "$WORK/preview_fingerprints"

# Every restore table the preview saw must carry a fingerprint. One without
# it is from before N68b/N68c: the write cannot tell if live changed.
while IFS='|' read -r T FP; do
  if [[ "$RESTORE" == *" $T "* && -z "$FP" ]]; then
    refuse "the preview has no fingerprint for $T (an older preview). Run a new preview."
  fi
done <"$WORK/preview_fingerprints"

# ------------------------------------------------------------------------------
# Guards on the target, read-only: the tenant's tables as live sees them now.
# ------------------------------------------------------------------------------

target_ro -At -F'|' -v tenant="$TENANT" -f "$SCOPE_SQL_FILE" | sed '/^$/d' >"$WORK/target_scope"
cut -d'|' -f1 "$WORK/target_scope" | sort >"$WORK/target_tables"

[[ "$(target_ro -At -c "SELECT count(*) FROM public.tenants WHERE id = '$TENANT'" | sed '/^$/d' | tail -n1)" == "1" ]] ||
  refuse "the tenant is not in the target database. A restore never creates the tenants row (decision 10)."

while read -r T; do
  if [[ "$RESTORE" != *" $T "* && "$KEEP_LIVE" != *" $T "* ]]; then
    refuse "$T is not classified in supabase/tenant-restore-tables.txt."
  fi
  [[ "$RESTORE" == *" $T "* ]] || continue
  # A restore table must have been fingerprinted by the preview (compared
  # with the backup, or new in live). Not at all: created after the preview.
  if ! grep -q "^${T}|." "$WORK/preview_fingerprints"; then
    refuse "$T was created after the preview. Run a new preview."
  fi
done <"$WORK/target_tables"

echo "==> Guards passed: tenant $TENANT, target $([[ "$TARGET_IS_PROD" == "true" ]] && echo prod || echo "local ($T_DB)"), dry run: $DRY_RUN."

# ------------------------------------------------------------------------------
# Read-only prep: what to write, and the backup's rows, before any lock.
#
# $WORK/plan, one line per restore table in live, fields separated by |:
#   table|action|filter|order_by|columns
#   action    copy   the backup has the table: its rows replace live's
#             empty  the backup lacks it: the tenant's rows are deleted (decision 5)
#   filter    the tenant's rows. For copy, the BACKUP's filter and primary key,
#             as the preview used them for live_fingerprint, so the md5 the
#             write recomputes is the same query. For empty, live's, as the
#             preview used them for new_in_live_fingerprints.
#   columns   copy only: the columns backup and live share, quoted, in one
#             list for both \copy calls.
# ------------------------------------------------------------------------------

echo "==> Reading the backup (read-only)..."

backup -At -F'|' -v tenant="$TENANT" -f "$SCOPE_SQL_FILE" | sed '/^$/d' >"$WORK/backup_scope"

# Same primary-key query as diff-tenant.sh, so order_by matches the preview's.
pk_of() { # $1 = table, $2 = backup|target_ro
  "$2" -At -c "
    SELECT string_agg(quote_ident(a.attname), ',' ORDER BY k.ord)
    FROM pg_index i
    CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
    WHERE i.indrelid = 'public.\"$1\"'::regclass AND i.indisprimary" | sed '/^$/d' | tail -n1
}

COLS_SQL="SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = '%s'
            AND is_generated = 'NEVER' ORDER BY column_name"

: >"$WORK/plan"
while read -r T; do
  [[ "$RESTORE" == *" $T "* ]] || continue

  # Columns a COPY cannot write as-is: identity and generated columns, and
  # serial defaults (an explicit id would leave the sequence behind). None
  # exist in public today; refuse rather than half-handle one that appears.
  ODD="$(target_ro -At -c "
    SELECT coalesce(string_agg(column_name, ' ' ORDER BY column_name), '')
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = '$T'
      AND (is_identity = 'YES' OR is_generated <> 'NEVER' OR column_default LIKE 'nextval(%')" |
    sed '/^$/d' | tail -n1)"
  [[ -z "$ODD" ]] || refuse "$T has identity, generated or serial columns ($ODD); the restore does not handle them."

  B_FILTER="$(awk -F'|' -v t="$T" '$1 == t { sub(/^[^|]*\|/, ""); print; exit }' "$WORK/backup_scope")"
  if [[ -z "$B_FILTER" ]]; then
    T_FILTER="$(awk -F'|' -v t="$T" '$1 == t { sub(/^[^|]*\|/, ""); print; exit }' "$WORK/target_scope")"
    PK="$(pk_of "$T" target_ro)"
    [[ -n "$PK" ]] || refuse "$T has no primary key."
    echo "$T|empty|$T_FILTER|$PK|" >>"$WORK/plan"
    continue
  fi

  PK="$(pk_of "$T" backup)"
  [[ -n "$PK" ]] || refuse "$T has no primary key in the backup."
  # shellcheck disable=SC2059
  backup -At -c "$(printf "$COLS_SQL" "$T")" | sed '/^$/d' | sort >"$WORK/cols_backup"
  # shellcheck disable=SC2059
  target_ro -At -c "$(printf "$COLS_SQL" "$T")" | sed '/^$/d' | sort >"$WORK/cols_target"
  COMMON="$(comm -12 "$WORK/cols_backup" "$WORK/cols_target" | sed 's/.*/"&"/' | paste -sd, -)"
  [[ -n "$COMMON" ]] || refuse "$T has no columns in common between backup and live."
  echo "$T|copy|$B_FILTER|$PK|$COMMON" >>"$WORK/plan"

  # The tenant's rows out of the backup, into a private file. Written back in
  # inside the transaction. CSV keeps NULL and empty string apart.
  backup -c "\\copy (SELECT $COMMON FROM public.\"$T\" WHERE $B_FILTER) TO '$WORK/rows_$T.csv' WITH CSV" >/dev/null
  # Counted by Postgres, not wc: a text value with a newline spans CSV lines.
  echo "    $T: $(backup -At -c "SELECT count(*) FROM public.\"$T\" WHERE $B_FILTER" | tail -n1) rows in the backup"
done <"$WORK/target_tables"

echo "    restore tables: $(grep -c '|copy|' "$WORK/plan" || true) from the backup, $(grep -c '|empty|' "$WORK/plan" || true) to empty (not in the backup)"

# Steps 4-10 (the transaction) follow in later commits.
echo "NOT IMPLEMENTED: the write itself. Nothing was written." >&2
exit 3
