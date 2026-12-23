#!/usr/bin/env bash
# ==============================================================================
# scripts/ops/diff-tenant.sh
#
# N25 step 2: what restoring ONE tenant from a backup would change, table by
# table, compared with live prod. It writes nothing to prod and restores
# nothing anywhere — it only reports. The write is step 3, built separately.
#
# USAGE:
#   scripts/ops/diff-tenant.sh <restored-db-url> <live-db-url> <tenant-id> <out-dir>
#
#   <restored-db-url>  a database holding the restored backup — the throwaway
#                      local stack restore-prod-db.sh restored into. This
#                      script writes a scratch schema (n25_live) there.
#   <live-db-url>      live prod. Only read, and only inside READ ONLY
#                      transactions, so Postgres itself refuses any write
#                      even if a statement here were wrong.
#   <tenant-id>        the tenant's uuid.
#   <out-dir>          report.md and report.json are written here.
#
# Optional environment (set by the workflow):
#   DIFF_SLOT          label of the slot, e.g. "2 (ISO week 49, captured ...)".
#   DIFF_SOURCE        the archive's blob name, e.g. weekly-slot-2.tar.gz or
#                      pre-restore.tar.gz.
#   DIFF_SOURCE_ETAG   that blob's ETag when the preview was made, quotes
#                      stripped (the write refuses when it has changed).
#   DIFF_STORAGE_DIR   the archive's Storage files as restore-prod-db.sh
#                      extracted them (<dir>/<bucket>/<object name>). Unset or
#                      empty: the archive has none, and the report says so.
#   DIFF_RUN_ID        the preview's GitHub run id (digits). Set only by the
#                      preview workflow (N95). Then the script also writes the
#                      list of what the restore removes (see below) and puts
#                      preview_run_id / preview_run_attempt in the report.
#                      Unset (the restore's re-diff after its write, or a
#                      rehearsal): no list, and the report gets
#                      made_by_restore: true, so a second restore needs a new
#                      preview.
#   DIFF_RUN_ATTEMPT   the run's attempt number (digits). Required with
#                      DIFF_RUN_ID.
#   DIFF_LIST_FILE     where to write the list. Required with DIFF_RUN_ID.
#                      Outside <out-dir> on purpose: the list holds names and
#                      phones and goes to its own private container.
#
# Run by .github/workflows/restore-tenant-diff.yml. See docs/ops/backup-and-
# restore.md §6.
#
# WHICH TABLES. Found from the catalog of the restored database, not from a
# hand-kept list that would go stale with the next migration:
#   - public.tenants, the tenant's own row;
#   - every public table with a tenant_id column;
#   - every public table WITHOUT tenant_id that has a foreign key to one of
#     those (e.g. workstation_todos -> workstations), filtered through it.
# Tables keyed only by user (user_preferences, push_subscriptions, ...) are
# not the tenant's: a user can belong to several tenants. They are listed in
# the report as out of scope rather than silently ignored.
#
# THE REPORT HOLDS IDS AND COUNTS, NEVER VALUES. It is stored privately as
# preview-<tenant-id>.json in the restore-previews container and read on
# System admin -> Backups; the rows it describes hold phone numbers and
# names. Changed rows are described by which columns differ, not how.
# The one exception: role_changes names the roles (e.g. tenant_admin). A role
# label is not personal data, and "which role changes" is the point of it.
#
# THE LIST (N95) IS THE OPPOSITE: whole rows, names and phones included. Every
# live row of user_roles, officials, official_events, official_unavailability,
# participants, participant_stages and assignments that the restore deletes or
# overwrites, plus access_lost: the users who lose something, with name and
# phone. N99 reads it to put people back. It never goes to stdout, the report,
# or a psql variable: written only with psql -o to DIFF_LIST_FILE. See
# docs/plans/n95-restore-removed-access-plan.md.
# ==============================================================================

set -euo pipefail

# comm needs both inputs in one sort order; every list it compares goes through
# sort under this locale rather than trusting Postgres's collation order.
export LC_ALL=C

RESTORED="${1:-}"
LIVE="${2:-}"
TENANT="${3:-}"
OUT="${4:-}"

if [[ -z "$RESTORED" || -z "$LIVE" || -z "$TENANT" || -z "$OUT" ]]; then
  echo "Usage: $0 <restored-db-url> <live-db-url> <tenant-id> <out-dir>" >&2
  exit 2
fi

# The tenant id is interpolated into SQL below, so it must be exactly a uuid.
if ! [[ "$TENANT" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]]; then
  echo "ERROR: tenant-id must be a lowercase uuid. Got: $TENANT" >&2
  exit 2
fi

# This script writes a scratch schema into <restored-db-url>. Never prod.
if [[ "$RESTORED" == *"rauvaxuypujbeintnnoe"* ]]; then
  echo "ERROR: restored-db-url points at the PROD project. It must be the throwaway restore target." >&2
  exit 1
fi

# N95: the list of what the restore removes. Built only when DIFF_RUN_ID is
# set; LIST is the file it goes to, empty when no list is built.
LIST_TABLES=" user_roles officials official_events official_unavailability participants participant_stages assignments "
LIST=""
if [[ -n "${DIFF_RUN_ID:-}" ]]; then
  # Both go into a blob name and into SQL: digits only.
  if ! [[ "$DIFF_RUN_ID" =~ ^[0-9]+$ && "${DIFF_RUN_ATTEMPT:-}" =~ ^[0-9]+$ ]]; then
    echo "ERROR: DIFF_RUN_ID and DIFF_RUN_ATTEMPT must be digits." >&2
    exit 2
  fi
  if [[ -z "${DIFF_LIST_FILE:-}" ]]; then
    echo "ERROR: DIFF_LIST_FILE is required with DIFF_RUN_ID." >&2
    exit 2
  fi
  LIST="$DIFF_LIST_FILE"
  # psql -o is a native program on Windows too: same reason as WORK below.
  if command -v cygpath >/dev/null 2>&1; then
    LIST="$(cygpath -m "$LIST")"
  fi
fi

mkdir -p "$OUT"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
# Windows (Git Bash): psql is a native program and cannot open the /tmp/...
# paths that \copy below writes to. A mixed path (C:/Users/...) works for
# both psql and the shell. Linux and macOS have no cygpath and skip this.
if command -v cygpath >/dev/null 2>&1; then
  WORK="$(cygpath -m "$WORK")"
fi

# What the restore does with each table: supabase/tenant-restore-tables.txt
# (N25, decided 2026-11-24). keep-live tables are never restored: they record
# things that already happened (an SMS sent, a login, an audit entry). The
# preview still diffs them, but reports them as kept rather than as changes.
# A table missing from the file is reported as unclassified; CI should have
# caught it (scripts/check-tenant-table-classification.sh).
CLASSIFICATION="$(dirname "$0")/../../supabase/tenant-restore-tables.txt"
KEEP_LIVE=" $(sed 's/#.*//' "$CLASSIFICATION" | awk '$2 == "keep-live" { print $1 }' | paste -sd' ' -) "
CLASSIFIED=" $(sed 's/#.*//' "$CLASSIFICATION" | awk 'NF { print $1 }' | paste -sd' ' -) "

# client_min_messages: DROP SCHEMA ... CASCADE otherwise prints a NOTICE per table.
# Output goes through tr: Windows psql ends every line with CRLF when piped,
# and a trailing \r would end up in every id and count read below. A no-op
# elsewhere. pipefail (set above) keeps psql's exit status.
restored() { PGOPTIONS='-c client_min_messages=warning' psql "$RESTORED" -X -q -v ON_ERROR_STOP=1 "$@" | tr -d '\r'; }
# Every statement against prod runs inside BEGIN READ ONLY. A write in a read-
# only transaction is an error (25006), whatever the role could otherwise do.
live() {
  psql "$LIVE" -X -q -v ON_ERROR_STOP=1 \
    -c 'SET default_transaction_read_only = on' \
    -c 'BEGIN READ ONLY' "$@" -c 'COMMIT' | tr -d '\r'
}

# N95: one table's full live rows (every live column, also those the local
# stack lacks), one jsonb per row, into n95_live.<table>. Read after the
# table's fingerprint, like the n25_live copy: a change in between makes the
# restore refuse. CSV, not \copy's text format, which escapes backslashes.
n95_copy() { # $1 = table, $2 = filter
  live -c "\\copy (SELECT to_jsonb(t) FROM public.\"$1\" t WHERE $2) TO '$WORK/n95.csv' WITH CSV" >/dev/null
  restored -c "\\copy n95_live.\"$1\" (row) FROM '$WORK/n95.csv' WITH CSV"
}

# The fingerprint query shared with the write (N68c), so both compute it the
# same way. See the file.
FINGERPRINT_SQL_FILE="$(dirname "$0")/tenant-fingerprint.sql"

echo "==> Finding the tenant's tables in the restored backup..."

# table|filter, one per line. The filter selects the tenant's rows of that
# table in whichever database it is run against.
SCOPE_SQL_FILE="$(dirname "$0")/tenant-scope.sql"
restored -At -F'|' -v tenant="$TENANT" -f "$SCOPE_SQL_FILE" >"$WORK/scope"

restored -At -c "
  SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')" | sort >"$WORK/all_tables"
cut -d'|' -f1 "$WORK/scope" | sort >"$WORK/scope_tables"
UNCLASSIFIED="$(while read -r T; do [[ "$CLASSIFIED" == *" $T "* ]] || echo "$T"; done <"$WORK/scope_tables" | paste -sd' ' -)"
OUT_OF_SCOPE="$(comm -23 "$WORK/all_tables" "$WORK/scope_tables" | paste -sd' ' -)"

if [[ "$(restored -At -c "SELECT count(*) FROM public.tenants WHERE id = '$TENANT'")" != "1" ]]; then
  echo "ERROR: tenant $TENANT is not in the restored backup." >&2
  exit 1
fi
LIVE_TENANT="$(live -At -c "SELECT count(*) FROM public.tenants WHERE id = '$TENANT'" | tail -n1)"

# The tenant's tables as live sees them, found by the same query: any that did
# not exist in the backup were created by a migration since, and nothing in
# the backup can restore them.
live -At -F'|' -v tenant="$TENANT" -f "$SCOPE_SQL_FILE" | sed '/^$/d' >"$WORK/live_scope"
cut -d'|' -f1 "$WORK/live_scope" | sort >"$WORK/live_scope_tables"
NEW_IN_LIVE="$(comm -23 "$WORK/live_scope_tables" "$WORK/scope_tables" | paste -sd' ' -)"

# N95 scratch schema: one (row jsonb) table per list table, filled below, and
# _lost, the rows the restore deletes or overwrites. Never in n25_live: its
# compare takes SELECT * there, and extra columns would change the report.
if [[ -n "$LIST" ]]; then
  restored -c 'DROP SCHEMA IF EXISTS n95_live CASCADE' -c 'CREATE SCHEMA n95_live' \
    -c 'CREATE TABLE n95_live._lost (tbl text NOT NULL, kind text NOT NULL, live jsonb NOT NULL, backup jsonb)' \
    -c "$(for T in $LIST_TABLES; do echo "CREATE TABLE n95_live.\"$T\" (row jsonb NOT NULL);"; done)"
fi

# The write empties a restore table that is new in live (N68 decision 5). It
# must still refuse when live changed there since this preview, so those
# tables get a live fingerprint too: {"table": "md5", ...}. Same query and
# primary-key order as the tables below, but the key and filter come from live,
# since the backup has no such table.
NEW_FINGERPRINTS=""
for TABLE in $NEW_IN_LIVE; do
  [[ "$KEEP_LIVE" == *" $TABLE "* ]] && continue
  FILTER="$(awk -F'|' -v t="$TABLE" '$1 == t { sub(/^[^|]*\|/, ""); print; exit }' "$WORK/live_scope")"
  PK="$(live -At -c "
    SELECT string_agg(quote_ident(a.attname), ',' ORDER BY k.ord)
    FROM pg_index i
    CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
    WHERE i.indrelid = 'public.\"$TABLE\"'::regclass AND i.indisprimary" | sed '/^$/d' | tail -n1)"
  FINGERPRINT="$(live -At -v table="$TABLE" -v filter="$FILTER" -v order_by="${PK:-t::text}" \
    -f "$FINGERPRINT_SQL_FILE" | sed '/^$/d' | tail -n1)"
  NEW_FINGERPRINTS="${NEW_FINGERPRINTS:+$NEW_FINGERPRINTS, }\"$TABLE\": \"$FINGERPRINT\""
  # N95: the restore empties a table the backup lacks, so every row is lost.
  if [[ -n "$LIST" && "$LIST_TABLES" == *" $TABLE "* ]]; then
    n95_copy "$TABLE" "$FILTER"
    restored -c "INSERT INTO n95_live._lost (tbl, kind, live)
                 SELECT '$TABLE', 'missing_in_backup', row FROM n95_live.\"$TABLE\""
  fi
done

echo "==> Copying the tenant's live rows (read-only) into scratch schema n25_live..."
restored -c 'DROP SCHEMA IF EXISTS n25_live CASCADE' -c 'CREATE SCHEMA n25_live'

: >"$WORK/tables.json"
: >"$WORK/blocking.json"
# Claim conflicts the restore brings back. Resolving a conflict deletes its
# row, so this is participant_claim_conflicts' would_add, named so the page
# need not know that. Set in the loop; null when the table is not compared.
CLAIMS_RETURNING="null"
while IFS='|' read -r TABLE FILTER; do
  KEEP="false"
  [[ "$KEEP_LIVE" == *" $TABLE "* ]] && KEEP="true"

  # Primary key, from the backup's definition of the table.
  PK="$(restored -At -c "
    SELECT string_agg(quote_ident(a.attname), ',' ORDER BY k.ord)
    FROM pg_index i
    CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
    WHERE i.indrelid = 'public.\"$TABLE\"'::regclass AND i.indisprimary")"

  COLS_SQL="SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = '$TABLE'
              AND is_generated = 'NEVER' ORDER BY column_name"
  restored -At -c "$COLS_SQL" | sort >"$WORK/cols_backup"
  live -At -c "$COLS_SQL" | sed '/^$/d' | sort >"$WORK/cols_live"
  COMMON="$(comm -12 "$WORK/cols_backup" "$WORK/cols_live" | sed 's/.*/"&"/' | paste -sd, -)"
  ONLY_BACKUP="$(comm -23 "$WORK/cols_backup" "$WORK/cols_live" | paste -sd' ' -)"
  ONLY_LIVE="$(comm -13 "$WORK/cols_backup" "$WORK/cols_live" | paste -sd' ' -)"

  if [[ ! -s "$WORK/cols_live" ]]; then
    # Dropped from prod since the backup.
    restored -At -c "SELECT json_build_object('table', '$TABLE', 'missing_in_live', true,
        'backup_rows', (SELECT count(*) FROM public.\"$TABLE\" WHERE $FILTER))" >>"$WORK/tables.json"
    continue
  fi

  # Restore tables only: keep-live tables are never written, so neither the
  # write's "live changed?" check nor its COPY concerns them.
  FINGERPRINT_JSON=""
  if [[ "$KEEP" == "false" ]]; then
    # md5 of the tenant's live rows, all live columns, by primary key (or by
    # the whole row when there is none). The write recomputes it and refuses
    # when it differs: live changed after this preview.
    FINGERPRINT="$(live -At -v table="$TABLE" -v filter="$FILTER" -v order_by="${PK:-t::text}" \
      -f "$FINGERPRINT_SQL_FILE" | sed '/^$/d' | tail -n1)"
    FINGERPRINT_JSON="'live_fingerprint', '$FINGERPRINT',"

    # Columns the write's COPY cannot fill: in live only, NOT NULL, no
    # default. Today they show only as column drift; the COPY would fail.
    if [[ -n "$ONLY_LIVE" ]]; then
      BLOCKING="$(live -At -c "
        SELECT coalesce(string_agg(column_name, ' ' ORDER BY column_name), '')
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = '$TABLE'
          AND column_name = ANY (string_to_array('$ONLY_LIVE', ' '))
          AND is_nullable = 'NO' AND column_default IS NULL
          AND is_generated = 'NEVER' AND is_identity = 'NO'" | sed '/^$/d' | tail -n1)"
      if [[ -n "$BLOCKING" ]]; then
        echo "{\"table\": \"$TABLE\", \"columns\": \"$BLOCKING\"}" >>"$WORK/blocking.json"
      fi
    fi
  fi

  live -c "\\copy (SELECT $COMMON FROM public.\"$TABLE\" WHERE $FILTER) TO '$WORK/live.csv' WITH CSV" >/dev/null
  restored \
    -c "CREATE TABLE n25_live.\"$TABLE\" AS SELECT $COMMON FROM public.\"$TABLE\" WITH NO DATA" \
    -c "\\copy n25_live.\"$TABLE\" ($COMMON) FROM '$WORK/live.csv' WITH CSV"

  # N95: the live rows the restore deletes or overwrites. Decided on the typed
  # rows (n25_live against the backup, as the report's compare), never by
  # comparing JSON text from two databases. The jsonb row is only the payload
  # saved for N99, matched to its typed row by key.
  if [[ -n "$LIST" && -n "$PK" && "$LIST_TABLES" == *" $TABLE "* ]]; then
    n95_copy "$TABLE" "$FILTER"
    # user_roles is unique per (user, tenant), and its id differs between a
    # backup and live: same user, same tenant = one row, changed or not.
    KEY="$PK"
    [[ "$TABLE" == "user_roles" ]] && KEY="user_id,tenant_id"
    key_join() { echo "$KEY" | tr ',' '\n' | awk -v a="$1" -v b="$2" '{printf "%s%s.%s = %s.%s", (NR>1?" AND ":""), a, $0, b, $0}'; }
    # A participant unlinked in live and linked in the backup, and otherwise
    # the same, gains a link on restore: not a loss.
    GAIN_ONLY="false"
    if [[ "$TABLE" == "participants" ]]; then
      GAIN_ONLY="(l0).user_id IS NULL AND (b).user_id IS NOT NULL
                 AND (to_jsonb(b) - '_backup' - 'user_id') = (to_jsonb(l0) - 'user_id')
                 AND NOT live_only_set"
    fi
    restored -c "
      INSERT INTO n95_live._lost (tbl, kind, live, backup)
      WITH b AS (SELECT $COMMON, to_jsonb(t) AS _backup FROM public.\"$TABLE\" t WHERE $FILTER),
           lj AS (SELECT p.*, j.row AS _row FROM n95_live.\"$TABLE\" j
                  CROSS JOIN LATERAL jsonb_populate_record(NULL::n25_live.\"$TABLE\", j.row) p),
           pairs AS (
             SELECT l0, b, lj._row,
                    -- A column only live has: the restore resets it, so a row
                    -- with a value there changes even if the shared ones match.
                    EXISTS (SELECT 1 FROM unnest(string_to_array('$ONLY_LIVE', ' ')) c(col)
                            WHERE jsonb_typeof(lj._row -> c.col) <> 'null') AS live_only_set
             FROM n25_live.\"$TABLE\" l0
             JOIN lj ON $(key_join l0 lj)
             LEFT JOIN b ON $(key_join b l0))
      SELECT '$TABLE', 'missing_in_backup', _row, NULL FROM pairs WHERE (b).\"_backup\" IS NULL
      UNION ALL
      SELECT '$TABLE', 'changed', _row, (b).\"_backup\" FROM pairs
      WHERE (b).\"_backup\" IS NOT NULL
        AND ((to_jsonb(b) - '_backup') IS DISTINCT FROM to_jsonb(l0) OR live_only_set)
        AND NOT ($GAIN_ONLY)"
  fi

  if [[ -z "$PK" ]]; then
    echo "WARNING: public.$TABLE has no primary key; comparing row counts only." >&2
    restored -At -c "SELECT json_build_object('table', '$TABLE', 'no_primary_key', true,
        'keep_live', $KEEP, $FINGERPRINT_JSON
        'backup_rows', (SELECT count(*) FROM public.\"$TABLE\" WHERE $FILTER),
        'live_rows', (SELECT count(*) FROM n25_live.\"$TABLE\"))" >>"$WORK/tables.json"
    continue
  fi

  JOIN_ON="$(echo "$PK" | tr ',' '\n' | awk '{printf "%sb.%s = l.%s", (NR>1?" AND ":""), $0, $0}')"
  PK_TEXT="$(echo "$PK" | tr ',' '\n' | awk '{printf "%s%s::text", (NR>1?" || \x27,\x27 || ":""), $0}')"

  restored -At -c "
    WITH b AS (SELECT $COMMON FROM public.\"$TABLE\" WHERE $FILTER),
         l AS (SELECT * FROM n25_live.\"$TABLE\"),
         added AS (SELECT * FROM b WHERE NOT EXISTS (SELECT 1 FROM l WHERE $JOIN_ON)),
         removed AS (SELECT * FROM l WHERE NOT EXISTS (SELECT 1 FROM b WHERE $JOIN_ON)),
         pairs AS (SELECT to_jsonb(b) AS bj, to_jsonb(l) AS lj, b AS brow FROM b JOIN l ON $JOIN_ON),
         changed AS (SELECT * FROM pairs WHERE bj IS DISTINCT FROM lj)
    SELECT json_build_object(
      'table', '$TABLE',
      'keep_live', $KEEP, $FINGERPRINT_JSON
      'backup_rows', (SELECT count(*) FROM b),
      'live_rows', (SELECT count(*) FROM l),
      'would_add', (SELECT count(*) FROM added),
      'would_remove', (SELECT count(*) FROM removed),
      'would_change', (SELECT count(*) FROM changed),
      'changed_columns', (
        SELECT coalesce(json_object_agg(key, n), '{}') FROM (
          SELECT e.key, count(*) AS n
          FROM changed c, jsonb_each(c.bj) e
          WHERE e.value IS DISTINCT FROM c.lj -> e.key
          GROUP BY e.key ORDER BY e.key) s),
      'sample_add', (SELECT coalesce(json_agg(id), '[]') FROM (
          SELECT $PK_TEXT AS id FROM added b ORDER BY 1 LIMIT 10) s),
      'sample_remove', (SELECT coalesce(json_agg(id), '[]') FROM (
          SELECT $PK_TEXT AS id FROM removed b ORDER BY 1 LIMIT 10) s),
      'sample_change', (SELECT coalesce(json_agg(id), '[]') FROM (
          SELECT $(echo "$PK" | tr ',' '\n' | awk '{printf "%s(brow).%s::text", (NR>1?" || \x27,\x27 || ":""), $0}') AS id
          FROM changed ORDER BY 1 LIMIT 10) s),
      'columns_only_in_backup', '$ONLY_BACKUP',
      'columns_only_in_live', '$ONLY_LIVE'
    )" >>"$WORK/tables.json"
  if [[ "$TABLE" == "participant_claim_conflicts" ]]; then
    CLAIMS_RETURNING="$(tail -n1 "$WORK/tables.json" | sed -n 's/.*"would_add" : \([0-9]*\).*/\1/p')"
    CLAIMS_RETURNING="${CLAIMS_RETURNING:-null}"
  fi
done <"$WORK/scope"

echo "==> Checking references to users that no longer exist in live..."
# A restored row pointing at a user deleted since the backup (e.g. anonymised
# by the GDPR job) would be a dangling reference after step 3. auth.users is
# global, not the tenant's, so it is checked against live rather than restored.
: >"$WORK/dangling.json"
restored -At -F'|' -c "
  SELECT child.relname, ca.attname
  FROM pg_constraint con
  JOIN pg_class child ON child.oid = con.conrelid
  JOIN pg_namespace cn ON cn.oid = child.relnamespace AND cn.nspname = 'public'
  JOIN pg_attribute ca ON ca.attrelid = con.conrelid AND ca.attnum = con.conkey[1]
  WHERE con.contype = 'f' AND cardinality(con.conkey) = 1
    AND con.confrelid = 'auth.users'::regclass
  ORDER BY 1, 2" >"$WORK/user_fks"
while IFS='|' read -r TABLE COL; do
  FILTER="$(grep "^$TABLE|" "$WORK/scope" | cut -d'|' -f2- || true)"
  [[ -z "$FILTER" ]] && continue
  IDS="$(restored -At -c "SELECT coalesce(string_agg(DISTINCT \"$COL\"::text, ','), '') FROM public.\"$TABLE\" WHERE $FILTER AND \"$COL\" IS NOT NULL")"
  [[ -z "$IDS" ]] && continue
  live -At -c "
    SELECT json_build_object('table', '$TABLE', 'column', '$COL',
      'missing_users', count(*), 'sample', coalesce(json_agg(id ORDER BY id) FILTER (WHERE rn <= 10), '[]'))
    FROM (SELECT u.id, row_number() OVER (ORDER BY u.id) AS rn
          FROM unnest('{$IDS}'::uuid[]) AS u(id)
          WHERE NOT EXISTS (SELECT 1 FROM auth.users au WHERE au.id = u.id)) m
    HAVING count(*) > 0" | sed '/^$/d' >>"$WORK/dangling.json"
done <"$WORK/user_fks"

# Foreign keys INTO the tenant's tables from tables outside the scope: rows
# there could be left pointing at something step 3 removes. None exist today;
# listed so a future migration that adds one shows up here.
INBOUND="$(restored -At -c "
  SELECT coalesce(string_agg(DISTINCT format('%s.%s -> %s', child.relname, ca.attname, parent.relname), ', '), '')
  FROM pg_constraint con
  JOIN pg_class child ON child.oid = con.conrelid
  JOIN pg_class parent ON parent.oid = con.confrelid
  JOIN pg_namespace pn ON pn.oid = parent.relnamespace AND pn.nspname = 'public'
  JOIN pg_attribute ca ON ca.attrelid = con.conrelid AND ca.attnum = con.conkey[1]
  WHERE con.contype = 'f'
    AND parent.relname = ANY (string_to_array('$(paste -sd, "$WORK/scope_tables")', ','))
    AND child.relname <> ALL (string_to_array('$(paste -sd, "$WORK/scope_tables")', ','))")"

echo "==> Who regains or loses access..."
# From user_roles: the backup's rows for the tenant against live's (already
# copied into n25_live above). User ids only; the app resolves names when it
# shows them. null when the table is not in the tenant's scope or not live.
#
# Since N23 an official reads an event only through official_events (joined to
# officials for the user), so event_regain / event_lose are the (user, event)
# pairs the backup has and live lacks, and the reverse. They are null when
# official_events or officials is not compared; access itself stays null when
# user_roles is not (the tables travel together in practice).
EVENT_REGAIN="null"
EVENT_LOSE="null"
OE_FILTER="$(grep '^official_events|' "$WORK/scope" | cut -d'|' -f2- || true)"
OFF_FILTER="$(grep '^officials|' "$WORK/scope" | cut -d'|' -f2- || true)"
if [[ -n "$OE_FILTER" && -n "$OFF_FILTER" \
  && "$(restored -At -c "SELECT to_regclass('n25_live.official_events') IS NOT NULL AND to_regclass('n25_live.officials') IS NOT NULL")" == "t" ]]; then
  EVENT_JSON="$(restored -At -c "
    WITH b AS (SELECT o.user_id, oe.event_id
               FROM (SELECT official_id, event_id FROM public.official_events WHERE $OE_FILTER) oe
               JOIN (SELECT id, user_id FROM public.officials WHERE $OFF_FILTER) o ON o.id = oe.official_id
               WHERE o.user_id IS NOT NULL),
         l AS (SELECT o.user_id, oe.event_id
               FROM n25_live.official_events oe
               JOIN n25_live.officials o ON o.id = oe.official_id
               WHERE o.user_id IS NOT NULL),
         r AS (SELECT user_id, event_id FROM b EXCEPT SELECT user_id, event_id FROM l),
         x AS (SELECT user_id, event_id FROM l EXCEPT SELECT user_id, event_id FROM b)
    SELECT (SELECT coalesce(json_agg(json_build_object('user_id', user_id, 'event_id', event_id)
                                     ORDER BY user_id, event_id), '[]') FROM r)
           || '|' ||
           (SELECT coalesce(json_agg(json_build_object('user_id', user_id, 'event_id', event_id)
                                     ORDER BY user_id, event_id), '[]') FROM x)")"
  EVENT_REGAIN="${EVENT_JSON%%|*}"
  EVENT_LOSE="${EVENT_JSON#*|}"
fi
# A participant reads an event through participants.user_id
# (is_event_participant, migration 20261106120000). participants is a restore
# table, so a restore can give a participant an event back or take one away.
# Kept apart from event_regain / event_lose: the page words the two
# differently. null when participants is not compared.
PARTICIPANT_EVENT_REGAIN="null"
PARTICIPANT_EVENT_LOSE="null"
PART_FILTER="$(grep '^participants|' "$WORK/scope" | cut -d'|' -f2- || true)"
if [[ -n "$PART_FILTER" \
  && "$(restored -At -c "SELECT to_regclass('n25_live.participants') IS NOT NULL")" == "t" ]]; then
  PARTICIPANT_JSON="$(restored -At -c "
    WITH b AS (SELECT user_id, event_id FROM public.participants
               WHERE ($PART_FILTER) AND user_id IS NOT NULL),
         l AS (SELECT user_id, event_id FROM n25_live.participants WHERE user_id IS NOT NULL),
         r AS (SELECT user_id, event_id FROM b EXCEPT SELECT user_id, event_id FROM l),
         x AS (SELECT user_id, event_id FROM l EXCEPT SELECT user_id, event_id FROM b)
    SELECT (SELECT coalesce(json_agg(json_build_object('user_id', user_id, 'event_id', event_id)
                                     ORDER BY user_id, event_id), '[]') FROM r)
           || '|' ||
           (SELECT coalesce(json_agg(json_build_object('user_id', user_id, 'event_id', event_id)
                                     ORDER BY user_id, event_id), '[]') FROM x)")"
  PARTICIPANT_EVENT_REGAIN="${PARTICIPANT_JSON%%|*}"
  PARTICIPANT_EVENT_LOSE="${PARTICIPANT_JSON#*|}"
fi
ACCESS="null"
USER_ROLES_FILTER="$(grep '^user_roles|' "$WORK/scope" | cut -d'|' -f2- || true)"
if [[ -n "$USER_ROLES_FILTER" && "$(restored -At -c "SELECT to_regclass('n25_live.user_roles') IS NOT NULL")" == "t" ]]; then
  ACCESS="$(restored -At -c "
    WITH b AS (SELECT user_id, array_agg(role ORDER BY role) AS roles
               FROM public.user_roles WHERE $USER_ROLES_FILTER GROUP BY user_id),
         l AS (SELECT user_id, array_agg(role ORDER BY role) AS roles
               FROM n25_live.user_roles GROUP BY user_id)
    SELECT json_build_object(
      'regain', (SELECT coalesce(json_agg(user_id ORDER BY user_id), '[]') FROM b
                 WHERE NOT EXISTS (SELECT 1 FROM l WHERE l.user_id = b.user_id)),
      'lose', (SELECT coalesce(json_agg(user_id ORDER BY user_id), '[]') FROM l
               WHERE NOT EXISTS (SELECT 1 FROM b WHERE b.user_id = l.user_id)),
      'role_changes', (SELECT coalesce(json_agg(json_build_object(
                         'user_id', b.user_id, 'backup_roles', b.roles, 'live_roles', l.roles)
                         ORDER BY b.user_id), '[]')
                       FROM b JOIN l USING (user_id) WHERE b.roles <> l.roles),
      'event_regain', '$EVENT_REGAIN'::json,
      'event_lose', '$EVENT_LOSE'::json,
      'participant_event_regain', '$PARTICIPANT_EVENT_REGAIN'::json,
      'participant_event_lose', '$PARTICIPANT_EVENT_LOSE'::json)")"
fi

if [[ -n "$LIST" ]]; then
  echo "==> Writing the list of what the restore removes (N95)..."
  # access_lost holds exactly the users who lose something: access.lose,
  # role_changes, event_lose and participant_event_lose. Not every user with a
  # row in _lost: a row that differs only in a timestamp is overwritten, but
  # its person loses nothing. ACCESS holds user ids and role names only.
  restored -v access="$ACCESS" <<'SQL'
CREATE TABLE n95_live._users AS
WITH a AS (SELECT :'access'::jsonb AS j),
arr AS (SELECT k, CASE WHEN jsonb_typeof(j -> k) = 'array' THEN j -> k ELSE '[]' END AS v
        FROM a, unnest(ARRAY['lose', 'role_changes', 'event_lose', 'participant_event_lose']) k)
SELECT DISTINCT CASE WHEN jsonb_typeof(e) = 'string' THEN e #>> '{}' ELSE e ->> 'user_id' END::uuid AS user_id
FROM arr, jsonb_array_elements(v) e;
CREATE TABLE n95_live._phones (user_id uuid, phone text);
SQL

  # Name and phone come from the user's live roster row in this tenant. A user
  # with none (e.g. a tenant admin with only a user_roles row): phone from live
  # auth.users, which the local stack lacks for users added since the backup.
  # Only ids go into that query; the phones go file to table, never through a
  # shell variable.
  NO_ROSTER="$(restored -At -c "
    SELECT coalesce(string_agg(user_id::text, ',' ORDER BY user_id), '') FROM n95_live._users u
    WHERE NOT EXISTS (SELECT 1 FROM n95_live.officials o WHERE o.row ->> 'user_id' = u.user_id::text)
      AND NOT EXISTS (SELECT 1 FROM n95_live.participants p WHERE p.row ->> 'user_id' = u.user_id::text)")"
  if [[ -n "$NO_ROSTER" ]]; then
    live -c "\\copy (SELECT id, phone FROM auth.users WHERE id = ANY ('{$NO_ROSTER}'::uuid[])) TO '$WORK/phones.csv' WITH CSV" >/dev/null
    restored -c "\\copy n95_live._phones (user_id, phone) FROM '$WORK/phones.csv' WITH CSV"
  fi

  # psql -o, not \copy ... TO: \copy's text format escapes backslashes, and the
  # file would no longer be valid JSON. One line of jsonb text.
  restored -At -o "$LIST" -v tenant="$TENANT" -v source="${DIFF_SOURCE:-}" \
    -v run_id="$DIFF_RUN_ID" -v attempt="$DIFF_RUN_ATTEMPT" <<'SQL'
WITH owner AS (
  -- The user each lost row belongs to, through the live roster for rows that
  -- point at an official or a participant.
  SELECT l.tbl, CASE
    WHEN l.tbl IN ('user_roles', 'officials', 'participants') THEN l.live ->> 'user_id'
    WHEN l.tbl IN ('official_events', 'official_unavailability', 'assignments') THEN
      (SELECT o.row ->> 'user_id' FROM n95_live.officials o WHERE o.row ->> 'id' = l.live ->> 'official_id')
    WHEN l.tbl = 'participant_stages' THEN
      (SELECT p.row ->> 'user_id' FROM n95_live.participants p WHERE p.row ->> 'id' = l.live ->> 'participant_id')
  END AS user_id
  FROM n95_live._lost l
)
SELECT jsonb_build_object(
  'tenant_id', :'tenant',
  'source', :'source',
  'preview_run_id', :'run_id',
  'preview_run_attempt', :'attempt',
  'restore_run_id', NULL,
  'created_at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'tables', (
    SELECT jsonb_object_agg(t, coalesce((
      SELECT jsonb_agg(CASE WHEN l.kind = 'changed'
                            THEN jsonb_build_object('kind', l.kind, 'live', l.live, 'backup', l.backup)
                            ELSE jsonb_build_object('kind', l.kind, 'live', l.live) END
                       ORDER BY l.kind, l.live::text)
      FROM n95_live._lost l WHERE l.tbl = t), '[]'))
    FROM unnest(ARRAY['user_roles', 'officials', 'official_events', 'official_unavailability',
                      'participants', 'participant_stages', 'assignments']) t),
  'access_lost', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'user_id', u.user_id,
             'name', r.name,
             'phone', coalesce(r.phone, ph.phone),
             'tables', (SELECT coalesce(jsonb_agg(DISTINCT o.tbl ORDER BY o.tbl), '[]')
                        FROM owner o WHERE o.user_id = u.user_id::text))
           ORDER BY u.user_id), '[]')
    FROM n95_live._users u
    LEFT JOIN LATERAL (
      SELECT s.name, s.phone FROM (
        SELECT 1 AS pri, o.row ->> 'id' AS id, o.row ->> 'name' AS name, o.row ->> 'phone' AS phone
        FROM n95_live.officials o WHERE o.row ->> 'user_id' = u.user_id::text
        UNION ALL
        SELECT 2, p.row ->> 'id', p.row ->> 'name', p.row ->> 'phone'
        FROM n95_live.participants p WHERE p.row ->> 'user_id' = u.user_id::text) s
      ORDER BY s.pri, s.id LIMIT 1) r ON true
    LEFT JOIN n95_live._phones ph ON ph.user_id = u.user_id)
);
SQL
fi

restored -c 'DROP SCHEMA n25_live CASCADE' -c 'DROP SCHEMA IF EXISTS n95_live CASCADE' >/dev/null

echo "==> Checking the files the restored rows refer to..."
# table|column|bucket|how the column holds the file: a bucket path, or a
# public URL (.../storage/v1/object/public/<bucket>/<path>, as the app's
# getPublicUrl writes it). Restore tables only: keep-live rows are never
# written, so their files (feedback-images) do not concern the restore. A new
# file column needs a line here.
FILE_REFS="event_info_sections|image_path|event-info-images|path
events|logo_url|logos|url
officials|avatar_url|avatars|url
participants|avatar_url|avatars|url"
: >"$WORK/refs.sql"
while IFS='|' read -r TABLE COL BUCKET KIND; do
  [[ "$KEEP_LIVE" == *" $TABLE "* ]] && continue
  FILTER="$(grep "^$TABLE|" "$WORK/scope" | cut -d'|' -f2- || true)"
  [[ -z "$FILTER" ]] && continue
  [[ "$(restored -At -c "SELECT count(*) FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = '$TABLE' AND column_name = '$COL'")" == "1" ]] || continue
  if [[ "$KIND" == "url" ]]; then
    EXPR="substring(\"$COL\" from '/storage/v1/object/public/$BUCKET/(.+)\$')"
  else
    EXPR="\"$COL\""
  fi
  [[ -s "$WORK/refs.sql" ]] && echo "UNION" >>"$WORK/refs.sql"
  echo "SELECT '$BUCKET' AS bucket, $EXPR AS name FROM public.\"$TABLE\" WHERE $FILTER" >>"$WORK/refs.sql"
done <<<"$FILE_REFS"

: >"$WORK/files.json"
if [[ -s "$WORK/refs.sql" ]]; then
  # bucket|name, one per referenced file.
  restored -At -F'|' -c "SELECT DISTINCT bucket, name FROM ($(cat "$WORK/refs.sql")) s
                         WHERE coalesce(name, '') <> '' ORDER BY 1, 2" >"$WORK/refs"
  for BUCKET in $(cut -d'|' -f1 "$WORK/refs" | sort -u); do
    grep "^$BUCKET|" "$WORK/refs" | cut -d'|' -f2- >"$WORK/names"
    REFERENCED="$(wc -l <"$WORK/names" | tr -d ' ')"
    # Live, read-only, through storage.objects: no Storage credential needed.
    NAMES_LITERAL="$(restored -At -c "SELECT array_agg(name ORDER BY name)::text FROM (
        SELECT name FROM ($(cat "$WORK/refs.sql")) s WHERE bucket = '$BUCKET' AND coalesce(name, '') <> '') n")"
    MISSING_LIVE="$(live -At -v names="$NAMES_LITERAL" -v bucket="$BUCKET" -f - <<'SQL' | sed '/^$/d' | tail -n1
SELECT count(*) FROM unnest(:'names'::text[]) AS n(name)
WHERE NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = :'bucket' AND o.name = n.name);
SQL
)"
    MISSING_ARCHIVE="null"
    if [[ -n "${DIFF_STORAGE_DIR:-}" && -d "${DIFF_STORAGE_DIR}" ]]; then
      MISSING_ARCHIVE=0
      while IFS= read -r NAME; do
        [[ -f "${DIFF_STORAGE_DIR}/${BUCKET}/${NAME}" ]] || MISSING_ARCHIVE=$((MISSING_ARCHIVE + 1))
      done <"$WORK/names"
    fi
    echo "{\"bucket\": \"$BUCKET\", \"referenced\": $REFERENCED, \"missing_live\": $MISSING_LIVE, \"missing_from_archive\": $MISSING_ARCHIVE}" >>"$WORK/files.json"
  done
fi

echo "==> Writing the report..."
{
  echo '{'
  echo "\"tenant_id\": \"$TENANT\","
  echo "\"tenant_in_live\": $([[ "$LIVE_TENANT" == "1" ]] && echo true || echo false),"
  echo "\"generated_at\": \"$(date -u +%Y-%m-%dT%H:%M:%SZ)\","
  echo "\"slot\": \"${DIFF_SLOT:-}\","
  echo "\"source\": \"${DIFF_SOURCE:-}\","
  echo "\"source_etag\": \"${DIFF_SOURCE_ETAG:-}\","
  # N95: which preview made the list (the restore finds it by these), or, with
  # no list, that this report is the restore's own re-diff.
  if [[ -n "$LIST" ]]; then
    echo "\"preview_run_id\": \"$DIFF_RUN_ID\","
    echo "\"preview_run_attempt\": \"$DIFF_RUN_ATTEMPT\","
  else
    echo "\"made_by_restore\": true,"
  fi
  echo "\"archive_has_files\": $([[ -n "${DIFF_STORAGE_DIR:-}" && -d "${DIFF_STORAGE_DIR}" ]] && echo true || echo false),"
  echo "\"tables_new_in_live\": \"$NEW_IN_LIVE\","
  echo "\"new_in_live_fingerprints\": {$NEW_FINGERPRINTS},"
  echo "\"tables_unclassified\": \"$UNCLASSIFIED\","
  echo "\"tables_out_of_scope\": \"$OUT_OF_SCOPE\","
  echo "\"inbound_foreign_keys\": \"$INBOUND\","
  echo "\"tables\": [$(paste -sd, "$WORK/tables.json")],"
  echo "\"missing_users\": [$(paste -sd, "$WORK/dangling.json")],"
  echo "\"access\": $ACCESS,"
  echo "\"claim_conflicts_returning\": $CLAIMS_RETURNING,"
  echo "\"blocking\": [$(paste -sd, "$WORK/blocking.json")],"
  echo "\"files\": [$(paste -sd, "$WORK/files.json")]"
  echo '}'
} >"$OUT/report.json"

# The markdown is rendered from report.json by Postgres (already at hand)
# rather than jq, which the macOS rehearsal path may not have.
restored -At -v report="$(cat "$OUT/report.json")" <<'SQL' >"$OUT/report.md"
WITH r AS (SELECT :'report'::jsonb AS j),
t AS (SELECT x FROM r, jsonb_array_elements(j -> 'tables') AS x)
SELECT concat_ws(E'\n',
  '## Tenant restore preview (N25 step 2)',
  '',
  format('Tenant `%s`%s · slot %s%s · generated %s', j ->> 'tenant_id',
         CASE WHEN (j ->> 'tenant_in_live')::boolean THEN '' ELSE ' (**not in live: deleted since the backup**)' END,
         coalesce(nullif(j ->> 'slot', ''), '?'),
         CASE WHEN coalesce(j ->> 'source', '') = '' THEN '' ELSE format(' (`%s`)', j ->> 'source') END,
         j ->> 'generated_at'),
  '',
  'What restoring this tenant from the backup would do to live prod. **Nothing has been written.** Counts and ids only, never values.',
  '',
  '| Table | Backup | Live | Would add | Would remove | Would change | Changed columns |',
  '|---|--:|--:|--:|--:|--:|---|',
  (SELECT string_agg(format('| %s%s | %s | %s | %s | %s | %s | %s |',
      x ->> 'table',
      CASE WHEN (x ->> 'keep_live')::boolean THEN ' (kept live)' ELSE '' END,
      coalesce(x ->> 'backup_rows', '?'), coalesce(x ->> 'live_rows', '–'),
      coalesce(x ->> 'would_add', '–'), coalesce(x ->> 'would_remove', '–'), coalesce(x ->> 'would_change', '–'),
      CASE
        WHEN (x ->> 'missing_in_live')::boolean THEN 'table no longer exists in live'
        WHEN (x ->> 'no_primary_key')::boolean THEN 'no primary key: counts only'
        ELSE coalesce((SELECT string_agg(format('%s (%s)', k, v), ', ' ORDER BY k)
                       FROM jsonb_each_text(x -> 'changed_columns') AS c(k, v)), '')
             || CASE WHEN coalesce(x ->> 'columns_only_in_live', '') <> ''
                     THEN ' · new in live: ' || (x ->> 'columns_only_in_live') ELSE '' END
             || CASE WHEN coalesce(x ->> 'columns_only_in_backup', '') <> ''
                     THEN ' · dropped from live: ' || (x ->> 'columns_only_in_backup') ELSE '' END
      END), E'\n' ORDER BY x ->> 'table') FROM t),
  '',
  '(kept live): never restored, so these differences stay as they are (supabase/tenant-restore-tables.txt).',
  '',
  CASE WHEN jsonb_array_length(j -> 'missing_users') = 0
       THEN '**Users:** every user the backup refers to still exists in live.'
       ELSE '**Users deleted since the backup** (restored rows would point at them): ' ||
            (SELECT string_agg(format('%s.%s: %s', m ->> 'table', m ->> 'column', m ->> 'missing_users'), ', ')
             FROM jsonb_array_elements(j -> 'missing_users') AS m)
  END,
  '',
  CASE WHEN j -> 'access' IS NULL OR jsonb_typeof(j -> 'access') = 'null' THEN NULL
       ELSE format('**Access:** %s regain, %s lose, %s change role%s%s.',
                   jsonb_array_length(j -> 'access' -> 'regain'), jsonb_array_length(j -> 'access' -> 'lose'),
                   jsonb_array_length(j -> 'access' -> 'role_changes'),
                   CASE WHEN jsonb_typeof(j -> 'access' -> 'event_regain') = 'array'
                        THEN format('; %s regain an event, %s lose an event',
                                    jsonb_array_length(j -> 'access' -> 'event_regain'),
                                    jsonb_array_length(j -> 'access' -> 'event_lose'))
                        ELSE '' END,
                   CASE WHEN jsonb_typeof(j -> 'access' -> 'participant_event_regain') = 'array'
                        THEN format('; participants: %s regain an event, %s lose an event',
                                    jsonb_array_length(j -> 'access' -> 'participant_event_regain'),
                                    jsonb_array_length(j -> 'access' -> 'participant_event_lose'))
                        ELSE '' END) END,
  CASE WHEN jsonb_typeof(j -> 'claim_conflicts_returning') = 'number'
       THEN format('**Claim conflicts that come back:** %s', j ->> 'claim_conflicts_returning') END,
  CASE WHEN jsonb_array_length(j -> 'blocking') = 0 THEN NULL
       ELSE '**Blocking: live columns the restore cannot fill (NOT NULL, no default, not in the backup):** ' ||
            (SELECT string_agg(format('%s (%s)', b ->> 'table', b ->> 'columns'), ', ')
             FROM jsonb_array_elements(j -> 'blocking') AS b) END,
  CASE WHEN jsonb_array_length(j -> 'files') = 0 THEN NULL
       ELSE '**Files referenced by restored rows:** ' ||
            (SELECT string_agg(format('%s: %s referenced, %s missing live, %s missing from the archive',
                                      f ->> 'bucket', f ->> 'referenced', f ->> 'missing_live',
                                      coalesce(f ->> 'missing_from_archive', '?')), '; ')
             FROM jsonb_array_elements(j -> 'files') AS f)
            || CASE WHEN (j ->> 'archive_has_files')::boolean THEN '' ELSE ' (the archive has no files)' END END,
  CASE WHEN coalesce(j ->> 'tables_unclassified', '') = '' THEN NULL
       ELSE '**Not classified for restore** (add to supabase/tenant-restore-tables.txt): ' || (j ->> 'tables_unclassified') END,
  CASE WHEN coalesce(j ->> 'tables_new_in_live', '') = '' THEN NULL
       ELSE '**Tables created since the backup** (nothing to restore them from): ' || (j ->> 'tables_new_in_live') END,
  CASE WHEN coalesce(j ->> 'inbound_foreign_keys', '') = '' THEN NULL
       ELSE '**Foreign keys into the tenant''s tables from outside them:** ' || (j ->> 'inbound_foreign_keys') END,
  '',
  '<sub>Not the tenant''s, so not compared: ' || (j ->> 'tables_out_of_scope') || '</sub>'
) FROM r;
SQL

echo "==> Done: $OUT/report.md, $OUT/report.json"
