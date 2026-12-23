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
# Environment (set by the workflow, N68d):
#   RESTORE_SOURCE  the archive's blob name, for the audit row. When set, it
#                   must equal the preview's "source" or the restore refuses.
#   RESTORE_RUN_ID  the GitHub run id (digits only), for the audit row.
#   Both are REQUIRED on a prod target without --dry-run. Restores run only
#   from the workflow (N68d), which sets them; this is a guard against
#   mistakes, not a lock.
#
# The preview's preview_run_id (N95, set by diff-tenant.sh in the preview
# workflow) goes into the audit row too. It names the removed-access list of
# this restore. Digits only when present; REQUIRED on a prod target without
# --dry-run, like the two above.
#
# Exit codes: 0 committed (or a dry run that passed), 1 refused (nothing
# written), 2 usage, 3 unexpected error (nothing written), 4 commit state
# unknown (the connection was lost or psql was killed; it may have committed:
# look for a tenant_restored audit row with this run id). A dry run never
# gets 4: it never commits.
#
# OUTPUT: counts only, never row values. Errors name tables and constraints,
# never values: the rows hold names and phone numbers, and the workflow's log
# is public.
# ==============================================================================

set -Eeuo pipefail
# Any unexpected failure before the final restore run (a failed connect, a
# failed read) is exit 3. Without this, a failed command would leak its own
# status: psql's 2 would read as "usage", a failed read's 1 as "refused".
# refuse() and usage() exit explicitly, so they never reach this trap.
MAIN_PID=$BASHPID
on_unexpected_error() {
  # Only the main shell reports; a failing subshell just exits (errexit) and
  # the main shell then fails too.
  [[ "$BASHPID" == "$MAIN_PID" ]] || return 0
  echo "ERROR: unexpected failure, nothing was written." >&2
  exit 3
}
trap on_unexpected_error ERR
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

# A real run on prod needs the workflow's run id and source (N68d sets both).
# Checked before any connection. A guard against mistakes, not a lock.
if [[ "$TARGET_IS_PROD" == "true" && "$DRY_RUN" != "true" ]]; then
  [[ "${RESTORE_RUN_ID:-}" =~ ^[0-9]+$ ]] ||
    refuse "a restore on prod needs RESTORE_RUN_ID (digits only). Restores run from the workflow."
  [[ -n "${RESTORE_SOURCE:-}" ]] ||
    refuse "a restore on prod needs RESTORE_SOURCE. Restores run from the workflow."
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

# Each read goes into a variable first: a plain assignment returns the
# substitution's status, so a failed psql fires the ERR trap (exit 3) instead
# of reaching refuse() with a wrong reason.
PREVIEW_TENANT="$(preview_sql "SELECT (:'report')::jsonb ->> 'tenant_id'")"
[[ "$PREVIEW_TENANT" == "$TENANT" ]] ||
  refuse "the preview is for another tenant. Run a new preview for this one."

PREVIEW_TENANT_IN_LIVE="$(preview_sql "SELECT coalesce((:'report')::jsonb ->> 'tenant_in_live', '')")"
[[ "$PREVIEW_TENANT_IN_LIVE" == "true" ]] ||
  refuse "the tenant is not in live (or the preview predates that field). A restore never creates the tenants row (decision 10)."

# When the preview ran, for the audit row.
PREVIEW_AT="$(preview_sql "SELECT coalesce((:'report')::jsonb ->> 'generated_at', '')")"

# The archive named for the audit row must be the one the preview diffed.
if [[ -n "${RESTORE_SOURCE:-}" ]]; then
  PREVIEW_SOURCE="$(preview_sql "SELECT coalesce((:'report')::jsonb ->> 'source', '')")"
  [[ "$PREVIEW_SOURCE" == "$RESTORE_SOURCE" ]] ||
    refuse "RESTORE_SOURCE does not match the preview's source. Run a new preview."
fi

# N95: the preview's run id, for the audit row. It names the removed-access
# list. The restore's own re-diff stores a preview without it, on purpose.
PREVIEW_RUN_ID="$(preview_sql "SELECT coalesce((:'report')::jsonb ->> 'preview_run_id', '')")"
if [[ -n "$PREVIEW_RUN_ID" && ! "$PREVIEW_RUN_ID" =~ ^[0-9]+$ ]]; then
  refuse "the preview's preview_run_id is not digits. Run a new preview."
fi
if [[ "$TARGET_IS_PROD" == "true" && "$DRY_RUN" != "true" && -z "$PREVIEW_RUN_ID" ]]; then
  refuse "a restore on prod needs a preview with preview_run_id. Run a new preview."
fi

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

TARGET_TENANT_COUNT="$(target_ro -At -c "SELECT count(*) FROM public.tenants WHERE id = '$TENANT'" | sed '/^$/d' | tail -n1)"
[[ "$TARGET_TENANT_COUNT" == "1" ]] ||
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

# ------------------------------------------------------------------------------
# The transaction, generated as one psql script ($WORK/restore.sql).
#
# Values that are SQL text (filters, key lists, fingerprints) reach psql as -v
# variables, never pasted into the script: no quoting to get wrong. Table
# names, column lists and file paths are pasted, because \copy does not
# interpolate variables; they come from the catalog and mktemp, not from input.
#
# Explicit BEGIN with ON_ERROR_STOP: any error ends psql, and the server rolls
# the open transaction back when the connection closes. The script ends with
# COMMIT, or ROLLBACK for --dry-run.
# ------------------------------------------------------------------------------

to_native() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else echo "$1"; fi; }
FINGERPRINT_SQL="$(to_native "$(cd "$(dirname "$0")" && pwd)/tenant-fingerprint.sql")"
SQL="$WORK/restore.sql"
PSQL_VARS=()

live_filter() { awk -F'|' -v t="$1" '$1 == t { sub(/^[^|]*\|/, ""); print; exit }' "$WORK/target_scope"; }
is_tenant_id_table() { [[ "$(live_filter "$1")" == "tenant_id = '"* ]]; }

{
  echo '\set ON_ERROR_STOP 1'
  # terse: a failed COPY or constraint prints the failing row in DETAIL and
  # CONTEXT (names, phone numbers). terse prints only the error line.
  echo '\set VERBOSITY terse'
  echo 'BEGIN;'
  # 1. Timeouts, and triggers off (decided 2026-11-25): firing them would block
  #    rows or change the result away from the backup. This disables FK
  #    enforcement too; the integrity check (step 8) replaces it.
  echo "SET LOCAL lock_timeout = '10s';"
  echo "SET LOCAL statement_timeout = '5min';"
  echo 'SET LOCAL session_replication_role = replica;'

  # 2. Lock every restore table. SHARE ROW EXCLUSIVE: reads go on, other
  #    tenants' writes wait until the commit (seconds), they do not fail.
  printf 'LOCK TABLE %s IN SHARE ROW EXCLUSIVE MODE;\n' \
    "$(cut -d'|' -f1 "$WORK/plan" | sed 's/.*/public."&"/' | paste -sd, - | sed 's/,/, /g')"

  # 3. Live unchanged since the preview: the same fingerprint query, under the
  #    locks, so nothing can change between this check and the write.
  echo '\set fingerprint_gset 1'
  N=0
  while IFS='|' read -r T ACTION FILTER PK COLS; do
    N=$((N + 1))
    EXPECTED="$(grep "^${T}|" "$WORK/preview_fingerprints" | head -n1 | cut -d'|' -f2)"
    PSQL_VARS+=(-v "fp_filter_$N=$FILTER" -v "fp_order_$N=$PK" -v "fp_expected_$N=$EXPECTED")
    echo "\\set table $T"
    echo "\\set filter :fp_filter_$N"
    echo "\\set order_by :fp_order_$N"
    echo "\\i '$FINGERPRINT_SQL'"
    echo "SELECT :'fingerprint_md5' = :'fp_expected_$N' AS fp_ok \\gset"
    echo '\if :fp_ok'
    echo '\else'
    echo "DO \$\$ BEGIN RAISE EXCEPTION 'Refused: live changed since the preview ($T). Run a new preview.'; END \$\$;"
    echo '\endif'
  done <"$WORK/plan"
  echo '\echo ==> Live is unchanged since the preview.'

  # 4 + 5. Delete the tenant's live rows, live's own filter. One-hop tables
  #    first: their filter reads the parent, which must still be there.
  #    Restore tables the backup lacks are only deleted (decision 5).
  for PASS in one_hop tenant_id; do
    while IFS='|' read -r T _; do
      if is_tenant_id_table "$T"; then [[ "$PASS" == "tenant_id" ]] || continue; else [[ "$PASS" == "one_hop" ]] || continue; fi
      N=$((N + 1))
      PSQL_VARS+=(-v "del_filter_$N=$(live_filter "$T")")
      echo "DELETE FROM public.\"$T\" WHERE :del_filter_$N;"
      echo "\\echo '    $T: deleted' :ROW_COUNT"
    done <"$WORK/plan"
  done

  # 6. The backup's rows in, with the shared column list. Columns live has and
  #    the backup lacks get their default (blocking ones were refused above).
  while IFS='|' read -r T ACTION _ _ COLS; do
    [[ "$ACTION" == "copy" ]] || continue
    echo "\\copy public.\"$T\" ($COLS) FROM '$WORK/rows_$T.csv' WITH CSV"
    echo "\\echo '    $T: inserted' :ROW_COUNT"
  done <"$WORK/plan"

  # 7. Orphans: apply each FK's ON DELETE action by hand (triggers are off),
  #    looping until nothing changes; an orphan outside the tenant refuses.
  #    The tenant's scope is live's (tenant-scope.sql), every table, keep-live
  #    ones included: their rows cascade too (decision 2).
  echo 'CREATE TEMP TABLE n68_scope (tbl text PRIMARY KEY, filter text NOT NULL) ON COMMIT DROP;'
  echo 'CREATE TEMP TABLE n68_orphans (conname text, child text, action text, rows bigint) ON COMMIT DROP;'
  while IFS='|' read -r T FILTER; do
    N=$((N + 1))
    PSQL_VARS+=(-v "scope_filter_$N=$FILTER")
    echo "INSERT INTO pg_temp.n68_scope VALUES ('$T', :'scope_filter_$N');"
  done <"$WORK/target_scope"
  echo "\\i '$(to_native "$(cd "$(dirname "$0")" && pwd)/tenant-orphans.sql")'"
  echo '\pset format unaligned'
  echo '\pset tuples_only on'
  echo "SELECT format('    %s via %s: %s %s', child, conname, action, sum(rows))
        FROM pg_temp.n68_orphans GROUP BY child, conname, action ORDER BY child, conname;"
  echo "SELECT '    no orphans' WHERE NOT EXISTS (SELECT 1 FROM pg_temp.n68_orphans);"

  # 8. Integrity check: every FK, whole child tables. FK enforcement was off
  #    (replica); this is the check Postgres skipped. Refuses, naming each
  #    broken constraint with a count.
  echo "\\i '$(to_native "$(cd "$(dirname "$0")" && pwd)/tenant-fk-check.sql")'"
  echo '\echo ==> Integrity check passed.'

  # 9. The audit row (decision 3). audit_events is keep-live: the restore
  #    never deletes it, so this row survives. Who ran the restore is found
  #    through the run id. Values go in as -v variables; empty means null.
  PSQL_VARS+=(-v "audit_tenant=$TENANT" -v "audit_source=${RESTORE_SOURCE:-}"
    -v "audit_preview_at=$PREVIEW_AT" -v "audit_run_id=${RESTORE_RUN_ID:-}"
    -v "audit_preview_run_id=$PREVIEW_RUN_ID")
  echo "INSERT INTO public.audit_events (actor_user_id, actor_role, action, tenant_id, target_type, target_id, detail)
        VALUES (NULL, 'system_admin', 'tenant_restored', :'audit_tenant'::uuid, 'tenant', :'audit_tenant'::uuid,
                jsonb_build_object('source', nullif(:'audit_source', ''),
                                   'preview_generated_at', nullif(:'audit_preview_at', ''),
                                   'run_id', nullif(:'audit_run_id', ''),
                                   'preview_run_id', nullif(:'audit_preview_run_id', '')));"
  echo '\echo ==> Audit row written.'

  # 10. COMMIT, or ROLLBACK for --dry-run (every step above ran, locks included).
  if [[ "$DRY_RUN" == "true" ]]; then
    echo 'ROLLBACK;'
    echo '\echo ==> Dry run: every check passed. Rolled back, nothing was written.'
  else
    echo 'COMMIT;'
    echo '\echo ==> Committed. The tenant is restored.'
  fi
} >"$SQL"

# The final run's status is mapped here, so the ERR trap is off. psql exits 3
# for any SQL error, a refusal included: the SQL refusals all start with
# "Refused:", so the error line tells them apart. psql exits 2 when the
# connection is lost; 128+ means it was killed by a signal. stderr goes to a
# private file first (nothing else writes to it: no notices), then out
# unchanged.
echo "==> Restoring (one transaction)..."
trap - ERR
RC=0
psql "$TARGET" -X -q "${PSQL_VARS[@]}" -f "$SQL" 2>"$WORK/psql.err" | tr -d '\r' || RC=$?
# With pipefail RC is psql's status (tr succeeds); PIPESTATUS would say the same.
tr -d '\r' <"$WORK/psql.err" >&2

if [[ $RC -eq 0 ]]; then
  exit 0
fi
if [[ $RC -eq 3 ]] && grep -q 'ERROR: *Refused:' "$WORK/psql.err"; then
  echo "REFUSED: the restore stopped at a check and rolled back. Nothing was written." >&2
  exit 1
fi
if [[ $RC -eq 2 || $RC -ge 128 ]]; then
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "ERROR: the connection to the target was lost (psql exit $RC). A dry run never commits: nothing was written." >&2
    exit 3
  fi
  # The connection dropped or psql was killed. If that was during COMMIT, the
  # result is unknown.
  echo "ERROR: the connection to the target was lost (psql exit $RC). The restore MAY HAVE COMMITTED." >&2
  echo "       Check audit_events for a tenant_restored row with this run id. A rerun is safe: it refuses if live changed." >&2
  exit 4
fi
echo "ERROR: the restore failed (psql exit $RC) and rolled back. Nothing was written." >&2
exit 3
