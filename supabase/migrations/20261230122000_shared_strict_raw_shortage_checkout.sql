-- Narrow supported strict direct-sale raw requirements shared with post-rollback guidance.
-- No public endpoint or new grants. Existing unsupported, ready, unit, kitchen, negative
-- and fallback writer behavior is unchanged. The complete list is advisory only.
CREATE OR REPLACE FUNCTION private.plan_explicit_raw_sale_line_v1(p_branch uuid,p_warehouse uuid,p_line jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path TO pg_catalog AS $line_plan$
#variable_conflict use_variable
DECLARE product_id uuid; amount numeric(14,4);
 recipe_id uuid; recipe_yield numeric; opts jsonb; resolved jsonb; effects jsonb; raw_rows jsonb;
BEGIN
 product_id:=(p_line->>'product_id')::uuid; amount:=(p_line->>'quantity')::numeric(14,4);
 opts:=coalesce(p_line->'modifier_option_ids','[]'::jsonb);
 IF amount IS NULL OR amount<=0 OR coalesce((p_line->>'bonus_quantity')::numeric,0)<>0
 OR NOT EXISTS(SELECT 1 FROM public.products p WHERE p.id=product_id AND p.branch_id=p_branch AND p.is_active AND p.product_type='manufactured')
 OR EXISTS(SELECT 1 FROM public.inventory_batches b WHERE b.product_id=product_id AND b.branch_id=p_branch AND b.warehouse_id=p_warehouse)
 OR EXISTS(SELECT 1 FROM public.product_unit_links l JOIN public.inventory_units u ON u.id=l.unit_id WHERE l.product_id=product_id AND u.branch_id=p_branch AND u.is_active) THEN
 RETURN '{"supported":false,"reason":"UNSUPPORTED_PRODUCT_OR_UNIT"}'::jsonb;
 END IF;
 SELECT r.id,r.yield_quantity INTO recipe_id,recipe_yield FROM public.recipes r
 WHERE r.product_id=product_id AND r.branch_id=p_branch AND coalesce(r.is_active,true)
 ORDER BY coalesce(r.version,1) DESC,r.created_at DESC LIMIT 1;
 IF recipe_id IS NULL OR recipe_yield<=0 OR NOT EXISTS(SELECT 1 FROM public.recipe_items i WHERE i.recipe_id=recipe_id)
 OR (SELECT count(*) FROM public.recipes r JOIN public.recipes chosen ON chosen.id=recipe_id
 WHERE r.product_id=product_id AND r.branch_id=p_branch AND coalesce(r.is_active,true)
 AND coalesce(r.version,1)=coalesce(chosen.version,1) AND r.created_at=chosen.created_at)>1 THEN
 RETURN '{"supported":false,"reason":"RECIPE_UNCERTAIN"}'::jsonb;
 END IF;
 resolved:=public.resolve_product_modifiers(product_id,p_branch,opts);
 IF coalesce((resolved->>'success')::boolean,false) IS NOT TRUE THEN RETURN '{"supported":false,"reason":"MODIFIER_UNCERTAIN"}'::jsonb; END IF;
 IF EXISTS(SELECT 1 FROM public.product_modifier_options o
 WHERE o.id IN(SELECT value::uuid FROM jsonb_array_elements_text(opts))
 AND (o.branch_id<>p_branch OR (o.price_delta>0 AND NOT EXISTS(
 SELECT 1 FROM public.product_modifier_inventory_effects e WHERE e.option_id=o.id AND e.branch_id=p_branch AND e.quantity_delta>0))))
 OR EXISTS(SELECT 1 FROM public.product_modifier_inventory_effects e
 WHERE e.option_id IN(SELECT value::uuid FROM jsonb_array_elements_text(opts))
 AND (e.branch_id<>p_branch OR e.target_type<>'raw_material' OR e.quantity_delta<0 OR e.raw_material_id IS NULL)) THEN
 RETURN '{"supported":false,"reason":"UNSUPPORTED_MODIFIER_OR_FALLBACK"}'::jsonb;
 END IF;
 -- Same individual numeric cast as canonical temp-table insert; pure normalized rows.
 WITH effect_rows AS (
 SELECT i.raw_material_id,(amount*(i.quantity/recipe_yield))::numeric(14,6) amount
 FROM public.recipe_items i WHERE i.recipe_id=recipe_id
 UNION ALL
 SELECT e.raw_material_id,(amount*e.quantity_delta)::numeric(14,6)
 FROM public.product_modifier_inventory_effects e
 WHERE e.option_id IN(SELECT value::uuid FROM jsonb_array_elements_text(opts)) AND e.branch_id=p_branch
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('raw_id',e.raw_material_id,'amount',e.amount)),'[]'::jsonb)
 INTO effects FROM effect_rows e;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(effects) e(raw_id uuid,amount numeric)
 LEFT JOIN public.raw_materials m ON m.id=e.raw_id LEFT JOIN public.measurement_units u ON u.id=m.unit_id
 WHERE e.amount IS NULL OR e.amount<0 OR m.id IS NULL OR m.branch_id<>p_branch OR m.is_active IS NOT TRUE
 OR u.id IS NULL OR u.is_active IS NOT TRUE) THEN
 RETURN '{"supported":false,"reason":"RAW_OR_MEASUREMENT_UNCERTAIN"}'::jsonb;
 END IF;
 WITH need AS (
 SELECT e.raw_id,sum(e.amount)::numeric(14,6) required
 FROM jsonb_to_recordset(effects) e(raw_id uuid,amount numeric) GROUP BY e.raw_id
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('raw_material_id',n.raw_id,'raw_name',m.name,'unit_id',m.unit_id,'required',n.required) ORDER BY n.raw_id),'[]'::jsonb)
 INTO raw_rows FROM need n JOIN public.raw_materials m ON m.id=n.raw_id;
 RETURN jsonb_build_object('supported',true,'raw_needs',raw_rows);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR invalid_parameter_value THEN
 RETURN '{"supported":false,"reason":"INVALID_CART"}'::jsonb;
END $line_plan$;

CREATE OR REPLACE FUNCTION private.plan_strict_direct_raw_cart_v1(p_branch uuid,p_warehouse uuid,p_items jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path TO pg_catalog AS $cart_plan$
DECLARE line jsonb; plan jsonb; all_needs jsonb:='[]'::jsonb; out_rows jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT EXISTS(SELECT 1 FROM public.users u WHERE u.id=auth.uid() AND u.is_active)
 OR NOT public.can_permission('pos.payment.take') OR NOT public.user_may_access_branch(p_branch)
 OR NOT EXISTS(SELECT 1 FROM public.warehouses w WHERE w.id=p_warehouse AND w.branch_id=p_branch AND w.is_active)
 OR public.effective_allow_negative_stock(p_branch) IS NOT FALSE THEN
 RETURN '{"complete":false,"reason":"SCOPE_OR_POLICY","shortages":[]}'::jsonb;
 END IF;
 IF p_items IS NULL OR jsonb_typeof(p_items)<>'array' THEN RETURN '{"complete":false,"reason":"INVALID_CART","shortages":[]}'::jsonb; END IF;
 IF jsonb_array_length(p_items) NOT BETWEEN 1 AND 100 THEN RETURN '{"complete":false,"reason":"UNSUPPORTED_CART_SIZE","shortages":[]}'::jsonb; END IF;
 FOR line IN SELECT value FROM jsonb_array_elements(p_items) LOOP
  plan:=private.plan_explicit_raw_sale_line_v1(p_branch,p_warehouse,line);
  IF plan->>'supported'<>'true' THEN RETURN jsonb_build_object('complete',false,'reason',plan->>'reason','shortages','[]'::jsonb); END IF;
  all_needs:=all_needs||(plan->'raw_needs');
 END LOOP;
 WITH cart_need AS (
 SELECT raw_material_id,sum(required)::numeric(14,6) required
 FROM jsonb_to_recordset(all_needs) e(raw_material_id uuid,required numeric) GROUP BY raw_material_id
 ), balance AS (
 SELECT n.raw_material_id,n.required,coalesce((SELECT sum(b.quantity) FROM public.raw_material_batches b WHERE b.raw_material_id=n.raw_material_id AND b.branch_id=p_branch AND b.warehouse_id=p_warehouse),0)::numeric(14,6) available
 FROM cart_need n
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('raw_material_id',b.raw_material_id,'unit_id',m.unit_id,'required',b.required,'available',b.available,'shortage',b.required-b.available) ORDER BY m.code),'[]'::jsonb)
 INTO out_rows FROM balance b JOIN public.raw_materials m ON m.id=b.raw_material_id WHERE b.required>0 AND b.required>b.available;
 RETURN jsonb_build_object('complete',true,'provenance','premier_explicit_raw_cart_v1','branch_id',p_branch,'warehouse_id',p_warehouse,'observed_at',statement_timestamp(),'shortages',out_rows);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR invalid_parameter_value THEN
 RETURN '{"complete":false,"reason":"INVALID_CART","shortages":[]}'::jsonb;
END $cart_plan$;


REVOKE ALL ON FUNCTION private.plan_explicit_raw_sale_line_v1(uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.plan_strict_direct_raw_cart_v1(uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;

DO $patch$
DECLARE writer_def text; sale_def text;
  old_decl text := $old_decl$  v_allow_negative boolean := false;
BEGIN$old_decl$;
  new_decl text := $new_decl$  v_allow_negative boolean := false;
  v_explicit_raw_plan jsonb;
BEGIN$new_decl$;
  old_writer text := $old_writer$    v_mod := public.resolve_product_modifiers(v_product_id,p_branch_id,COALESCE(v_item->'modifier_option_ids','[]'::jsonb));
    IF COALESCE((v_mod->>'success')::boolean,false) IS NOT TRUE THEN RETURN v_mod; END IF;

    IF v_base_ready THEN$old_writer$;
  new_writer text := $new_writer$    v_mod := public.resolve_product_modifiers(v_product_id,p_branch_id,COALESCE(v_item->'modifier_option_ids','[]'::jsonb));
    IF COALESCE((v_mod->>'success')::boolean,false) IS NOT TRUE THEN RETURN v_mod; END IF;

    -- Explicit supported strict raw lines share their requirement planner with the
    -- post-rollback cart guidance. All existing early availability checks stay above.
    IF v_base_ready IS FALSE AND v_allow_negative IS FALSE THEN
      BEGIN
        v_explicit_raw_plan := private.plan_explicit_raw_sale_line_v1(p_branch_id,p_warehouse_id,v_item);
        IF COALESCE((v_explicit_raw_plan->>'supported')::boolean,false) THEN
          INSERT INTO pg_temp.sale_raw_need(raw_material_id,raw_name,required_qty)
          SELECT n.raw_material_id,n.raw_name,n.required
          FROM jsonb_to_recordset(v_explicit_raw_plan->'raw_needs') n(raw_material_id uuid,raw_name text,required numeric)
          ON CONFLICT(raw_material_id) DO UPDATE SET required_qty=pg_temp.sale_raw_need.required_qty+EXCLUDED.required_qty;
          CONTINUE;
        END IF;
      EXCEPTION WHEN OTHERS THEN
        -- No stock mutation has occurred in this optional block. Its temp needs
        -- are rolled back before the original direct deduction path resumes.
        NULL;
      END;
    END IF;

    IF v_base_ready THEN$new_writer$;
  old_raise text := $old_raise$      IF COALESCE((v_res->>'success')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION 'UNIT_SALE_DEDUCTION_FAILED: %', COALESCE(v_res->>'detail', v_res->>'error', 'unknown');
      END IF;$old_raise$;
  new_raise text := $new_raise$      IF COALESCE((v_res->>'success')::boolean, false) IS NOT TRUE THEN
        IF v_res->>'error' = 'INSUFFICIENT_RAW_MATERIAL_STOCK'
           AND COALESCE(current_setting('app.kitchen_inventory_settlement', true), '') <> 'on'
           AND public.effective_allow_negative_stock(p_branch_id) IS FALSE THEN
          RAISE EXCEPTION USING ERRCODE='PZ101', MESSAGE='UNIT_SALE_DEDUCTION_FAILED: ' || COALESCE(v_res->>'detail', v_res->>'error', 'unknown');
        END IF;
        RAISE EXCEPTION 'UNIT_SALE_DEDUCTION_FAILED: %', COALESCE(v_res->>'detail', v_res->>'error', 'unknown');
      END IF;$new_raise$;
  old_catch text := $old_catch$  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE 'INSUFFICIENT_STOCK%' THEN
      RETURN jsonb_build_object('success', false, 'error', 'INSUFFICIENT_STOCK', 'detail', SQLERRM);
    END IF;
    RETURN jsonb_build_object('success', false, 'error', 'TRANSACTION_FAILED', 'detail', SQLERRM);
  END;$old_catch$;
  new_catch text := $new_catch$  EXCEPTION WHEN SQLSTATE 'PZ101' THEN
    -- The original nested subtransaction has rolled back before planning.
    DECLARE
      v_raw_refusal_detail text := SQLERRM;
      v_raw_plan jsonb;
    BEGIN
      BEGIN
        v_raw_plan := private.plan_strict_direct_raw_cart_v1(p_branch_id,p_warehouse_id,p_items);
        IF COALESCE((v_raw_plan->>'complete')::boolean,false)
           AND jsonb_array_length(v_raw_plan->'shortages')>0 THEN
          RETURN jsonb_build_object('success',false,'error','INSUFFICIENT_RAW_MATERIAL_STOCK',
            'checkout_refused',true,'raw_shortage',v_raw_plan);
        END IF;
      EXCEPTION WHEN OTHERS THEN
        -- Planner cannot replace or weaken the original refusal.
        NULL;
      END;
      RETURN jsonb_build_object('success',false,'error','TRANSACTION_FAILED','detail',v_raw_refusal_detail);
    END;
  WHEN OTHERS THEN
    IF SQLERRM LIKE 'INSUFFICIENT_STOCK%' THEN
      RETURN jsonb_build_object('success', false, 'error', 'INSUFFICIENT_STOCK', 'detail', SQLERRM);
    END IF;
    RETURN jsonb_build_object('success', false, 'error', 'TRANSACTION_FAILED', 'detail', SQLERRM);
  END;$new_catch$;
BEGIN
 writer_def:=pg_get_functiondef('public._deduct_sale_inventory_with_modifiers_core(uuid,uuid,jsonb,uuid,text)'::regprocedure);
 sale_def:=pg_get_functiondef('public._process_sale_core(text,uuid,uuid,uuid,uuid,numeric,numeric,text,numeric,numeric,numeric,numeric,text,text,jsonb,uuid,text,uuid,uuid,integer)'::regprocedure);
 -- The exact process-sale signature includes the existing discount type text.
 IF (length(writer_def)-length(replace(writer_def,old_decl,'')))/length(old_decl)<>1
 OR (length(writer_def)-length(replace(writer_def,old_writer,'')))/length(old_writer)<>1
 OR (length(sale_def)-length(replace(sale_def,old_raise,'')))/length(old_raise)<>1
 OR (length(sale_def)-length(replace(sale_def,old_catch,'')))/length(old_catch)<>1 THEN
 RAISE EXCEPTION 'CANONICAL_RAW_SHORTAGE_ANCHOR_MISMATCH';
 END IF;
 EXECUTE replace(replace(writer_def,old_decl,new_decl),old_writer,new_writer);
 EXECUTE replace(replace(sale_def,old_raise,new_raise),old_catch,new_catch);
END $patch$;
