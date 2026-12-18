-- ==============================================================================
-- scripts/ops/tenant-fingerprint.sql
--
-- N68: one md5 over one tenant's rows of one table, so the restore can tell
-- whether live changed since the preview. The preview (diff-tenant.sh) stores
-- it per restore table as live_fingerprint; the write (restore-tenant.sh)
-- recomputes it inside its transaction and refuses on a mismatch. Both run
-- THIS file, so they compute it identically.
--
-- USAGE (psql variables; prints one md5):
--   psql <db> -X -At -v table=events \
--     -v filter="tenant_id = '<uuid>'" -v order_by='"id"' -f tenant-fingerprint.sql
--
--   table     the public table.
--   filter    the tenant's rows: the filter scripts/ops/tenant-scope.sql gives.
--   order_by  the primary key column list, quoted ("id" or "a","b").
--
-- INSIDE ANOTHER psql RUN (the write's single transaction): set
-- fingerprint_gset, then \i this file. The md5 is stored in the psql variable
-- fingerprint_md5 instead of printed:
--   \set fingerprint_gset 1
--   \i tenant-fingerprint.sql
--   SELECT :'fingerprint_md5' = :'expected' AS fp_ok \gset
-- A \gset after the \i does not work: psql runs the query when the included
-- file ends, so the file itself has to end with the \gset.
--
-- Every column of the live row, in the table's own column order (row-to-text
-- of the whole row), ordered by primary key. Equal counts are not equal data;
-- this is. The value only means something compared with another fingerprint
-- of the same table in the same database: column order and text formats are
-- that database's.
-- ==============================================================================

SELECT md5(coalesce(string_agg(t::text, E'\n' ORDER BY :order_by), ''))
FROM public.:"table" AS t
WHERE :filter
\if :{?fingerprint_gset}
\gset fingerprint_
\else
\g
\endif
