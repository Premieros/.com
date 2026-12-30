-- Test only on exact disposable canonical replay.
BEGIN;
DO $guard$ BEGIN IF auth.is_ci_stub() IS NOT TRUE THEN RAISE EXCEPTION 'DISPOSABLE_CI_STUB_REQUIRED'; END IF; END $guard$;
DO $fixture$
#variable_conflict use_variable
DECLARE org uuid:=gen_random_uuid(); branch uuid:=gen_random_uuid(); actor uuid:=gen_random_uuid();
 warehouse uuid:=gen_random_uuid(); cashier uuid:=gen_random_uuid(); second_org uuid:=gen_random_uuid(); second_branch uuid:=gen_random_uuid(); second_wh uuid:=gen_random_uuid(); second_cashier uuid:=gen_random_uuid(); no_pay_user uuid:=gen_random_uuid(); second_product uuid:=gen_random_uuid(); second_raw uuid:=gen_random_uuid(); second_recipe uuid:=gen_random_uuid(); ready_product uuid:=gen_random_uuid(); shift uuid:=gen_random_uuid(); flour uuid:=gen_random_uuid(); salt uuid:=gen_random_uuid(); oil uuid:=gen_random_uuid();
 product_a uuid:=gen_random_uuid(); product_b uuid:=gen_random_uuid(); recipe_a uuid:=gen_random_uuid(); recipe_b uuid:=gen_random_uuid();
 group_id uuid:=gen_random_uuid(); option_id uuid:=gen_random_uuid(); token text:=replace(gen_random_uuid()::text,'-','');
 unit_id uuid; cart jsonb; preview jsonb; before_state jsonb; after_state jsonb; second_cart jsonb; no_pay_role text:='qa_no_pay_'||token;
BEGIN
 INSERT INTO public.roles(role,name_ar,name_en,permissions,scope,is_active) VALUES
 ('super_admin','مدير النظام','Super Admin','[]'::jsonb,'global',true) ON CONFLICT(role) DO NOTHING;
 INSERT INTO public.organizations(id,name,slug,business_type) VALUES(org,'Synthetic Raw Planner','raw-plan-'||token,'retail'),(second_org,'Synthetic Negative Branch','raw-plan-neg-'||token,'retail');
 INSERT INTO public.branches(id,name,is_active,organization_id) VALUES(branch,'Synthetic Raw Planner',true,org),(second_branch,'Synthetic Negative Branch',true,second_org);
 INSERT INTO auth.users(id,email,created_at,updated_at) VALUES(actor,'raw-plan-'||token||'@ci.invalid',now(),now());
 PERFORM set_config('app.register_branch','on',true);
 INSERT INTO public.users(id,email,full_name,role,branch_id,is_active)
 VALUES(actor,'raw-plan-'||token||'@ci.invalid','Synthetic Admin','super_admin',branch,true);
 PERFORM set_config('app.user_id',actor::text,true);
 PERFORM set_config('app.jwt',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
 INSERT INTO public.roles(role,name_ar,name_en,permissions,scope,is_active) VALUES(no_pay_role,'QA no payment','QA no payment','[]'::jsonb,'branch',true);
 INSERT INTO auth.users(id,email,created_at,updated_at) VALUES(cashier,'raw-cashier-'||token||'@ci.invalid',now(),now());
 INSERT INTO public.users(id,email,full_name,role,branch_id,is_active)
 VALUES(cashier,'raw-cashier-'||token||'@ci.invalid','Synthetic Cashier','cashier',branch,true);
 INSERT INTO auth.users(id,email,created_at,updated_at) VALUES(second_cashier,'raw-neg-'||token||'@ci.invalid',now(),now()),(no_pay_user,'raw-no-pay-'||token||'@ci.invalid',now(),now());
 INSERT INTO public.users(id,email,full_name,role,branch_id,is_active) VALUES
 (second_cashier,'raw-neg-'||token||'@ci.invalid','Synthetic Negative Cashier','cashier',second_branch,true),
 (no_pay_user,'raw-no-pay-'||token||'@ci.invalid','Synthetic No Pay',no_pay_role,branch,true);
 PERFORM set_config('app.user_id',actor::text,true);
 PERFORM set_config('app.jwt',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
 PERFORM set_config('app.register_branch','off',true);
 INSERT INTO public.warehouses(id,name,branch_id,is_active,is_default) VALUES(warehouse,'CI Warehouse',branch,true,true),(second_wh,'CI Negative Warehouse',second_branch,true,true);
 INSERT INTO public.branch_settings(branch_id,tax_enabled,tax_rate,allow_negative_stock) VALUES(branch,false,0,false)
 ON CONFLICT(branch_id) DO UPDATE SET allow_negative_stock=false;
 INSERT INTO public.branch_settings(branch_id,tax_enabled,tax_rate,allow_negative_stock) VALUES(second_branch,false,0,true) ON CONFLICT(branch_id) DO UPDATE SET allow_negative_stock=true;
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
 INSERT INTO public.raw_materials(id,code,name,unit_id,default_cost,is_active,branch_id) VALUES(second_raw,'CI-NEG-R-'||token,'CI Negative Raw',unit_id,0,true,second_branch);
 INSERT INTO public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id) VALUES
 (second_product,'CI Negative Product','CI-NEG-P-'||token,0,10,10,true,'manufactured',second_branch),
 (ready_product,'CI Ready No Stock','CI-READY-'||token,0,10,10,true,'ready',branch);
 INSERT INTO public.recipes(id,product_id,branch_id,name,yield_quantity,is_active) VALUES(second_recipe,second_product,second_branch,'CI Negative Recipe',1,true);
 INSERT INTO public.recipe_items(recipe_id,raw_material_id,quantity,wastage_percent) VALUES(second_recipe,second_raw,1,0);
 second_cart:=jsonb_build_array(jsonb_build_object('product_id',second_product,'quantity',1,'unit_name','piece','modifier_option_ids','[]'::jsonb));
 cart:=jsonb_build_array(
 jsonb_build_object('product_id',product_a,'quantity',2,'unit_name','piece','discount_amount',0,'modifier_option_ids','[]'::jsonb),
 jsonb_build_object('product_id',product_b,'quantity',1,'unit_name','piece','discount_amount',0,'modifier_option_ids',jsonb_build_array(option_id)));


 IF has_function_privilege('anon','public.preview_strict_direct_raw_shortage(uuid,uuid,jsonb)','execute')
 OR NOT has_function_privilege('authenticated','public.preview_strict_direct_raw_shortage(uuid,uuid,jsonb)','execute')
 OR has_function_privilege('authenticated','private.plan_strict_direct_raw_cart_v1(uuid,uuid,jsonb)','execute')
 OR has_function_privilege('authenticated','private.plan_explicit_raw_sale_line_v1(uuid,uuid,jsonb)','execute') THEN
  RAISE EXCEPTION 'preview or private helper grants not exact'; END IF;
 SELECT jsonb_build_object(
 'batches',(SELECT jsonb_agg(to_jsonb(b) ORDER BY b.id) FROM public.raw_material_batches b WHERE b.branch_id IN(branch,second_branch)),
 'sales',(SELECT count(*) FROM public.sales s WHERE s.branch_id IN(branch,second_branch)),
 'ledger',(SELECT count(*) FROM public.inventory_ledger l WHERE l.branch_id IN(branch,second_branch)),
 'journal',(SELECT count(*) FROM public.journal_entries j WHERE j.branch_id IN(branch,second_branch)),
 'purchases',(SELECT count(*) FROM public.purchases p WHERE p.branch_id IN(branch,second_branch)),
 'raws',(SELECT count(*) FROM public.raw_materials m WHERE m.branch_id IN(branch,second_branch)))
 INTO before_state;
 PERFORM set_config('app.user_id',cashier::text,true);
 PERFORM set_config('app.jwt',jsonb_build_object('sub',cashier,'role','authenticated')::text,true);
 EXECUTE 'SET LOCAL ROLE authenticated';
 IF public.can_permission('pos.payment.take') IS NOT TRUE OR public.is_pos_admin() THEN RAISE EXCEPTION 'strict cashier authority wrong'; END IF;
 preview:=public.preview_strict_direct_raw_shortage(branch,warehouse,cart);
 IF preview->>'success'<>'true' OR preview->>'preview_only'<>'true' OR preview ? 'checkout_refused'
 OR preview->'raw_shortage'->>'provenance'<>'premier_explicit_raw_cart_v1'
 OR preview->'raw_shortage'->>'branch_id'<>branch::text OR preview->'raw_shortage'->>'warehouse_id'<>warehouse::text
 OR jsonb_array_length(preview->'raw_shortage'->'shortages')<>3
 OR NOT preview->'raw_shortage'->'shortages' @> jsonb_build_array(
 jsonb_build_object('raw_material_id',flour,'shortage',2),jsonb_build_object('raw_material_id',salt,'shortage',.75),jsonb_build_object('raw_material_id',oil,'shortage',1))
 THEN RAISE EXCEPTION 'strict authorized preview mismatch: %',preview; END IF;
 preview:=public.preview_strict_direct_raw_shortage(second_branch,second_wh,second_cart);
 IF preview->>'error'<>'BRANCH_MISMATCH' OR preview ? 'raw_shortage' THEN RAISE EXCEPTION 'other branch preview not refused: %',preview; END IF;
 preview:=public.preview_strict_direct_raw_shortage(branch,second_wh,cart);
 IF preview->>'error'<>'WAREHOUSE_BRANCH_MISMATCH' OR preview ? 'raw_shortage' THEN RAISE EXCEPTION 'other warehouse preview not refused: %',preview; END IF;
 preview:=public.preview_strict_direct_raw_shortage(branch,warehouse,jsonb_build_array(jsonb_build_object('product_id',ready_product,'quantity',1)));
 IF preview->>'error'<>'NO_CONFIRMED_RAW_SHORTAGE' OR preview ? 'raw_shortage' THEN RAISE EXCEPTION 'product-stock-only should not produce raw list: %',preview; END IF;
 EXECUTE 'RESET ROLE';
 PERFORM set_config('app.user_id',second_cashier::text,true);
 PERFORM set_config('app.jwt',jsonb_build_object('sub',second_cashier,'role','authenticated')::text,true);
 -- Verify the existing effective policy in the privileged disposable fixture context
 -- with the same cashier JWT. The private helper is intentionally not granted.
 IF public.effective_allow_negative_stock(second_branch) IS NOT TRUE THEN RAISE EXCEPTION 'negative branch fixture policy wrong'; END IF;
 EXECUTE 'SET LOCAL ROLE authenticated';
 IF public.can_permission('pos.payment.take') IS NOT TRUE OR public.is_pos_admin() THEN
 RAISE EXCEPTION 'negative cashier fixture authority wrong'; END IF;
 preview:=public.preview_strict_direct_raw_shortage(second_branch,second_wh,second_cart);
 IF preview->>'error'<>'STRICT_RAW_SHORTAGE_UNAVAILABLE' OR preview ? 'raw_shortage' THEN RAISE EXCEPTION 'negative permitted branch got guidance: %',preview; END IF;
 EXECUTE 'RESET ROLE';
 PERFORM set_config('app.user_id',no_pay_user::text,true);
 PERFORM set_config('app.jwt',jsonb_build_object('sub',no_pay_user,'role','authenticated')::text,true);
 EXECUTE 'SET LOCAL ROLE authenticated';
 IF public.can_permission('pos.payment.take') IS TRUE THEN RAISE EXCEPTION 'no-payment role fixture invalid'; END IF;
 preview:=public.preview_strict_direct_raw_shortage(branch,warehouse,cart);
 IF preview->>'error'<>'PERMISSION_DENIED' OR preview ? 'raw_shortage' THEN RAISE EXCEPTION 'no-payment role got guidance: %',preview; END IF;
 EXECUTE 'RESET ROLE';
 SELECT jsonb_build_object(
 'batches',(SELECT jsonb_agg(to_jsonb(b) ORDER BY b.id) FROM public.raw_material_batches b WHERE b.branch_id IN(branch,second_branch)),
 'sales',(SELECT count(*) FROM public.sales s WHERE s.branch_id IN(branch,second_branch)),
 'ledger',(SELECT count(*) FROM public.inventory_ledger l WHERE l.branch_id IN(branch,second_branch)),
 'journal',(SELECT count(*) FROM public.journal_entries j WHERE j.branch_id IN(branch,second_branch)),
 'purchases',(SELECT count(*) FROM public.purchases p WHERE p.branch_id IN(branch,second_branch)),
 'raws',(SELECT count(*) FROM public.raw_materials m WHERE m.branch_id IN(branch,second_branch)))
 INTO after_state;
 IF after_state IS DISTINCT FROM before_state THEN RAISE EXCEPTION 'preview side effect'; END IF;
 RAISE NOTICE 'Strict preflight authorized 3 shortages; negative branch, other branch/warehouse, product-only, no-payment refused; read-only parity';
END $fixture$;
ROLLBACK;
