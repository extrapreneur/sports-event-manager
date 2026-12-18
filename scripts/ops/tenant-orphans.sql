-- ==============================================================================
-- scripts/ops/tenant-orphans.sql
--
-- N68c step 7: after the restore's deletes and copies, apply each foreign
-- key's ON DELETE action by hand to rows whose parent is gone. The restore
-- runs with session_replication_role = replica, so Postgres fires neither
-- triggers nor FK actions; this file does what the cascades would have done.
--
-- Where orphans come from:
--   - a live row the restore deleted that is not in the backup (an
--     announcement created since: its sms_queue rows go, decision 2);
--   - a restored row pointing at a user deleted since the backup
--     (officials.user_id is nulled, user_roles rows go, decision 8).
--
-- RULES
--   - Every FK whose child is a public table, any parent (public or
--     auth.users), over the WHOLE child table.
--   - An orphan outside the restored tenant refuses the whole restore: a
--     cascade would change another tenant silently, against "the other
--     tenants are untouched" (decided 2026-12-17).
--   - confdeltype c -> delete the orphans. n -> null only the
--     confdelsetcols columns, or every FK column when that list is empty
--     (event_distances_stage_tenant_fkey nulls stage_id, never tenant_id).
--     a, r, d -> refuse as unsupported (none exist today).
--   - Repeat until a pass changes nothing: a cascaded delete can orphan
--     rows further down.
--
-- REQUIRES, in the same session (restore-tenant.sh creates both):
--   pg_temp.n68_scope (tbl text, filter text)
--     the tenant's tables in live and how to select its rows (tenant-scope.sql).
--     A table not listed is outside the tenant.
--   pg_temp.n68_orphans (conname text, child text, action text, rows bigint)
--     empty; this file adds one row per FK that changed rows, per pass.
--
-- Errors name the constraint and a count, never values.
-- ==============================================================================

DO $orphans$
DECLARE
  fk record;
  pass int := 0;
  pass_changed bigint;
  n bigint;
  outside bigint;
  join_cond text;
  not_null text;
  orphan_where text;
  scope_filter text;
  set_list text;
BEGIN
  LOOP
    pass := pass + 1;
    IF pass > 50 THEN
      RAISE EXCEPTION 'orphan cascade did not settle after 50 passes';
    END IF;
    pass_changed := 0;

    FOR fk IN
      SELECT con.conname, con.confdeltype,
             c.relname AS child, pn.nspname AS parent_schema, p.relname AS parent,
             (SELECT array_agg(a.attname ORDER BY k.ord)
                FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
                JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum) AS child_cols,
             (SELECT array_agg(a.attname ORDER BY k.ord)
                FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
                JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum) AS parent_cols,
             (SELECT array_agg(a.attname ORDER BY a.attname)
                FROM unnest(con.confdelsetcols) AS s(attnum)
                JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = s.attnum) AS set_cols
      FROM pg_constraint con
      JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace cn ON cn.oid = c.relnamespace
      JOIN pg_class p ON p.oid = con.confrelid
      JOIN pg_namespace pn ON pn.oid = p.relnamespace
      WHERE con.contype = 'f' AND cn.nspname = 'public'
      ORDER BY con.conname
    LOOP
      -- MATCH SIMPLE (every FK here): a row with any FK column null is not
      -- checked, so it is never an orphan.
      SELECT string_agg(format('p.%I = c.%I', pc, cc), ' AND '),
             string_agg(format('c.%I IS NOT NULL', cc), ' AND ')
        INTO join_cond, not_null
        FROM unnest(fk.child_cols, fk.parent_cols) AS x(cc, pc);
      orphan_where := format('%s AND NOT EXISTS (SELECT 1 FROM %I.%I p WHERE %s)',
                             not_null, fk.parent_schema, fk.parent, join_cond);

      EXECUTE format('SELECT count(*) FROM public.%I c WHERE %s', fk.child, orphan_where) INTO n;
      CONTINUE WHEN n = 0;

      -- Whose rows are they? The tenant's filter, evaluated on the row now.
      -- NULL (e.g. tenant_id null) counts as outside.
      SELECT s.filter INTO scope_filter FROM pg_temp.n68_scope s WHERE s.tbl = fk.child;
      IF scope_filter IS NULL THEN
        outside := n;
      ELSE
        EXECUTE format('SELECT count(*) FROM public.%I c WHERE %s AND NOT coalesce((%s), false)',
                       fk.child, orphan_where, scope_filter) INTO outside;
      END IF;
      IF outside > 0 THEN
        RAISE EXCEPTION 'Refused: % row(s) outside the tenant would lose their parent through %. Nothing was written.',
          outside, fk.conname;
      END IF;

      IF fk.confdeltype = 'c' THEN
        EXECUTE format('DELETE FROM public.%I AS c WHERE %s', fk.child, orphan_where);
      ELSIF fk.confdeltype = 'n' THEN
        SELECT string_agg(format('%I = NULL', col), ', ')
          INTO set_list
          FROM unnest(coalesce(fk.set_cols, fk.child_cols)) AS col;
        EXECUTE format('UPDATE public.%I AS c SET %s WHERE %s', fk.child, set_list, orphan_where);
      ELSE
        RAISE EXCEPTION 'Refused: % has ON DELETE action %, which the restore does not handle.',
          fk.conname, fk.confdeltype;
      END IF;
      GET DIAGNOSTICS n = ROW_COUNT;

      INSERT INTO pg_temp.n68_orphans
      VALUES (fk.conname, fk.child, CASE fk.confdeltype WHEN 'c' THEN 'deleted' ELSE 'nulled' END, n);
      pass_changed := pass_changed + n;
    END LOOP;

    EXIT WHEN pass_changed = 0;
  END LOOP;
END
$orphans$;
