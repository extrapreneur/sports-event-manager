#!/usr/bin/env bash
# ==============================================================================
# scripts/ops/restore-tenant-files.sh
#
# N68e: after restore-tenant.sh committed, upload the Storage files that the
# tenant's restored rows point at and that are missing live. Plan:
# docs/plans/n68-tenant-restore-write-plan.md §N68e.
#
#   - Only files the tenant's rows reference (the hand-kept map below), only
#     paths under <tenant-id>/.
#   - Upload without upsert. A file that exists live is never touched.
#   - Never deletes anything.
#   - Avatar files of rows that list_gdpr_avatar_cleanup() lists are skipped:
#     the nightly cleanup would delete them again (N68 decision 9).
#   - Storage is not transactional: a partial upload is reported (exit 4),
#     never rolled back. Running this script again picks up what is still
#     missing; rerunning the whole restore workflow does too, but its new
#     snapshot replaces the undo point.
#
# USAGE:
#   scripts/ops/restore-tenant-files.sh <live-db> <tenant-id> <storage-dir> <out-dir>
#
#   <live-db>       the database the restore wrote to (localhost, or prod).
#                   Read only, after the commit: its rows are the restored rows.
#   <tenant-id>     the tenant's uuid.
#   <storage-dir>   the archive's Storage files, one folder per bucket
#                   (restored-storage-*/ from restore-prod-db.sh).
#   <out-dir>       must exist. Gets files.json (counts) and files-paths.txt
#                   (one "<status><TAB><bucket>/<path>" line per file).
#
# Environment:
#   SUPABASE_URL                 the project's API URL (same as the target).
#   SUPABASE_SERVICE_ROLE_KEY    its service role key. Passed to curl through a
#                                private header file, never on a command line.
#
# Exit codes: 0 done (counts may include "missing from backup"), 1 refused
# (nothing uploaded), 2 usage, 3 unexpected error, 4 some uploads failed (the
# rest were done; counts and path list are still written).
#
# OUTPUT: counts only on stdout and stderr, never a path, id or name: the
# workflow's log is public. Paths go to <out-dir>/files-paths.txt only.
# ==============================================================================

set -Eeuo pipefail
MAIN_PID=$BASHPID
on_unexpected_error() {
  [[ "$BASHPID" == "$MAIN_PID" ]] || return 0
  echo "ERROR: unexpected failure in restore-tenant-files.sh." >&2
  exit 3
}
trap on_unexpected_error ERR
export LC_ALL=C
umask 077

PROD_REF="rauvaxuypujbeintnnoe"

usage() {
  echo "Usage: $0 <live-db> <tenant-id> <storage-dir> <out-dir>" >&2
  exit 2
}
refuse() {
  echo "REFUSED: $*" >&2
  exit 1
}

[[ $# -eq 4 ]] || usage
LIVE="$1"
TENANT="$2"
STORAGE_DIR="$3"
OUT="$4"

if ! [[ "$TENANT" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]]; then
  refuse "tenant-id must be a lowercase uuid."
fi
[[ -d "$STORAGE_DIR" ]] || refuse "storage-dir is not a directory."
[[ -d "$OUT" ]] || refuse "out-dir is not a directory."
[[ -n "${SUPABASE_URL:-}" ]] || refuse "SUPABASE_URL is not set."
[[ -n "${SUPABASE_SERVICE_ROLE_KEY:-}" ]] || refuse "SUPABASE_SERVICE_ROLE_KEY is not set."

# ------------------------------------------------------------------------------
# Targets: an allowlist (localhost or the prod project), and the database and
# the API must be the same environment. Nothing has connected yet.
# ------------------------------------------------------------------------------
is_local_host() { [[ "$1" == "localhost" || "$1" == "127.0.0.1" || "$1" == "::1" ]]; }

# "user|host" of a postgres:// URL. Never echoes the URL (it holds the password).
parse_db() {
  local URL="$1" REST USERINFO HOSTPORT HOST USER
  [[ "$URL" =~ ^postgres(ql)?:// ]] || return 1
  REST="${URL#*://}"
  USERINFO=""
  if [[ "$REST" == *@* ]]; then
    USERINFO="${REST%@*}"
    REST="${REST##*@}"
  fi
  USER="${USERINFO%%:*}"
  HOSTPORT="${REST%%[/?]*}"
  if [[ "$HOSTPORT" == \[*\]* ]]; then
    HOST="${HOSTPORT%%]*}"
    HOST="${HOST#[}"
  else
    HOST="${HOSTPORT%%:*}"
  fi
  [[ -n "$HOST" ]] || return 1
  echo "${USER}|$(echo "$HOST" | tr '[:upper:]' '[:lower:]')"
}

DB_PARTS="$(parse_db "$LIVE")" || refuse "live-db must be a postgres:// or postgresql:// URL."
IFS='|' read -r DB_USER DB_HOST <<<"$DB_PARTS"
DB_ENV=""
if is_local_host "$DB_HOST"; then
  DB_ENV="local"
elif [[ "$DB_HOST" == "db.${PROD_REF}.supabase.co" ]]; then
  DB_ENV="prod"
elif [[ "$DB_HOST" == *.pooler.supabase.com && "$DB_USER" == *".${PROD_REF}" ]]; then
  DB_ENV="prod"
else
  refuse "live-db must be localhost or the prod project."
fi

API="${SUPABASE_URL%/}"
API_ENV=""
if [[ "$API" == "https://${PROD_REF}.supabase.co" ]]; then
  API_ENV="prod"
elif [[ "$API" =~ ^http://(localhost|127\.0\.0\.1)(:[0-9]+)?$ ]]; then
  API_ENV="local"
else
  refuse "SUPABASE_URL must be localhost or the prod project."
fi
[[ "$DB_ENV" == "$API_ENV" ]] || refuse "live-db and SUPABASE_URL are not the same environment."

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
# Windows (Git Bash): native psql and curl cannot open /tmp/... paths.
if command -v cygpath >/dev/null 2>&1; then
  WORK="$(cygpath -m "$WORK")"
fi
chmod 700 "$WORK"

# The key goes in a header file: -H @file keeps it off the process list.
printf 'Authorization: Bearer %s\napikey: %s\n' \
  "$SUPABASE_SERVICE_ROLE_KEY" "$SUPABASE_SERVICE_ROLE_KEY" >"$WORK/auth.hdr"

# ------------------------------------------------------------------------------
# What the restored rows reference. Read from live, after the commit.
#
# The column -> bucket map is hand-kept, as FILE_REFS in diff-tenant.sh is: a new
# file column needs a line here too. The columns hold a public URL
# (.../storage/v1/object/public/<bucket>/<path>, as getPublicUrl writes it)
# except event_info_sections.image_path, which holds the bucket path.
#   events.logo_url               logos
#   officials.avatar_url          avatars
#   participants.avatar_url       avatars
#   event_info_sections.image_path event-info-images
# A path is "due for GDPR removal" only when EVERY row that references it is
# listed by list_gdpr_avatar_cleanup().
# Output: bucket|path|gdpr (t/f), one per distinct file.
# The output is read line by line and split on '|'. A name holding a line
# break or a '|' could forge an extra line (image_path is free text a tenant
# admin writes, and the (.+) captures match line breaks too), so such a name
# is replaced by '!' here: the loop below counts it as ignored.
# ------------------------------------------------------------------------------
psql "$LIVE" -X -q -At -F'|' -v ON_ERROR_STOP=1 -v tid="$TENANT" -f - <<'SQL' | tr -d '\r' >"$WORK/refs"
SET default_transaction_read_only = on;
BEGIN READ ONLY;
WITH gdpr AS (
  SELECT row_kind, row_id FROM public.list_gdpr_avatar_cleanup()
),
refs AS (
  SELECT 'logos'::text AS bucket,
         substring(e.logo_url from '/storage/v1/object/public/logos/(.+)$') AS name,
         false AS gdpr
  FROM public.events e WHERE e.tenant_id = :'tid'
  UNION ALL
  SELECT 'avatars',
         substring(o.avatar_url from '/storage/v1/object/public/avatars/(.+)$'),
         EXISTS (SELECT 1 FROM gdpr g WHERE g.row_kind = 'official' AND g.row_id = o.id)
  FROM public.officials o WHERE o.tenant_id = :'tid'
  UNION ALL
  SELECT 'avatars',
         substring(p.avatar_url from '/storage/v1/object/public/avatars/(.+)$'),
         EXISTS (SELECT 1 FROM gdpr g WHERE g.row_kind = 'participant' AND g.row_id = p.id)
  FROM public.participants p WHERE p.tenant_id = :'tid'
  UNION ALL
  SELECT 'event-info-images', s.image_path, false
  FROM public.event_info_sections s WHERE s.tenant_id = :'tid'
)
SELECT bucket,
       CASE WHEN name ~ '[\r\n|]' THEN '!' ELSE name END,
       bool_and(gdpr)
FROM refs
WHERE coalesce(name, '') <> ''
GROUP BY 1, 2
ORDER BY 1, 2;
COMMIT;
SQL

content_type() {
  case "${1##*.}" in
    jpg | jpeg | JPG | JPEG) echo "image/jpeg" ;;
    png | PNG) echo "image/png" ;;
    webp | WEBP) echo "image/webp" ;;
    gif | GIF) echo "image/gif" ;;
    svg | SVG) echo "image/svg+xml" ;;
    *) echo "application/octet-stream" ;;
  esac
}

UPLOADED=0
ALREADY_LIVE=0
SKIPPED_GDPR=0
MISSING_BACKUP=0
FAILED=0
IGNORED=0
: >"$OUT/files-paths.txt"
note() { printf '%s\t%s\n' "$1" "$2" >>"$OUT/files-paths.txt"; }

while IFS='|' read -r BUCKET NAME GDPR; do
  [[ -n "$BUCKET" && -n "$NAME" ]] || continue
  REF="${BUCKET}/${NAME}"

  # Only a known bucket and a t/f flag, only this tenant's folder, and only
  # plain path characters: the path goes into a URL and a local file name.
  # Anything else is another tenant's file, an external URL, or not something
  # the app writes.
  if [[ "$BUCKET" != "logos" && "$BUCKET" != "avatars" && "$BUCKET" != "event-info-images" ]] ||
    [[ "$GDPR" != "t" && "$GDPR" != "f" ]] ||
    [[ "$NAME" != "${TENANT}/"* || "$NAME" == *".."* ||
    ! "$NAME" =~ ^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)+$ ]]; then
    IGNORED=$((IGNORED + 1))
    note "ignored" "$REF"
    continue
  fi

  # Decision 9: the nightly cleanup would remove it again.
  if [[ "$GDPR" == "t" ]]; then
    SKIPPED_GDPR=$((SKIPPED_GDPR + 1))
    note "skipped: due for GDPR removal" "$REF"
    continue
  fi

  URL="${API}/storage/v1/object/${BUCKET}/${NAME}"

  # Live already has it: leave it alone.
  CODE="$(curl -sS -o /dev/null -w '%{http_code}' -I -H "@$WORK/auth.hdr" "$URL" 2>/dev/null)" || CODE="000"
  if [[ "$CODE" == "200" ]]; then
    ALREADY_LIVE=$((ALREADY_LIVE + 1))
    note "already live" "$REF"
    continue
  fi
  if [[ "$CODE" != "400" && "$CODE" != "404" ]]; then
    FAILED=$((FAILED + 1))
    note "failed: could not check live (HTTP ${CODE})" "$REF"
    continue
  fi

  FILE="${STORAGE_DIR}/${BUCKET}/${NAME}"
  if [[ ! -f "$FILE" ]]; then
    MISSING_BACKUP=$((MISSING_BACKUP + 1))
    note "missing from backup" "$REF"
    continue
  fi

  # No x-upsert: if the file appeared since the check above, Storage refuses
  # the upload and nothing is overwritten.
  CODE="$(curl -sS -o "$WORK/upload-body" -w '%{http_code}' -X POST \
    -H "@$WORK/auth.hdr" -H "x-upsert: false" -H "Content-Type: $(content_type "$NAME")" \
    --data-binary "@${FILE}" "$URL" 2>/dev/null)" || CODE="000"
  if [[ "$CODE" == "200" ]]; then
    UPLOADED=$((UPLOADED + 1))
    note "uploaded" "$REF"
  elif [[ "$CODE" == "409" ]] || { [[ "$CODE" == "400" ]] && grep -qiE 'duplicate|already exists' "$WORK/upload-body"; }; then
    ALREADY_LIVE=$((ALREADY_LIVE + 1))
    note "already live" "$REF"
  else
    FAILED=$((FAILED + 1))
    note "failed: upload refused (HTTP ${CODE})" "$REF"
  fi
done <"$WORK/refs"

printf '{"uploaded": %d, "already_live": %d, "skipped_gdpr": %d, "missing_from_backup": %d, "failed": %d, "ignored": %d}\n' \
  "$UPLOADED" "$ALREADY_LIVE" "$SKIPPED_GDPR" "$MISSING_BACKUP" "$FAILED" "$IGNORED" >"$OUT/files.json"

echo "Files: uploaded ${UPLOADED}, already live ${ALREADY_LIVE}, skipped (due for GDPR removal) ${SKIPPED_GDPR}, missing from backup ${MISSING_BACKUP}, failed ${FAILED}, ignored (not a plain path in the tenant folder) ${IGNORED}."
if [[ "$FAILED" -gt 0 ]]; then
  echo "ERROR: ${FAILED} file(s) could not be restored. The database restore is not affected. Upload the missing files by hand: a rerun of the restore workflow takes a new snapshot that replaces the undo point." >&2
  exit 4
fi
exit 0
