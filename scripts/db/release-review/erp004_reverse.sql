-- ERP004 release-review draft. Execute only in a single transaction after isolated validation.
-- This changes only the two raw warehouse writers; it never backfills historical balances.
-- Reversing stops future dual writes; it does not overwrite balances already projected correctly.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '20s';
DO $erp004$
DECLARE
  target record;
  stored record;
  body text;
  next_body text;
  eol text;
  splice text;
  anchor constant text := '      updated_at=now();';
  projection constant text := $projection$

  INSERT INTO private.raw_warehouse_balances_v2(
    branch_id,warehouse_id,raw_material_id,quantity,updated_at
  )
  SELECT p_branch_id,p_warehouse_id,p_raw_material_id,
         COALESCE(pg_catalog.sum(b.quantity),0),pg_catalog.clock_timestamp()
  FROM public.raw_material_batches b
  WHERE b.branch_id=p_branch_id AND b.warehouse_id=p_warehouse_id
    AND b.raw_material_id=p_raw_material_id
  ON CONFLICT(branch_id,warehouse_id,raw_material_id) DO UPDATE
    SET quantity=EXCLUDED.quantity,updated_at=EXCLUDED.updated_at;
$projection$;
  kitchen constant regprocedure := 'private.consume_kitchen_raw_without_fifo_v1(uuid,uuid,uuid,numeric,uuid,text,uuid)'::regprocedure;
  kitchen_hash constant text := 'f91e8b254d8da6b1a935be2a8546c0e9';
  expected_acl constant text[] := ARRAY['postgres=X/postgres','service_role=X/postgres'];
BEGIN
  IF current_user <> 'postgres'
    OR pg_catalog.md5(pg_catalog.pg_get_functiondef(kitchen)) IS DISTINCT FROM kitchen_hash
    OR pg_catalog.has_function_privilege('anon',kitchen,'EXECUTE')
    OR pg_catalog.has_function_privilege('authenticated',kitchen,'EXECUTE')
  THEN RAISE EXCEPTION 'ERP004_HOSTED_BASELINE_DRIFT'; END IF;

  FOR target IN SELECT * FROM (VALUES
    ('public._raw_add(uuid,uuid,uuid,numeric,numeric,text,date,date,text,text,uuid,text,uuid)', '0d1de6b8c8c9dd4764329fa7adfb7042', 'a604719308b7ad66592aa9c4f37663b8', false),
    ('public._raw_remove_fifo(uuid,uuid,uuid,numeric,text,text,uuid,text,uuid,boolean)', 'eae018acf5f6ea20166de9e94708918d', '876ac3c5709b589437a23bfeb4a0a7e1', true)
  ) AS t(signature, before_hash, after_hash, crlf)
  LOOP
    SELECT p.oid, p.prosecdef, pg_catalog.pg_get_userbyid(p.proowner) AS owner_name,
           ARRAY(SELECT a::text FROM unnest(p.proacl) a ORDER BY 1) AS acl
      INTO STRICT stored
      FROM pg_catalog.pg_proc p WHERE p.oid = target.signature::regprocedure;
    body := pg_catalog.pg_get_functiondef(stored.oid);
    IF pg_catalog.md5(body) IS DISTINCT FROM target.before_hash
      OR stored.owner_name <> 'postgres' OR stored.prosecdef OR stored.acl IS DISTINCT FROM expected_acl
      OR pg_catalog.has_function_privilege('anon',stored.oid,'EXECUTE')
      OR pg_catalog.has_function_privilege('authenticated',stored.oid,'EXECUTE')
    THEN RAISE EXCEPTION 'ERP004_WRITER_BASELINE_DRIFT: %', target.signature; END IF;

    eol := CASE WHEN target.crlf THEN chr(13)||chr(10) ELSE chr(10) END;
    splice := anchor || replace(projection,chr(10),eol);
    next_body := replace(body,splice,anchor);
    IF pg_catalog.md5(next_body) IS DISTINCT FROM target.after_hash
    THEN RAISE EXCEPTION 'ERP004_PATCH_HASH_MISMATCH: %', target.signature; END IF;

    EXECUTE next_body;
    IF pg_catalog.md5(pg_catalog.pg_get_functiondef(stored.oid)) IS DISTINCT FROM target.after_hash
      OR NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc p WHERE p.oid = stored.oid
          AND NOT p.prosecdef AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
          AND ARRAY(SELECT a::text FROM unnest(p.proacl) a ORDER BY 1) = expected_acl
      )
      OR pg_catalog.has_function_privilege('anon',stored.oid,'EXECUTE')
      OR pg_catalog.has_function_privilege('authenticated',stored.oid,'EXECUTE')
    THEN RAISE EXCEPTION 'ERP004_POSTCHANGE_DRIFT: %', target.signature; END IF;
  END LOOP;

  IF pg_catalog.md5(pg_catalog.pg_get_functiondef(kitchen)) IS DISTINCT FROM kitchen_hash
  THEN RAISE EXCEPTION 'ERP004_KITCHEN_MUST_STAY_UNCHANGED'; END IF;
END
$erp004$;
