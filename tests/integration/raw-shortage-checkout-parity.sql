-- Disposable canonical integration test. The actual candidate migration is already replayed.
-- Restore exact baseline bodies only inside this test transaction, compare, restore candidate.
BEGIN;
DO $guard$ BEGIN
 IF auth.is_ci_stub() IS NOT TRUE THEN RAISE EXCEPTION 'DISPOSABLE_CI_STUB_REQUIRED'; END IF;
END $guard$;
SET LOCAL track_functions='pl';
CREATE TEMP TABLE qa_saved_raw_checkout_definitions(label text PRIMARY KEY,definition text NOT NULL);
INSERT INTO qa_saved_raw_checkout_definitions VALUES
('writer',pg_get_functiondef('public._deduct_sale_inventory_with_modifiers_core(uuid,uuid,jsonb,uuid,text)'::regprocedure)),
('sale',pg_get_functiondef('public._process_sale_core(text,uuid,uuid,uuid,uuid,numeric,numeric,text,numeric,numeric,numeric,numeric,text,text,jsonb,uuid,text,uuid,uuid,integer)'::regprocedure));
DO $baseline$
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
 SELECT definition INTO writer_def FROM qa_saved_raw_checkout_definitions WHERE label='writer';
 SELECT definition INTO sale_def FROM qa_saved_raw_checkout_definitions WHERE label='sale';
 IF (length(writer_def)-length(replace(writer_def,new_decl,'')))/length(new_decl)<>1
 OR (length(writer_def)-length(replace(writer_def,new_writer,'')))/length(new_writer)<>1
 OR (length(sale_def)-length(replace(sale_def,new_raise,'')))/length(new_raise)<>1
 OR (length(sale_def)-length(replace(sale_def,new_catch,'')))/length(new_catch)<>1 THEN
 RAISE EXCEPTION 'CANDIDATE_BODY_NOT_REPLAYED';
 END IF;
 EXECUTE replace(replace(writer_def,new_decl,old_decl),new_writer,old_writer);
 EXECUTE replace(replace(sale_def,new_raise,old_raise),new_catch,old_catch);
END $baseline$;
CREATE FUNCTION pg_temp.restore_raw_checkout_candidate_fixture() RETURNS void LANGUAGE plpgsql AS $restore$
DECLARE def text;
BEGIN
 SELECT definition INTO def FROM qa_saved_raw_checkout_definitions WHERE label='writer'; EXECUTE def;
 SELECT definition INTO def FROM qa_saved_raw_checkout_definitions WHERE label='sale'; EXECUTE def;
END $restore$;
CREATE FUNCTION pg_temp.checkout_fixture(p_key text,p_num text,p_branch uuid,p_wh uuid,p_items jsonb,p_shift uuid) RETURNS jsonb LANGUAGE sql AS $checkout$
 SELECT public.process_sale_idempotent(p_key,p_num,p_branch,p_wh,NULL,NULL,32,0,'amount',0,0,32,32,'cash','completed',p_items,p_shift,'takeaway',NULL,NULL,1)
$checkout$;

CREATE FUNCTION pg_temp.financial_snapshot_fixture(p_branch uuid,p_wh uuid,p_shift uuid) RETURNS jsonb LANGUAGE sql STABLE AS $snap$
 SELECT jsonb_build_object(
 'batches',coalesce((SELECT jsonb_agg(to_jsonb(b) ORDER BY b.id) FROM public.raw_material_batches b WHERE b.branch_id=p_branch AND b.warehouse_id=p_wh),'[]'::jsonb),
 'ledger',coalesce((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id) FROM public.inventory_ledger l WHERE l.branch_id=p_branch),'[]'::jsonb),
 'sales',coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM public.sales s WHERE s.branch_id=p_branch),'[]'::jsonb),
 'sale_items',coalesce((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM public.sale_items i JOIN public.sales s ON s.id=i.sale_id WHERE s.branch_id=p_branch),'[]'::jsonb),
 'material_inventory',coalesce((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM public.raw_material_inventory i WHERE i.branch_id=p_branch),'[]'::jsonb),
 'movement_history',coalesce((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.operation_id) FROM private.raw_warehouse_movements_v2 m WHERE m.branch_id=p_branch),'[]'::jsonb),
 'journal',coalesce((SELECT jsonb_agg(to_jsonb(j) ORDER BY j.id) FROM public.journal_entries j WHERE j.branch_id=p_branch),'[]'::jsonb),
 'journal_lines',coalesce((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id) FROM public.journal_entry_lines l JOIN public.journal_entries j ON j.id=l.journal_entry_id WHERE j.branch_id=p_branch),'[]'::jsonb),
 'operations',coalesce((SELECT jsonb_agg(to_jsonb(o) ORDER BY o.id) FROM public.shift_operations o WHERE o.shift_id=p_shift),'[]'::jsonb))
$snap$;
DO $fixture$
#variable_conflict use_variable
DECLARE org uuid:=gen_random_uuid(); branch uuid:=gen_random_uuid(); actor uuid:=gen_random_uuid();
 warehouse uuid:=gen_random_uuid(); cashier uuid:=gen_random_uuid(); shift uuid:=gen_random_uuid(); flour uuid:=gen_random_uuid(); salt uuid:=gen_random_uuid(); oil uuid:=gen_random_uuid();
 product_a uuid:=gen_random_uuid(); product_b uuid:=gen_random_uuid(); recipe_a uuid:=gen_random_uuid(); recipe_b uuid:=gen_random_uuid();
 group_id uuid:=gen_random_uuid(); option_id uuid:=gen_random_uuid(); token text:=replace(gen_random_uuid()::text,'-','');
 unit_id uuid; cart jsonb; baseline jsonb; candidate jsonb; before_state jsonb; positive_baseline jsonb; positive_candidate jsonb; base_balances jsonb; candidate_balances jsonb; base_finance jsonb; candidate_finance jsonb; sale_id uuid; operation_key text; planner_calls_before bigint; planner_calls_after bigint; negative_sale jsonb; negative_retry jsonb; negative_balances jsonb; negative_finance jsonb;
BEGIN
 INSERT INTO public.roles(role,name_ar,name_en,permissions,scope,is_active) VALUES
 ('super_admin','مدير النظام','Super Admin','[]'::jsonb,'global',true) ON CONFLICT(role) DO NOTHING;
 INSERT INTO public.organizations(id,name,slug,business_type) VALUES(org,'Synthetic Raw Planner','raw-plan-'||token,'retail');
 INSERT INTO public.branches(id,name,is_active,organization_id) VALUES(branch,'Synthetic Raw Planner',true,org);
 INSERT INTO auth.users(id,email,created_at,updated_at) VALUES(actor,'raw-plan-'||token||'@ci.invalid',now(),now());
 PERFORM set_config('app.register_branch','on',true);
 INSERT INTO public.users(id,email,full_name,role,branch_id,is_active)
 VALUES(actor,'raw-plan-'||token||'@ci.invalid','Synthetic Admin','super_admin',branch,true);
 INSERT INTO auth.users(id,email,created_at,updated_at) VALUES(cashier,'raw-cashier-'||token||'@ci.invalid',now(),now());
 INSERT INTO public.users(id,email,full_name,role,branch_id,is_active)
 VALUES(cashier,'raw-cashier-'||token||'@ci.invalid','Synthetic Cashier','cashier',branch,true);
 PERFORM set_config('app.user_id',actor::text,true);
 PERFORM set_config('app.jwt',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
 PERFORM set_config('app.register_branch','off',true);
 INSERT INTO public.warehouses(id,name,branch_id,is_active,is_default) VALUES(warehouse,'CI Warehouse',branch,true,true);
 INSERT INTO public.branch_settings(branch_id,tax_enabled,tax_rate,allow_negative_stock) VALUES(branch,false,0,false)
 ON CONFLICT(branch_id) DO UPDATE SET allow_negative_stock=false;
 PERFORM public.seed_account_mappings(branch);
 INSERT INTO public.shifts(id,branch_id,cashier_id,status,opening_amount) VALUES(shift,branch,cashier,'open',0);
 SELECT id INTO unit_id FROM public.measurement_units WHERE code='UNIT' AND is_active;
 IF unit_id IS NULL THEN RAISE EXCEPTION 'seeded UNIT missing'; END IF;
 INSERT INTO public.raw_materials(id,code,name,unit_id,category,min_stock,default_cost,is_active,branch_id)
 VALUES(flour,'CI-A-'||token,'CI Flour',unit_id,'CI',0,0,true,branch),
 (salt,'CI-B-'||token,'CI Salt',unit_id,'CI',0,0,true,branch),
 (oil,'CI-C-'||token,'CI Oil',unit_id,'CI',0,0,true,branch);
 INSERT INTO public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id)
 VALUES(product_a,'CI A','CI-PA-'||token,0,10,10,true,'manufactured',branch),
 (product_b,'CI B','CI-PB-'||token,0,10,10,true,'manufactured',branch);
 INSERT INTO public.recipes(id,product_id,branch_id,name,yield_quantity,is_active)
 VALUES(recipe_a,product_a,branch,'CI Recipe A',2,true),(recipe_b,product_b,branch,'CI Recipe B',1,true);
 INSERT INTO public.recipe_items(recipe_id,raw_material_id,quantity,wastage_percent)
 VALUES(recipe_a,flour,3,0),(recipe_a,salt,1,0),(recipe_b,flour,2,0),(recipe_b,oil,1,0);
 INSERT INTO public.product_modifier_groups(id,branch_id,product_id,name) VALUES(group_id,branch,product_b,'CI Group');
 INSERT INTO public.product_modifier_group_products(group_id,product_id,branch_id) VALUES(group_id,product_b,branch) ON CONFLICT DO NOTHING;
 INSERT INTO public.product_modifier_options(id,branch_id,group_id,name,price_delta) VALUES(option_id,branch,group_id,'CI Extra',2);
 INSERT INTO public.product_modifier_inventory_effects(branch_id,option_id,target_type,raw_material_id,quantity_delta)
 VALUES(branch,option_id,'raw_material',oil,.5);
 INSERT INTO public.raw_material_batches(raw_material_id,branch_id,warehouse_id,batch_number,quantity,unit_cost,source_type)
 VALUES(flour,branch,warehouse,'CI-A-'||token,3,0,'purchase'),(salt,branch,warehouse,'CI-B-'||token,.25,0,'purchase'),(oil,branch,warehouse,'CI-C-'||token,.5,0,'purchase');
 cart:=jsonb_build_array(
 jsonb_build_object('product_id',product_a,'quantity',2,'unit_name','piece','discount_amount',0,'modifier_option_ids','[]'::jsonb),
 jsonb_build_object('product_id',product_b,'quantity',1,'unit_name','piece','discount_amount',0,'modifier_option_ids',jsonb_build_array(option_id)));

 -- Baseline: existing typed inner shortage is collapsed to generic transaction error.
 before_state:=pg_temp.financial_snapshot_fixture(branch,warehouse,shift);
 PERFORM set_config('app.user_id',cashier::text,true);
 PERFORM set_config('app.jwt',jsonb_build_object('sub',cashier,'role','authenticated')::text,true);
 EXECUTE 'SET LOCAL ROLE authenticated';
 IF NOT public.can_permission('pos.payment.take') OR public.is_pos_admin() THEN RAISE EXCEPTION 'cashier fixture authority wrong'; END IF;
 baseline:=pg_temp.checkout_fixture('sale:old-shortage:'||token,'QA-OLD-'||token,branch,warehouse,cart,shift);
 EXECUTE 'RESET ROLE';
 IF baseline->>'success'<>'false' OR baseline->>'error'<>'TRANSACTION_FAILED' OR strpos(coalesce(baseline->>'detail',''),'INSUFFICIENT_RAW_MATERIAL_STOCK')=0 THEN
 RAISE EXCEPTION 'baseline typed inner/outer mismatch: %',baseline; END IF;
 IF pg_temp.financial_snapshot_fixture(branch,warehouse,shift) IS DISTINCT FROM before_state THEN
 RAISE EXCEPTION 'baseline failure changed financial state'; END IF;

 -- Baseline sufficient positive checkout in a nested synthetic subtransaction;
 -- capture balance/journal/shift semantics, then roll back on purpose.
 PERFORM set_config('app.user_id',actor::text,true);
 PERFORM set_config('app.jwt',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
 BEGIN
  UPDATE public.raw_material_batches b SET quantity=10 WHERE b.branch_id=branch;
  PERFORM set_config('app.user_id',cashier::text,true);
  PERFORM set_config('app.jwt',jsonb_build_object('sub',cashier,'role','authenticated')::text,true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  positive_baseline:=pg_temp.checkout_fixture('sale:old-positive:'||token,'QA-OLD-POS-'||token,branch,warehouse,cart,shift);
  EXECUTE 'RESET ROLE';
  IF positive_baseline->>'success'<>'true' THEN RAISE EXCEPTION 'baseline positive checkout failed: %',positive_baseline; END IF;
  sale_id:=(positive_baseline->>'sale_id')::uuid;
  SELECT jsonb_build_object('flour',sum(b.quantity) FILTER(WHERE b.raw_material_id=flour),
    'salt',sum(b.quantity) FILTER(WHERE b.raw_material_id=salt),
    'oil',sum(b.quantity) FILTER(WHERE b.raw_material_id=oil))
  INTO base_balances FROM public.raw_material_batches b WHERE b.branch_id=branch AND b.warehouse_id=warehouse;
  SELECT jsonb_build_object('journal_count',count(DISTINCT j.id),'journal_delta',coalesce(sum(l.debit-l.credit),0),
    'cash',coalesce(sum(l.debit-l.credit) FILTER(WHERE l.account_id=public.resolve_account_key(branch,'cash')),0),
    'shift_ops',(SELECT count(*) FROM public.shift_operations o WHERE o.shift_id=shift AND o.reference_type='sale' AND o.reference_id=sale_id),
    'shift_amount',(SELECT coalesce(sum(o.amount),0) FROM public.shift_operations o WHERE o.shift_id=shift AND o.reference_type='sale' AND o.reference_id=sale_id))
  INTO base_finance FROM public.journal_entries j JOIN public.journal_entry_lines l ON l.journal_entry_id=j.id
  WHERE j.branch_id=branch AND j.reference_type='sale' AND j.reference_id=sale_id;
  RAISE EXCEPTION USING ERRCODE='PZ999',MESSAGE='QA_ROLLBACK_POSITIVE_BASELINE';
 EXCEPTION WHEN SQLSTATE 'PZ999' THEN NULL;
 END;
 IF pg_temp.financial_snapshot_fixture(branch,warehouse,shift) IS DISTINCT FROM before_state THEN RAISE EXCEPTION 'baseline positive rollback changed state'; END IF;

 -- Exact app core DDL candidate applied only inside this disposable transaction.
 PERFORM pg_temp.restore_raw_checkout_candidate_fixture();
 PERFORM set_config('app.user_id',cashier::text,true);
 PERFORM set_config('app.jwt',jsonb_build_object('sub',cashier,'role','authenticated')::text,true);
 EXECUTE 'SET LOCAL ROLE authenticated';
 candidate:=pg_temp.checkout_fixture('sale:new-shortage:'||token,'QA-NEW-'||token,branch,warehouse,cart,shift);
 EXECUTE 'RESET ROLE';
 IF candidate->>'success'<>'false' OR candidate->>'error'<>'INSUFFICIENT_RAW_MATERIAL_STOCK' OR candidate->>'checkout_refused'<>'true'
 OR candidate->'raw_shortage'->>'complete'<>'true' OR jsonb_array_length(candidate->'raw_shortage'->'shortages')<>3
 OR NOT candidate->'raw_shortage'->'shortages' @> jsonb_build_array(
 jsonb_build_object('raw_material_id',flour,'shortage',2),
 jsonb_build_object('raw_material_id',salt,'shortage',.75),
 jsonb_build_object('raw_material_id',oil,'shortage',1)) THEN RAISE EXCEPTION 'candidate full refusal mismatch: %',candidate; END IF;
 IF pg_temp.financial_snapshot_fixture(branch,warehouse,shift) IS DISTINCT FROM before_state THEN RAISE EXCEPTION 'candidate failure changed financial state'; END IF;

 -- Later-line failure: first A fits, B fails after A would have deducted.
 PERFORM set_config('app.user_id',actor::text,true);
 PERFORM set_config('app.jwt',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
 UPDATE public.raw_material_batches b SET quantity=CASE WHEN b.raw_material_id=flour THEN 4 WHEN b.raw_material_id=salt THEN 1 ELSE .5 END WHERE b.branch_id=branch;
 before_state:=pg_temp.financial_snapshot_fixture(branch,warehouse,shift);
 PERFORM set_config('app.user_id',cashier::text,true);
 PERFORM set_config('app.jwt',jsonb_build_object('sub',cashier,'role','authenticated')::text,true);
 EXECUTE 'SET LOCAL ROLE authenticated';
 candidate:=pg_temp.checkout_fixture('sale:later-shortage:'||token,'QA-LATER-'||token,branch,warehouse,cart,shift);
 EXECUTE 'RESET ROLE';
 IF candidate->>'error'<>'INSUFFICIENT_RAW_MATERIAL_STOCK' OR candidate->>'checkout_refused'<>'true'
 OR jsonb_array_length(candidate->'raw_shortage'->'shortages')<>2 OR NOT candidate->'raw_shortage'->'shortages' @> jsonb_build_array(
 jsonb_build_object('raw_material_id',flour,'required',5,'available',4,'shortage',1),
 jsonb_build_object('raw_material_id',oil,'required',1.5,'available',.5,'shortage',1)) THEN RAISE EXCEPTION 'later-line rollback list mismatch: %',candidate; END IF;
 IF pg_temp.financial_snapshot_fixture(branch,warehouse,shift) IS DISTINCT FROM before_state THEN RAISE EXCEPTION 'later-line failure left partial sale/stock/journal/shift'; END IF;

 -- Unsupported modifier: preserve existing generic refusal, no partial list.
 PERFORM set_config('app.user_id',actor::text,true);
 PERFORM set_config('app.jwt',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
 UPDATE public.raw_material_batches b SET quantity=CASE WHEN b.raw_material_id=flour THEN 3 WHEN b.raw_material_id=salt THEN .25 ELSE .5 END WHERE b.branch_id=branch;
 UPDATE public.product_modifier_inventory_effects e SET quantity_delta=-.5 WHERE e.option_id=option_id AND e.raw_material_id=oil;
 before_state:=pg_temp.financial_snapshot_fixture(branch,warehouse,shift);
 PERFORM set_config('app.user_id',cashier::text,true);
 PERFORM set_config('app.jwt',jsonb_build_object('sub',cashier,'role','authenticated')::text,true);
 EXECUTE 'SET LOCAL ROLE authenticated';
 candidate:=pg_temp.checkout_fixture('sale:unsupported:'||token,'QA-UNSUP-'||token,branch,warehouse,cart,shift);
 EXECUTE 'RESET ROLE';
 IF candidate->>'error'<>'TRANSACTION_FAILED' OR candidate ? 'raw_shortage' OR candidate ? 'checkout_refused' THEN RAISE EXCEPTION 'unsupported result changed: %',candidate; END IF;
 IF pg_temp.financial_snapshot_fixture(branch,warehouse,shift) IS DISTINCT FROM before_state THEN RAISE EXCEPTION 'unsupported failure changed state'; END IF;

 -- Existing branch policy allows negative stock: actual cashier checkout must
 -- succeed under the original writer, never emit purchase guidance. Roll back
 -- this synthetic case before the next strict positive parity case.
 PERFORM set_config('app.user_id',actor::text,true);
 PERFORM set_config('app.jwt',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
 BEGIN
  UPDATE public.product_modifier_inventory_effects e SET quantity_delta=.5 WHERE e.option_id=option_id AND e.raw_material_id=oil;
  UPDATE public.branch_settings SET allow_negative_stock=true WHERE branch_id=branch;
  IF public.effective_allow_negative_stock(branch) IS NOT TRUE THEN RAISE EXCEPTION 'fixture negative policy not enabled'; END IF;
  PERFORM set_config('app.user_id',cashier::text,true);
  PERFORM set_config('app.jwt',jsonb_build_object('sub',cashier,'role','authenticated')::text,true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  negative_sale:=pg_temp.checkout_fixture('sale:allow-negative:'||token,'QA-NEG-'||token,branch,warehouse,cart,shift);
  IF negative_sale->>'success'<>'true' OR negative_sale ? 'raw_shortage' OR negative_sale ? 'checkout_refused' THEN
   RAISE EXCEPTION 'negative allowed sale must succeed without guidance: %',negative_sale; END IF;
  negative_retry:=pg_temp.checkout_fixture('sale:allow-negative:'||token,'QA-NEG-'||token,branch,warehouse,cart,shift);
  EXECUTE 'RESET ROLE';
  IF negative_retry->>'idempotent_replay'<>'true' OR negative_retry->>'sale_id'<>negative_sale->>'sale_id' THEN RAISE EXCEPTION 'negative sale replay failed'; END IF;
  sale_id:=(negative_sale->>'sale_id')::uuid;
  SELECT jsonb_build_object('flour',sum(b.quantity) FILTER(WHERE b.raw_material_id=flour),
   'salt',sum(b.quantity) FILTER(WHERE b.raw_material_id=salt),'oil',sum(b.quantity) FILTER(WHERE b.raw_material_id=oil))
  INTO negative_balances FROM public.raw_material_batches b WHERE b.branch_id=branch AND b.warehouse_id=warehouse;
  SELECT jsonb_build_object('journal_count',count(DISTINCT j.id),'journal_delta',coalesce(sum(l.debit-l.credit),0),
   'cash',coalesce(sum(l.debit-l.credit) FILTER(WHERE l.account_id=public.resolve_account_key(branch,'cash')),0),
   'shift_ops',(SELECT count(*) FROM public.shift_operations o WHERE o.shift_id=shift AND o.reference_type='sale' AND o.reference_id=sale_id),
   'shift_amount',(SELECT coalesce(sum(o.amount),0) FROM public.shift_operations o WHERE o.shift_id=shift AND o.reference_type='sale' AND o.reference_id=sale_id))
  INTO negative_finance FROM public.journal_entries j JOIN public.journal_entry_lines l ON l.journal_entry_id=j.id
  WHERE j.branch_id=branch AND j.reference_type='sale' AND j.reference_id=sale_id;
  IF negative_balances<>'{"flour":-2,"salt":-0.75,"oil":-1}'::jsonb
   OR negative_finance<>'{"journal_count":1,"journal_delta":0,"cash":32,"shift_ops":1,"shift_amount":32}'::jsonb THEN
   RAISE EXCEPTION 'negative allowed financial/stock semantics changed: % %',negative_balances,negative_finance; END IF;
  RAISE EXCEPTION USING ERRCODE='PZ998',MESSAGE='QA_ROLLBACK_NEGATIVE_CASE';
 EXCEPTION WHEN SQLSTATE 'PZ998' THEN NULL;
 END;
 IF public.effective_allow_negative_stock(branch) IS NOT FALSE OR pg_temp.financial_snapshot_fixture(branch,warehouse,shift) IS DISTINCT FROM before_state THEN
  RAISE EXCEPTION 'negative test rollback changed strict branch state'; END IF;

 -- Sufficient positive sale actual idempotent path: same balances/finance as baseline.
 PERFORM set_config('app.user_id',actor::text,true);
 PERFORM set_config('app.jwt',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
 UPDATE public.product_modifier_inventory_effects e SET quantity_delta=.5 WHERE e.option_id=option_id AND e.raw_material_id=oil;
 UPDATE public.raw_material_batches b SET quantity=10 WHERE b.branch_id=branch;
 PERFORM set_config('app.user_id',cashier::text,true);
 PERFORM set_config('app.jwt',jsonb_build_object('sub',cashier,'role','authenticated')::text,true);
 SELECT coalesce(sum(calls),0) INTO planner_calls_before FROM pg_stat_xact_user_functions WHERE funcid='private.plan_explicit_raw_sale_line_v1(uuid,uuid,jsonb)'::regprocedure;
 operation_key:='sale:new-positive:'||token;
 EXECUTE 'SET LOCAL ROLE authenticated';
 positive_candidate:=pg_temp.checkout_fixture(operation_key,'QA-NEW-POS-'||token,branch,warehouse,cart,shift);
 IF positive_candidate->>'success'<>'true' THEN RAISE EXCEPTION 'candidate positive checkout failed: %',positive_candidate; END IF;
 candidate:=pg_temp.checkout_fixture(operation_key,'QA-NEW-POS-'||token,branch,warehouse,cart,shift);
 EXECUTE 'RESET ROLE';
 IF candidate->>'success'<>'true' OR candidate->>'idempotent_replay'<>'true' OR candidate->>'sale_id'<>positive_candidate->>'sale_id' THEN RAISE EXCEPTION 'idempotent positive replay failed: %',candidate; END IF;
 SELECT coalesce(sum(calls),0) INTO planner_calls_after FROM pg_stat_xact_user_functions WHERE funcid='private.plan_explicit_raw_sale_line_v1(uuid,uuid,jsonb)'::regprocedure;
 IF planner_calls_after-planner_calls_before<2 THEN RAISE EXCEPTION 'candidate did not invoke shared line planner for both supported sale lines (% -> %)',planner_calls_before,planner_calls_after; END IF;
 sale_id:=(positive_candidate->>'sale_id')::uuid;
 SELECT jsonb_build_object('flour',sum(b.quantity) FILTER(WHERE b.raw_material_id=flour),
   'salt',sum(b.quantity) FILTER(WHERE b.raw_material_id=salt),
   'oil',sum(b.quantity) FILTER(WHERE b.raw_material_id=oil))
 INTO candidate_balances FROM public.raw_material_batches b WHERE b.branch_id=branch AND b.warehouse_id=warehouse;
 SELECT jsonb_build_object('journal_count',count(DISTINCT j.id),'journal_delta',coalesce(sum(l.debit-l.credit),0),
   'cash',coalesce(sum(l.debit-l.credit) FILTER(WHERE l.account_id=public.resolve_account_key(branch,'cash')),0),
   'shift_ops',(SELECT count(*) FROM public.shift_operations o WHERE o.shift_id=shift AND o.reference_type='sale' AND o.reference_id=sale_id),
   'shift_amount',(SELECT coalesce(sum(o.amount),0) FROM public.shift_operations o WHERE o.shift_id=shift AND o.reference_type='sale' AND o.reference_id=sale_id))
 INTO candidate_finance FROM public.journal_entries j JOIN public.journal_entry_lines l ON l.journal_entry_id=j.id
 WHERE j.branch_id=branch AND j.reference_type='sale' AND j.reference_id=sale_id;
 IF candidate_balances IS DISTINCT FROM base_balances OR candidate_balances<>'{"flour":5,"salt":9,"oil":8.5}'::jsonb
 OR candidate_finance IS DISTINCT FROM base_finance OR candidate_finance<>'{"journal_count":1,"journal_delta":0,"cash":32,"shift_ops":1,"shift_amount":32}'::jsonb
 OR positive_candidate->>'cogs' IS DISTINCT FROM positive_baseline->>'cogs'
 OR (SELECT count(*) FROM public.sales s WHERE s.branch_id=branch)<>1
 OR (SELECT sum(quantity) FROM public.sale_items s WHERE s.sale_id=sale_id)<>3 THEN
 RAISE EXCEPTION 'positive parity mismatch balances % vs %, finance % vs %',candidate_balances,base_balances,candidate_finance,base_finance;
 END IF;
 RAISE NOTICE 'Actual candidate shared writer and typed direct checkout fixture passed: 3/2 shortage scenarios, unsupported generic refusal, positive finance/idempotency parity; all test data rolled back';
END $fixture$;
ROLLBACK;
