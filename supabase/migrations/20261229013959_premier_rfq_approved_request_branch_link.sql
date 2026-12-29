-- Premier procurement: authoritatively validate an approved request link before
-- numbering or inserting an RFQ. No data rewrite, no grant or role changes,
-- and no change to existing actor checks. Also repair the standalone RFQ
-- JSONB item loop without changing its fields or validation semantics.
-- Only the exact reviewed predecessor may be amended; drift fails closed.
DO $migration$
DECLARE
  v_oid regprocedure := to_regprocedure('public.create_rfq(uuid,uuid,date,text,jsonb)');
  v_before pg_catalog.pg_proc%ROWTYPE;
  v_after pg_catalog.pg_proc%ROWTYPE;
  v_def text;
  v_changed text;
  v_anchor constant text := $anchor$    v_number := (public.next_document_number('rfq')->>'number')::text;$anchor$;
  v_guard constant text := $guard$    -- A linked request is valid only for the authorized form branch while approved.
    -- Keep its status/branch stable until RFQ creation completes. A missing,
    -- stale or mismatched request has the same business error and no side effects.
    IF p_request_id IS NOT NULL THEN
      IF NOT COALESCE(public.user_may_access_branch(p_branch_id), false) THEN
        RETURN jsonb_build_object('success', false, 'error', 'NOT_ALLOWED');
      END IF;
      PERFORM 1
      FROM public.purchase_requests AS req
      WHERE req.id = p_request_id
        AND req.branch_id = p_branch_id
        AND req.status = 'approved'
      FOR SHARE OF req;
      IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'INVALID_PURCHASE_REQUEST_LINK');
      END IF;
    ELSIF p_items IS NOT NULL AND jsonb_array_length(p_items) > 0 THEN
      IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_items) AS input(value)
        WHERE (input.value->>'product_id') IS NULL AND (input.value->>'raw_material_id') IS NULL
      ) THEN
        RETURN jsonb_build_object('success', false, 'error', 'ITEM_MISSING_TYPE');
      END IF;
    END IF;

$guard$;
  v_old_decl constant text := $decl$  v_item record;$decl$;
  v_new_decl constant text := $decl$  v_item record;
  v_input jsonb;$decl$;
  v_old_items constant text := $items$      FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
      LOOP
        IF (v_item->>'product_id') IS NULL AND (v_item->>'raw_material_id') IS NULL THEN
          RETURN jsonb_build_object('success', false, 'error', 'ITEM_MISSING_TYPE');
        END IF;
        INSERT INTO public.rfq_items (rfq_id, product_id, raw_material_id, quantity, unit_name, notes)
        VALUES (v_rfq_id,
          NULLIF(v_item->>'product_id', '')::uuid,
          NULLIF(v_item->>'raw_material_id', '')::uuid,
          COALESCE((v_item->>'quantity')::numeric, 0),
          COALESCE(NULLIF(v_item->>'unit_name', ''), 'piece'),
          NULLIF(v_item->>'notes', ''));
        v_rows := v_rows + 1;
      END LOOP;$items$;
  v_new_items constant text := $items$      FOR v_input IN SELECT value FROM jsonb_array_elements(p_items) AS input(value)
      LOOP
        INSERT INTO public.rfq_items (rfq_id, product_id, raw_material_id, quantity, unit_name, notes)
        VALUES (v_rfq_id,
          NULLIF(v_input->>'product_id', '')::uuid,
          NULLIF(v_input->>'raw_material_id', '')::uuid,
          COALESCE((v_input->>'quantity')::numeric, 0),
          COALESCE(NULLIF(v_input->>'unit_name', ''), 'piece'),
          NULLIF(v_input->>'notes', ''));
        v_rows := v_rows + 1;
      END LOOP;$items$;
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'RFQ_LINK_MIGRATION: reviewed function missing';
  END IF;
  SELECT * INTO STRICT v_before FROM pg_catalog.pg_proc WHERE oid = v_oid;
  IF md5(btrim(replace(v_before.prosrc, E'\r\n', E'\n'), E' \t\r\n')) <> 'c982de390b1ff3d5f7fa59796239627c'
     OR pg_catalog.pg_get_userbyid(v_before.proowner) <> 'postgres'
     OR v_before.prosecdef IS DISTINCT FROM true
     OR v_before.provolatile <> 'v'
     OR v_before.proparallel <> 'u'
     OR v_before.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
     OR v_before.proacl IS NULL
     OR cardinality(v_before.proacl) <> 3
     OR NOT (v_before.proacl @> ARRAY['postgres=X/postgres', 'authenticated=X/postgres', 'service_role=X/postgres']::aclitem[]) THEN
    RAISE EXCEPTION 'RFQ_LINK_MIGRATION: reviewed body or metadata differs';
  END IF;
  v_def := pg_catalog.pg_get_functiondef(v_oid);
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) <> length(v_anchor)
     OR (length(v_def) - length(replace(v_def, v_old_decl, ''))) <> length(v_old_decl)
     OR (length(v_def) - length(replace(v_def, v_old_items, ''))) <> length(v_old_items) THEN
    RAISE EXCEPTION 'RFQ_LINK_MIGRATION: expected insertion point differs';
  END IF;
  v_changed := replace(replace(replace(v_def, v_anchor, v_guard || v_anchor), v_old_decl, v_new_decl), v_old_items, v_new_items);
  EXECUTE v_changed;
  SELECT * INTO STRICT v_after FROM pg_catalog.pg_proc WHERE oid = v_oid;
  IF md5(btrim(replace(v_after.prosrc, E'\r\n', E'\n'), E' \t\r\n')) <> '249e049d52d9b46147fb7129db910a74'
     OR v_after.proowner IS DISTINCT FROM v_before.proowner
     OR v_after.prosecdef IS DISTINCT FROM v_before.prosecdef
     OR v_after.provolatile IS DISTINCT FROM v_before.provolatile
     OR v_after.proparallel IS DISTINCT FROM v_before.proparallel
     OR v_after.proconfig IS DISTINCT FROM v_before.proconfig
     OR v_after.proacl IS DISTINCT FROM v_before.proacl THEN
    RAISE EXCEPTION 'RFQ_LINK_MIGRATION: guarded body or metadata parity failed';
  END IF;
END;
$migration$;
