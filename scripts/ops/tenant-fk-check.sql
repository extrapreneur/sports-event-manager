-- ==============================================================================
-- scripts/ops/tenant-fk-check.sql
--
-- N68c step 8: the restore's last check before COMMIT. The write runs with
-- session_replication_role = replica, which also switches off foreign-key
-- enforcement (FKs are triggers). This file does the check Postgres skipped:
-- every foreign key whose child is a public table, parent in any schema
-- (auth.users included), over the WHOLE child table, every tenant
-- (decided 2026-12-17).
--
-- tenant-orphans.sql runs first and already fixes or refuses every orphan, so
-- this should never fire. It is the second safety net: if it does, the orphan
-- step has a bug, or prod held a broken link before the restore (FKs are
-- enforced on every normal write, so it should have none). Either way the
-- restore refuses and writes nothing.
--
-- Only FKs need this: NOT NULL, CHECK and UNIQUE are enforced whatever
-- session_replication_role says.
--
-- Raises one error listing every broken constraint with a count. Never
-- values: the rows hold names and phone numbers.
-- ==============================================================================

DO $fkcheck$
DECLARE
  fk record;
  join_cond text;
  not_null text;
  n bigint;
  broken text[] := '{}';
BEGIN
  FOR fk IN
    SELECT con.conname, c.relname AS child, pn.nspname AS parent_schema, p.relname AS parent,
           con.confmatchtype,
           (SELECT array_agg(a.attname ORDER BY k.ord)
              FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum) AS child_cols,
           (SELECT array_agg(a.attname ORDER BY k.ord)
              FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum) AS parent_cols
    FROM pg_constraint con
    JOIN pg_class c ON c.oid = con.conrelid
    JOIN pg_namespace cn ON cn.oid = c.relnamespace
    JOIN pg_class p ON p.oid = con.confrelid
    JOIN pg_namespace pn ON pn.oid = p.relnamespace
    WHERE con.contype = 'f' AND cn.nspname = 'public'
    ORDER BY con.conname
  LOOP
    -- MATCH SIMPLE is the only kind handled: under it a row with any FK
    -- column null is not checked. MATCH FULL would need its own rule.
    IF fk.confmatchtype <> 's' THEN
      RAISE EXCEPTION 'Refused: % is not MATCH SIMPLE; the integrity check does not handle it.', fk.conname;
    END IF;

    SELECT string_agg(format('p.%I = c.%I', pc, cc), ' AND '),
           string_agg(format('c.%I IS NOT NULL', cc), ' AND ')
      INTO join_cond, not_null
      FROM unnest(fk.child_cols, fk.parent_cols) AS x(cc, pc);

    EXECUTE format('SELECT count(*) FROM public.%I c WHERE %s AND NOT EXISTS (SELECT 1 FROM %I.%I p WHERE %s)',
                   fk.child, not_null, fk.parent_schema, fk.parent, join_cond)
      INTO n;
    IF n > 0 THEN
      broken := broken || format('%s (%s)', fk.conname, n);
    END IF;
  END LOOP;

  IF cardinality(broken) > 0 THEN
    RAISE EXCEPTION 'Refused: integrity check failed, rows without their parent: %. Nothing was written.',
      array_to_string(broken, ', ');
  END IF;
END
$fkcheck$;
