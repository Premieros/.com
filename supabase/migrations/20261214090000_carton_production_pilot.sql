-- Carton-only work stages attached to native production orders.
CREATE TABLE private.carton_production_runs (
 order_id uuid PRIMARY KEY REFERENCES public.production_orders(id) ON DELETE RESTRICT,
 recipe_id uuid NOT NULL,
 recipe_yield numeric NOT NULL CHECK (recipe_yield > 0),
 recipe_snapshot jsonb NOT NULL,
 phase text NOT NULL DEFAULT 'planned' CHECK (phase IN ('planned','printed','cut','completed')),
 printed_at timestamptz, printed_by uuid,
 cut_at timestamptz, cut_by uuid,
 actual_quantity numeric(14,4) CHECK (actual_quantity > 0),
 completed_by uuid,
 waste jsonb
);
ALTER TABLE private.carton_production_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.carton_production_runs FROM PUBLIC,anon,authenticated;

CREATE FUNCTION private.is_carton_production_order(p_order_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS (SELECT 1 FROM private.carton_production_runs c
   JOIN public.production_orders o ON o.id=c.order_id
   WHERE c.order_id=p_order_id AND public.user_may_access_branch(o.branch_id) IS TRUE)
$$;
REVOKE ALL ON FUNCTION private.is_carton_production_order(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION private.is_carton_production_order(uuid) TO authenticated;

CREATE POLICY carton_workflow_no_direct_update ON public.production_orders
 AS RESTRICTIVE FOR UPDATE TO authenticated
 USING (NOT private.is_carton_production_order(id))
 WITH CHECK (NOT private.is_carton_production_order(id));
CREATE POLICY carton_workflow_no_direct_delete ON public.production_orders
 AS RESTRICTIVE FOR DELETE TO authenticated
 USING (NOT private.is_carton_production_order(id));


CREATE FUNCTION private.is_carton_production_branch(p_branch_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS (
   SELECT 1 FROM public.branches b JOIN public.organizations o ON o.id=b.organization_id
   WHERE b.id=p_branch_id AND b.is_active AND o.is_active
   AND COALESCE(NULLIF(o.business_profile->>'preset_key',''),o.business_type::text)='carton_manufacturing'
 )
$$;
REVOKE ALL ON FUNCTION private.is_carton_production_branch(uuid) FROM PUBLIC,anon,authenticated;

-- Keep original production order contract and accounting, replace raw FIFO consumption.
CREATE OR REPLACE FUNCTION public.complete_production_order(p_order_id uuid, p_waste jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_order record;
  v_run private.carton_production_runs%ROWTYPE;
  v_recipe_id uuid;
  v_recipe_yield numeric(14,4);
  v_factor numeric(14,4);
  v_item record;
  v_waste_item jsonb;
  v_req numeric(14,4);
  v_res jsonb;
  v_short numeric(14,4);
  v_cost numeric(14,2) := 0;
  v_unit_cost numeric(12,2) := 0;
  v_lines jsonb := '[]'::jsonb;
BEGIN
  BEGIN
    IF NOT is_pos_admin() AND NOT can_permission('production.manage') THEN
      RETURN jsonb_build_object('success', false, 'error', 'NOT_ALLOWED');
    END IF;

    SELECT * INTO v_order
    FROM public.production_orders
    WHERE id = p_order_id
    FOR UPDATE;

    IF v_order.id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'ORDER_NOT_FOUND');
    END IF;

    SELECT * INTO v_run FROM private.carton_production_runs WHERE order_id=v_order.id;
    IF v_run.order_id IS NOT NULL AND (
      auth.uid() IS NULL OR public.user_may_access_branch(v_order.branch_id) IS NOT TRUE
      OR NOT private.is_carton_production_branch(v_order.branch_id)
      OR v_run.actual_quantity IS NULL OR v_run.phase <> 'cut'
    ) THEN
      RETURN jsonb_build_object('success',false,'error','CARTON_COMPLETION_REQUIRES_WORKFLOW');
    END IF;

    IF v_order.status NOT IN ('planned', 'in_progress') THEN
      RETURN jsonb_build_object('success', false, 'error', 'INVALID_STATUS', 'status', v_order.status);
    END IF;

    IF v_order.warehouse_id IS NULL THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'WAREHOUSE_REQUIRED',
        'detail', 'Assign an output warehouse to the production order before completing it.'
      );
    END IF;

    IF v_run.order_id IS NOT NULL THEN
      v_recipe_id := v_run.recipe_id;
      v_recipe_yield := v_run.recipe_yield;
    ELSE
      SELECT id, yield_quantity INTO v_recipe_id,v_recipe_yield
      FROM public.recipes
      WHERE product_id = v_order.product_id AND branch_id = v_order.branch_id AND is_active
      ORDER BY updated_at DESC LIMIT 1;
    END IF;
    IF v_recipe_id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'NO_RECIPE', 'product_id', v_order.product_id);
    END IF;

    v_factor := v_order.quantity / COALESCE(v_recipe_yield, 1);
    IF v_run.order_id IS NOT NULL THEN
      v_order.quantity := v_run.actual_quantity;
    END IF;
    FOR v_item IN
      SELECT ri.raw_material_id,ri.quantity FROM public.recipe_items ri
      WHERE v_run.order_id IS NULL AND ri.recipe_id=v_recipe_id
      UNION ALL
      SELECT raw_material_id,quantity
      FROM jsonb_to_recordset(COALESCE(v_run.recipe_snapshot,'[]'::jsonb))
        AS snapshot(raw_material_id uuid,quantity numeric)
    LOOP
      v_req := COALESCE(v_item.quantity, 0) * v_factor;
      IF v_req <= 0 THEN
        CONTINUE;
      END IF;

      v_res := private.apply_unified_raw_movement_v1(
        gen_random_uuid(),v_order.branch_id,v_order.warehouse_id,v_item.raw_material_id,
        -v_req,'production','production_order',v_order.id,v_order.order_number,auth.uid(),false
      );

      IF COALESCE((v_res->>'success')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION 'PRODUCTION_MOVEMENT_FAILED: %',v_res;
      END IF;

      v_short := COALESCE((v_res->>'shortage')::numeric, 0);
      IF v_short > 0 THEN
        RETURN jsonb_build_object(
          'success', false,
          'error', 'INSUFFICIENT_RAW',
          'raw_material_id', v_item.raw_material_id,
          'required', v_req,
          'available', v_req - v_short,
          'detail', 'Not enough raw material to complete production. The order was not completed.'
        );
      END IF;

      v_cost := v_cost + abs(COALESCE((v_res->>'total_cost')::numeric, 0));
    END LOOP;

    IF p_waste IS NOT NULL AND jsonb_array_length(p_waste) > 0 THEN
      FOR v_waste_item IN
        SELECT *
        FROM jsonb_array_elements(p_waste)
      LOOP
        v_req := COALESCE((v_waste_item->>'quantity')::numeric, 0);
        IF v_req <= 0 THEN
          CONTINUE;
        END IF;

        v_res := private.apply_unified_raw_movement_v1(
          gen_random_uuid(),v_order.branch_id,v_order.warehouse_id,
          (v_waste_item->>'raw_material_id')::uuid,-v_req,
          'waste','production_order',v_order.id,v_order.order_number,auth.uid(),false
        );

        IF COALESCE((v_res->>'success')::boolean, false) IS NOT TRUE THEN
          RAISE EXCEPTION 'PRODUCTION_WASTE_FAILED: %',v_res;
        END IF;

        IF v_run.order_id IS NOT NULL AND COALESCE((v_res->>'shortage')::numeric,0)>0 THEN
          RAISE EXCEPTION 'PRODUCTION_WASTE_INSUFFICIENT_RAW';
        END IF;
        v_cost := v_cost + abs(COALESCE((v_res->>'total_cost')::numeric, 0));

        INSERT INTO public.production_waste(
          order_id, branch_id, raw_material_id, quantity, reason
        ) VALUES (
          v_order.id,
          v_order.branch_id,
          (v_waste_item->>'raw_material_id')::uuid,
          v_req,
          COALESCE(v_waste_item->>'reason', 'إنتاج')
        );
      END LOOP;
    END IF;

    v_unit_cost := CASE
      WHEN v_order.quantity > 0 THEN round(v_cost / v_order.quantity, 2)
      ELSE 0
    END;

    v_res := public._product_inv_add(
      v_order.product_id,
      v_order.warehouse_id,
      v_order.branch_id,
      v_order.quantity,
      v_unit_cost,
      v_order.batch_number,
      CURRENT_DATE,
      NULL,
      'production',
      'production_order',
      v_order.id,
      v_order.order_number,
      auth.uid()
    );

    IF COALESCE((v_res->>'success')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'PRODUCTION_FINISHED_GOODS_FAILED: %',v_res;
    END IF;

    UPDATE public.production_orders
    SET status = 'completed',
        total_cost = v_cost,
        completed_at = now()
    WHERE id = v_order.id;

    IF v_cost > 0 THEN
      v_lines := v_lines
        || jsonb_build_object('account_key','wip','debit',v_cost,'credit',0,'note',v_order.order_number)
        || jsonb_build_object('account_key','inventory_rm','debit',0,'credit',v_cost,'note',v_order.order_number)
        || jsonb_build_object('account_key','inventory_fg','debit',v_cost,'credit',0,'note',v_order.order_number)
        || jsonb_build_object('account_key','wip','debit',0,'credit',v_cost,'note',v_order.order_number);

      SELECT to_jsonb(public._post_journal_entry(
        v_order.branch_id,
        'production',
        v_order.id,
        v_order.order_number,
        'إنتاج ' || v_order.order_number,
        v_lines
      )) INTO v_res;
      IF v_run.order_id IS NOT NULL AND (v_res IS NULL OR v_res='null'::jsonb) THEN
        RAISE EXCEPTION 'CARTON_JOURNAL_NOT_POSTED';
      END IF;
    END IF;

    RETURN jsonb_build_object(
      'success', true,
      'order_id', v_order.id,
      'order_number', v_order.order_number,
      'total_cost', v_cost,
      'unit_cost', v_unit_cost
    );
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'TRANSACTION_FAILED',
      'detail', SQLERRM
    );
  END;
END;
$function$
;

CREATE FUNCTION public.manage_carton_production(
 p_branch_id uuid, p_action text, p_order_id uuid DEFAULT NULL,
 p_product_id uuid DEFAULT NULL, p_warehouse_id uuid DEFAULT NULL,
 p_quantity numeric DEFAULT NULL, p_waste jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
 v_order public.production_orders%ROWTYPE;
 v_run private.carton_production_runs%ROWTYPE;
 v_recipe_id uuid;
 v_yield numeric;
 v_snapshot jsonb;
 v_result jsonb;
 v_waste jsonb:=COALESCE(p_waste,'[]'::jsonb);
BEGIN
 IF auth.uid() IS NULL OR public.can_permission('production.manage') IS NOT TRUE
 OR public.user_may_access_branch(p_branch_id) IS NOT TRUE
 OR private.is_carton_production_branch(p_branch_id) IS NOT TRUE THEN
  RAISE EXCEPTION 'CARTON_PRODUCTION_ACCESS_DENIED';
 END IF;

 IF p_action='list' THEN
  RETURN jsonb_build_object('success',true,'orders',COALESCE((
    SELECT jsonb_agg(to_jsonb(entries) ORDER BY created_at DESC,id)
    FROM (SELECT o.id,o.order_number,o.product_id,p.name AS product_name,o.quantity AS planned_quantity,
      o.status,o.total_cost,o.created_at,c.phase,c.actual_quantity,c.recipe_id,c.recipe_snapshot,
      c.printed_at,c.cut_at,c.waste
      FROM public.production_orders o
      JOIN private.carton_production_runs c ON c.order_id=o.id
      JOIN public.products p ON p.id=o.product_id AND p.branch_id=o.branch_id
      WHERE o.branch_id=p_branch_id ORDER BY o.created_at DESC,o.id LIMIT 100) entries
  ),'[]'::jsonb));
 END IF;

 IF p_action IN ('create','complete') AND (p_quantity IS NULL
 OR p_quantity::text IN ('NaN','Infinity','-Infinity') OR p_quantity<=0
 OR p_quantity>9999999999.9999 OR p_quantity<>round(p_quantity,4)) THEN
  RAISE EXCEPTION 'INVALID_PRODUCTION_QUANTITY';
 END IF;

 IF p_action='create' THEN
  IF NOT EXISTS (SELECT 1 FROM public.products WHERE id=p_product_id AND branch_id=p_branch_id AND is_active)
  OR NOT EXISTS (SELECT 1 FROM public.warehouses WHERE id=p_warehouse_id AND branch_id=p_branch_id AND is_active) THEN
   RAISE EXCEPTION 'BRANCH_PRODUCTION_CATALOG_MISMATCH';
  END IF;

  SELECT r.id,r.yield_quantity,(
    SELECT jsonb_agg(jsonb_build_object('raw_material_id',ri.raw_material_id,'quantity',ri.quantity) ORDER BY ri.id)
    FROM public.recipe_items ri WHERE ri.recipe_id=r.id
  )
  INTO v_recipe_id,v_yield,v_snapshot
  FROM public.recipes r WHERE r.product_id=p_product_id AND r.branch_id=p_branch_id AND r.is_active
  ORDER BY r.updated_at DESC,r.id LIMIT 1;

  IF v_recipe_id IS NULL OR v_yield IS NULL OR v_yield<=0 OR v_snapshot IS NULL OR EXISTS (
    SELECT 1 FROM jsonb_to_recordset(v_snapshot) AS ri(raw_material_id uuid,quantity numeric)
    WHERE ri.quantity IS NULL OR ri.quantity<=0 OR NOT EXISTS (
      SELECT 1 FROM public.raw_materials rm WHERE rm.id=ri.raw_material_id AND rm.branch_id=p_branch_id AND rm.is_active
    )
  ) THEN RAISE EXCEPTION 'CARTON_RECIPE_REQUIRED'; END IF;

  v_result:=public.create_production_order(p_product_id,p_branch_id,p_warehouse_id,p_quantity);
  IF (v_result->>'success')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'CARTON_ORDER_CREATE_FAILED'; END IF;
  INSERT INTO private.carton_production_runs(order_id,recipe_id,recipe_yield,recipe_snapshot)
  VALUES ((v_result->>'order_id')::uuid,v_recipe_id,v_yield,v_snapshot);
  RETURN v_result;
 END IF;

 SELECT * INTO v_order FROM public.production_orders
 WHERE id=p_order_id AND branch_id=p_branch_id FOR UPDATE;
 IF v_order.id IS NULL THEN RAISE EXCEPTION 'CARTON_ORDER_NOT_FOUND'; END IF;
 SELECT * INTO v_run FROM private.carton_production_runs WHERE order_id=v_order.id;
 IF v_run.order_id IS NULL THEN RAISE EXCEPTION 'CARTON_ORDER_NOT_FOUND'; END IF;

 IF p_action='complete' AND v_run.phase='completed' AND v_order.status='completed' THEN
  IF v_run.actual_quantity IS DISTINCT FROM p_quantity OR v_run.waste IS DISTINCT FROM v_waste THEN
   RAISE EXCEPTION 'CARTON_COMPLETION_ALREADY_POSTED';
  END IF;
  RETURN jsonb_build_object('success',true,'order_id',v_order.id,'total_cost',v_order.total_cost,'already_completed',true);
 END IF;
 IF v_order.status NOT IN ('planned','in_progress') THEN RAISE EXCEPTION 'INVALID_PRODUCTION_STATUS'; END IF;

 IF p_action='print' AND v_run.phase='planned' THEN
  UPDATE public.production_orders SET status='in_progress' WHERE id=v_order.id;
  UPDATE private.carton_production_runs SET phase='printed',printed_at=now(),printed_by=auth.uid() WHERE order_id=v_order.id;
 ELSIF p_action='cut' AND v_run.phase='printed' THEN
  UPDATE private.carton_production_runs SET phase='cut',cut_at=now(),cut_by=auth.uid() WHERE order_id=v_order.id;
 ELSIF p_action='complete' AND v_run.phase='cut' THEN
  IF jsonb_typeof(v_waste)<>'array' OR jsonb_array_length(v_waste)>50 THEN RAISE EXCEPTION 'INVALID_PRODUCTION_WASTE'; END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(v_waste) AS w(raw_material_id uuid,quantity numeric,reason text)
    WHERE w.quantity IS NULL OR w.quantity::text IN ('NaN','Infinity','-Infinity') OR w.quantity<=0
      OR w.quantity>9999999999.9999 OR w.quantity<>round(w.quantity,4)
      OR NULLIF(btrim(w.reason),'') IS NULL OR length(w.reason)>240
      OR NOT EXISTS (SELECT 1 FROM public.raw_materials rm
                     WHERE rm.id=w.raw_material_id AND rm.branch_id=p_branch_id AND rm.is_active)
  ) THEN RAISE EXCEPTION 'INVALID_PRODUCTION_WASTE'; END IF;

  UPDATE private.carton_production_runs SET actual_quantity=p_quantity,waste=v_waste WHERE order_id=v_order.id;
  v_result:=public.complete_production_order(v_order.id,v_waste);
  -- The exception rolls back every stock/journal change on an unsuccessful response.
  IF (v_result->>'success')::boolean IS NOT TRUE THEN
   IF v_result->>'error'='INSUFFICIENT_RAW' OR position('INSUFFICIENT_STOCK' IN COALESCE(v_result->>'detail',''))>0
   OR position('PRODUCTION_WASTE_INSUFFICIENT_RAW' IN COALESCE(v_result->>'detail',''))>0 THEN
    RAISE EXCEPTION 'CARTON_PRODUCTION_POSTING_FAILED: INSUFFICIENT_RAW';
   END IF;
   RAISE EXCEPTION 'CARTON_PRODUCTION_POSTING_FAILED: %', COALESCE(v_result->>'error','UNKNOWN');
  END IF;
  UPDATE private.carton_production_runs SET phase='completed',completed_by=auth.uid() WHERE order_id=v_order.id;
  RETURN v_result;
 ELSE
  RAISE EXCEPTION 'INVALID_CARTON_PHASE';
 END IF;
 RETURN jsonb_build_object('success',true,'order_id',v_order.id);
END;
$$;
REVOKE ALL ON FUNCTION public.manage_carton_production(uuid,text,uuid,uuid,uuid,numeric,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.manage_carton_production(uuid,text,uuid,uuid,uuid,numeric,jsonb) TO authenticated;
