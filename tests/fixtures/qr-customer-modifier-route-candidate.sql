-- TEST-ONLY routed candidate. These replacements are exercised exclusively in an
-- isolated rolled-back fixture and are not a migration or release instruction.
CREATE FUNCTION qr_private.customer_items_canonical_candidate(p_items jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE i jsonb; result jsonb:='[]'; item jsonb; ids uuid[]; option_values jsonb;
BEGIN
  -- The existing entrypoints already enforce packet size, quantity, quote and notes.
  FOR i IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    option_values:=COALESCE(i->'modifier_option_ids','[]'::jsonb);
    IF jsonb_typeof(option_values) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'QR_INVALID_ITEMS'; END IF;
    IF jsonb_array_length(option_values)>30 OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(option_values) e
       WHERE jsonb_typeof(e.value) IS DISTINCT FROM 'string'
          OR (e.value #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    ) THEN RAISE EXCEPTION 'QR_INVALID_ITEMS'; END IF;
    SELECT COALESCE(array_agg(value::uuid ORDER BY value::uuid),'{}'::uuid[]) INTO ids FROM jsonb_array_elements_text(option_values);
    IF cardinality(ids)<>(SELECT count(DISTINCT value) FROM unnest(ids) AS u(value)) THEN
      RAISE EXCEPTION 'QR_MODIFIER_INVALID'; END IF;
    item:=jsonb_build_object('product_id',(i->>'product_id')::uuid,'quantity',(i->>'quantity')::integer,
      'price',(i->>'price')::numeric,'notes',COALESCE(i->>'notes',''));
    IF cardinality(ids)>0 THEN item:=item||jsonb_build_object('modifier_option_ids',to_jsonb(ids)); END IF;
    result:=result||jsonb_build_array(item);
  END LOOP;
  IF (SELECT count(DISTINCT (value->>'product_id',COALESCE(value->'modifier_option_ids','[]'::jsonb)))
      FROM jsonb_array_elements(result))<>jsonb_array_length(result) THEN RAISE EXCEPTION 'QR_DUPLICATE_PRODUCT'; END IF;
  -- Existing option-less requests retain the byte-equivalent canonical data and ordering.
  IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(result) v WHERE v.value ? 'modifier_option_ids') THEN
    RETURN (SELECT jsonb_agg(jsonb_build_object('product_id',(value->>'product_id')::uuid,
      'quantity',(value->>'quantity')::integer,'price',(value->>'price')::numeric,
      'notes',COALESCE(value->>'notes','')) ORDER BY value->>'product_id') FROM jsonb_array_elements(p_items));
  END IF;
  -- Selected lines are sorted by product and canonical option array.
  RETURN (SELECT jsonb_agg(value ORDER BY value->>'product_id',COALESCE(value->'modifier_option_ids','[]'::jsonb))
    FROM jsonb_array_elements(result));
END $$;

CREATE FUNCTION qr_private.customer_line_snapshot_candidate(p_branch uuid,p_line jsonb,p_name text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE quote jsonb; result jsonb;
BEGIN
  quote:=qr_private.customer_modifier_quote_candidate(p_branch,(p_line->>'product_id')::uuid,
    COALESCE(p_line->'modifier_option_ids','[]'::jsonb));
  IF NOT COALESCE((quote->>'success')::boolean,false) THEN RAISE EXCEPTION 'QR_MODIFIER_UNAVAILABLE: %',quote->>'error'; END IF;
  IF (quote->>'price')::numeric<>(p_line->>'price')::numeric THEN RAISE EXCEPTION 'QR_PRICE_CHANGED'; END IF;
  result:=p_line||jsonb_build_object('name',p_name);
  IF jsonb_array_length(COALESCE(p_line->'modifier_option_ids','[]'::jsonb))>0 THEN
    result:=result||jsonb_build_object('modifiers_snapshot',quote->'snapshot');
  END IF;
  RETURN result;
END $$;

CREATE FUNCTION qr_private.customer_assert_snapshot_candidate(p_branch uuid,p_line jsonb,p_name text)
RETURNS void LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE checked jsonb;
BEGIN
  checked:=qr_private.customer_line_snapshot_candidate(p_branch,p_line-ARRAY['name','modifiers_snapshot']::text[],p_name);
  IF COALESCE(checked->'modifiers_snapshot','[]'::jsonb) IS DISTINCT FROM COALESCE(p_line->'modifiers_snapshot','[]'::jsonb) THEN
    RAISE EXCEPTION 'QR_MODIFIER_CHANGED'; END IF;
END $$;
REVOKE ALL ON FUNCTION qr_private.customer_items_canonical_candidate(jsonb),
 qr_private.customer_line_snapshot_candidate(uuid,jsonb,text),qr_private.customer_assert_snapshot_candidate(uuid,jsonb,text)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION qr_private.menu_core_scoped(p_token text,p_include_tables boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE t public.dining_tables; result jsonb; v_branch_link boolean:=false;
BEGIN
  IF p_token IS NULL OR length(p_token) <> 64 THEN RAISE EXCEPTION 'QR_LINK_INVALID'; END IF;
  SELECT d.* INTO t FROM public.dining_tables d
    JOIN qr_private.table_links l ON l.table_id=d.id
    JOIN public.branches b ON b.id=d.branch_id
    WHERE l.token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex')
      AND l.enabled AND l.branch_id=d.branch_id AND d.is_active AND b.is_active;
  IF t.id IS NULL THEN
    SELECT d.* INTO t FROM qr_private.branch_qr_links bl
    JOIN public.branches b ON b.id=bl.branch_id AND b.is_active
    JOIN LATERAL (
      SELECT * FROM public.dining_tables
      WHERE branch_id=bl.branch_id
      ORDER BY (id=bl.anchor_table_id) DESC,is_active DESC,id LIMIT 1
    ) d ON true
    WHERE bl.token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
    v_branch_link:=t.id IS NOT NULL;
  END IF;
  IF t.id IS NULL THEN RAISE EXCEPTION 'QR_LINK_INVALID'; END IF;
  IF NOT COALESCE((SELECT enabled FROM qr_private.branch_settings WHERE branch_id=t.branch_id),true) THEN RAISE EXCEPTION 'QR_DISABLED'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'description',p.description,
    'price',round(p.sale_price,2),'image_url',p.image_url,'category_id',p.category_id,'category_name',c.name,'modifier_groups',qr_private.customer_modifier_catalog_candidate(t.branch_id,p.id)) ORDER BY p.name),'[]') INTO result
    FROM public.products p JOIN qr_private.menu_products m ON m.product_id=p.id AND m.branch_id=p.branch_id
    LEFT JOIN public.categories c ON c.id=p.category_id AND c.branch_id=p.branch_id
    WHERE p.branch_id=t.branch_id AND p.is_active AND p.sale_price>=0
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(qr_private.customer_modifier_catalog_candidate(t.branch_id,p.id)) g
        WHERE jsonb_array_length(g.value->'options')<(g.value->>'min_selections')::int);
  RETURN jsonb_build_object('table_name',CASE WHEN v_branch_link THEN 'اختر طاولتك' ELSE t.name END,'table_id',CASE WHEN v_branch_link THEN NULL ELSE t.id END,'products',result,
    'branch_name',(SELECT name FROM public.branches WHERE id=t.branch_id),
    'appearance',COALESCE((SELECT appearance FROM qr_private.branch_settings WHERE branch_id=t.branch_id),'{}'::jsonb),
    'currency',COALESCE(NULLIF((SELECT currency FROM public.branch_settings WHERE branch_id=t.branch_id),''),'ج.م'),
    'tables',CASE WHEN p_include_tables THEN qr_private.tables(t.branch_id) ELSE NULL END);
END $function$;

CREATE OR REPLACE FUNCTION qr_private.submit_selected_core(p_token text, p_key uuid, p_items jsonb, p_table uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE t public.dining_tables; l qr_private.table_links; r qr_private.requests;
  i jsonb; p public.products; snapshot jsonb := '[]'; canonical jsonb; origin_id uuid;
BEGIN
  IF p_key IS NULL OR p_token IS NULL OR length(p_token)<>64 THEN RAISE EXCEPTION 'QR_LINK_INVALID'; END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items)<>'array' THEN RAISE EXCEPTION 'QR_INVALID_ITEMS'; END IF;
  IF jsonb_array_length(p_items) NOT BETWEEN 1 AND 30 OR octet_length(p_items::text)>16000 THEN RAISE EXCEPTION 'QR_INVALID_ITEMS'; END IF;
  SELECT table_id INTO origin_id FROM qr_private.table_links WHERE token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
  IF origin_id IS NULL THEN
    SELECT d.id INTO origin_id FROM qr_private.branch_qr_links bl
    JOIN LATERAL (
      SELECT id FROM public.dining_tables
      WHERE branch_id=bl.branch_id
      ORDER BY (id=bl.anchor_table_id) DESC,is_active DESC,id LIMIT 1
    ) d ON true
    WHERE bl.token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
    IF p_table IS NULL THEN RAISE EXCEPTION 'QR_TABLE_INVALID'; END IF;
  END IF;
  IF origin_id IS NULL THEN RAISE EXCEPTION 'QR_LINK_INVALID'; END IF;
  -- Stable lock order also serializes key reuse across different selected tables.
  PERFORM 1 FROM public.dining_tables WHERE id IN (origin_id,COALESCE(p_table,origin_id)) ORDER BY id FOR UPDATE;
  l:=qr_private.guest_scope(p_token,repeat('0',64));
  SELECT * INTO t FROM public.dining_tables WHERE id=COALESCE(p_table,origin_id);
  IF NOT l.enabled OR l.token_hash<>encode(sha256(convert_to(p_token,'UTF8')),'hex')
    OR (NOT EXISTS(SELECT 1 FROM public.dining_tables d WHERE d.id=origin_id AND d.branch_id=l.branch_id AND d.is_active)
        AND NOT EXISTS(SELECT 1 FROM qr_private.branch_qr_links bl WHERE bl.branch_id=l.branch_id AND bl.token_hash=l.token_hash))
    OR NOT EXISTS(SELECT 1 FROM public.branches WHERE id=l.branch_id AND is_active) THEN RAISE EXCEPTION 'QR_LINK_INVALID'; END IF;
  IF t.id IS NULL OR t.branch_id<>l.branch_id OR NOT t.is_active THEN RAISE EXCEPTION 'QR_TABLE_INVALID'; END IF;
  IF NOT COALESCE((SELECT enabled FROM qr_private.branch_settings WHERE branch_id=l.branch_id),true) THEN RAISE EXCEPTION 'QR_DISABLED'; END IF;
  -- Preserve the bounded legacy packet and validate selected option IDs in the private canonical helper.
  FOR i IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    IF jsonb_typeof(i)<>'object' OR i->>'product_id' IS NULL
      OR jsonb_typeof(i->'quantity') IS DISTINCT FROM 'number'
      OR (i->>'quantity')::numeric NOT BETWEEN 1 AND 99
      OR trunc((i->>'quantity')::numeric)<>(i->>'quantity')::numeric
      OR jsonb_typeof(i->'price') IS DISTINCT FROM 'number'
      OR (i->>'price')::numeric < 0
      OR (i ? 'notes' AND jsonb_typeof(i->'notes')<>'string')
      OR length(COALESCE(i->>'notes',''))>300 THEN RAISE EXCEPTION 'QR_INVALID_ITEMS'; END IF;
  END LOOP;
  canonical:=qr_private.customer_items_canonical_candidate(p_items);
  SELECT * INTO r FROM qr_private.requests WHERE generation=l.generation AND request_key=p_key;
  IF r.id IS NOT NULL THEN
    IF r.payload<>canonical OR r.requested_table_id<>t.id THEN RAISE EXCEPTION 'QR_IDEMPOTENCY_CONFLICT'; END IF;
    RETURN jsonb_build_object('id',r.id,'status',r.status);
  END IF;
  IF (SELECT count(*) FROM qr_private.requests WHERE table_id=t.id AND created_at>now()-interval '1 minute')>=10
    OR (SELECT count(*) FROM qr_private.requests WHERE table_id=t.id AND status='pending')>=20 THEN RAISE EXCEPTION 'QR_RATE_LIMITED'; END IF;
  FOR i IN SELECT value FROM jsonb_array_elements(canonical) ORDER BY value->>'product_id' LOOP
    SELECT x.* INTO p FROM public.products x JOIN qr_private.menu_products m ON m.product_id=x.id AND m.branch_id=x.branch_id
      WHERE x.id=(i->>'product_id')::uuid AND x.branch_id=t.branch_id AND x.is_active FOR SHARE OF x;
    IF p.id IS NULL THEN RAISE EXCEPTION 'QR_PRODUCT_UNAVAILABLE'; END IF;
    snapshot:=snapshot||jsonb_build_array(qr_private.customer_line_snapshot_candidate(t.branch_id,i,p.name));
  END LOOP;
  IF (SELECT count(*) FROM public.orders o WHERE o.table_id=t.id AND o.status IN ('open','held')
    AND EXISTS(SELECT 1 FROM public.order_items oi WHERE oi.order_id=o.id AND oi.quantity>0))>1 THEN RAISE EXCEPTION 'QR_AMBIGUOUS_TABLE'; END IF;
  INSERT INTO qr_private.requests(table_id,requested_table_id,branch_id,generation,request_key,payload,items,target_order_id)
    VALUES(t.id,t.id,t.branch_id,l.generation,p_key,canonical,snapshot,
      (SELECT o.id FROM public.orders o WHERE o.table_id=t.id AND o.status IN ('open','held')
        AND EXISTS(SELECT 1 FROM public.order_items oi WHERE oi.order_id=o.id AND oi.quantity>0))) RETURNING * INTO r;
  RETURN jsonb_build_object('id',r.id,'status',r.status);
END $function$;

CREATE OR REPLACE FUNCTION qr_private.guest_place(p_token text,p_session text,p_key uuid,p_items jsonb,p_table uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE l qr_private.table_links;v qr_private.visits;r qr_private.requests;i jsonb;p public.products;canonical jsonb;snapshot jsonb:='[]';result jsonb;code text;
BEGIN
 IF NOT qr_private.checkin_enabled(p_token) THEN RETURN qr_private.place_core(p_token,p_session,p_key,p_items,p_table); END IF;
 l:=qr_private.guest_scope(p_token,p_session);v:=qr_private.visit(p_token,p_session);
 IF NOT COALESCE((SELECT enabled FROM qr_private.branch_settings WHERE branch_id=l.branch_id),true) THEN RAISE EXCEPTION 'QR_DISABLED';END IF;
 PERFORM 1 FROM public.dining_tables WHERE id IN(l.table_id,v.table_id) ORDER BY id FOR UPDATE;
 SELECT * INTO v FROM qr_private.visits WHERE id=v.id FOR UPDATE;
 IF v.guest_hash<>encode(sha256(convert_to(p_session,'UTF8')),'hex') THEN RAISE EXCEPTION 'QR_CHECKIN_REQUIRED';END IF;
 IF v.status='closed' OR v.expires_at<=now() THEN RAISE EXCEPTION 'QR_VISIT_CLOSED';END IF;
 IF v.order_type='delivery' AND length(trim(COALESCE(v.address,''))) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'QR_ADDRESS_REQUIRED'; END IF;
 IF p_table IS DISTINCT FROM v.table_id THEN RAISE EXCEPTION 'QR_TABLE_LOCKED';END IF;
 IF p_key IS NULL OR p_items IS NULL OR jsonb_typeof(p_items)<>'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 30 OR octet_length(p_items::text)>16000 THEN RAISE EXCEPTION 'QR_INVALID_ITEMS'; END IF;
  -- Preserve the bounded legacy packet and validate selected option IDs in the private canonical helper.
  FOR i IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    IF jsonb_typeof(i)<>'object' OR i->>'product_id' IS NULL
      OR jsonb_typeof(i->'quantity') IS DISTINCT FROM 'number'
      OR (i->>'quantity')::numeric NOT BETWEEN 1 AND 99
      OR trunc((i->>'quantity')::numeric)<>(i->>'quantity')::numeric
      OR jsonb_typeof(i->'price') IS DISTINCT FROM 'number'
      OR (i->>'price')::numeric < 0
      OR (i ? 'notes' AND jsonb_typeof(i->'notes')<>'string')
      OR length(COALESCE(i->>'notes',''))>300 THEN RAISE EXCEPTION 'QR_INVALID_ITEMS'; END IF;
  END LOOP;
  canonical:=qr_private.customer_items_canonical_candidate(p_items);

 SELECT * INTO r FROM qr_private.requests WHERE generation=l.generation AND request_key=p_key;
 IF r.id IS NOT NULL THEN
  IF r.visit_id IS DISTINCT FROM v.id OR r.payload<>canonical THEN RAISE EXCEPTION 'QR_IDEMPOTENCY_CONFLICT';END IF;
  RETURN jsonb_build_object('id',r.id,'status',r.status);
 END IF;
 IF v.status='pending' AND EXISTS(SELECT 1 FROM qr_private.requests WHERE visit_id=v.id AND status='pending') THEN RAISE EXCEPTION 'QR_WAIT_FOR_APPROVAL'; END IF;
 IF (SELECT count(*) FROM qr_private.requests WHERE visit_id=v.id AND created_at>now()-interval '1 minute')>=5 OR (SELECT count(*) FROM qr_private.requests WHERE visit_id=v.id AND status='pending')>=20 THEN RAISE EXCEPTION 'QR_RATE_LIMITED';END IF;
 IF v.order_type='dine_in' THEN
  result:=qr_private.submit_selected_core(p_token,p_key,p_items,v.table_id);
  UPDATE qr_private.requests SET visit_id=v.id,guest_hash=v.guest_hash WHERE id=(result->>'id')::uuid;
 ELSE
  FOR i IN SELECT value FROM jsonb_array_elements(canonical) ORDER BY value->>'product_id' LOOP
    SELECT x.* INTO p FROM public.products x JOIN qr_private.menu_products m ON m.product_id=x.id AND m.branch_id=x.branch_id
      WHERE x.id=(i->>'product_id')::uuid AND x.branch_id=v.branch_id AND x.is_active FOR SHARE OF x;
    IF p.id IS NULL THEN RAISE EXCEPTION 'QR_PRODUCT_UNAVAILABLE'; END IF;
    snapshot:=snapshot||jsonb_build_array(qr_private.customer_line_snapshot_candidate(v.branch_id,i,p.name));
  END LOOP;

  INSERT INTO qr_private.requests(table_id,requested_table_id,branch_id,generation,request_key,payload,items,guest_hash,visit_id,order_type,target_order_id)
  VALUES(NULL,NULL,v.branch_id,l.generation,p_key,canonical,snapshot,v.guest_hash,v.id,v.order_type,v.order_id) RETURNING * INTO r;
  result:=jsonb_build_object('id',r.id,'status',r.status);
 END IF;
 IF v.pin_hash IS NULL THEN code:=qr_private.new_pin(v.id);END IF;
 RETURN result||jsonb_build_object('recovery_code',code);
END $$;

CREATE OR REPLACE FUNCTION qr_private.decide(p_id uuid, p_accept boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r qr_private.requests; t public.dining_tables; o public.orders;
  i jsonb; p public.products; result jsonb; new_items jsonb; n integer; actual_price numeric;
  matched_item uuid; item_note text; candidate_ids uuid[]; actual_snapshot jsonb; staff_quote jsonb;
BEGIN
  SELECT * INTO r FROM qr_private.requests WHERE id=p_id;
  IF r.id IS NULL OR p_accept IS NULL THEN RAISE EXCEPTION 'QR_REQUEST_NOT_FOUND'; END IF;
  PERFORM qr_private.require_staff(r.branch_id,'pos.order.edit');
  -- Shared lock order with submit/rotate; repeated accepts serialize here.
  SELECT * INTO t FROM public.dining_tables WHERE id=r.table_id FOR UPDATE;
  SELECT * INTO r FROM qr_private.requests WHERE id=p_id FOR UPDATE;
  IF r.status<>'pending' THEN
    IF (r.status='accepted')<>p_accept THEN RAISE EXCEPTION 'QR_ALREADY_DECIDED'; END IF;
    RETURN jsonb_build_object('status',r.status,'order_id',r.order_id);
  END IF;
  IF p_accept THEN
    IF r.created_at < now()-interval '30 minutes' THEN RAISE EXCEPTION 'QR_REQUEST_EXPIRED'; END IF;
    IF NOT t.is_active OR t.branch_id<>r.branch_id OR NOT EXISTS(SELECT 1 FROM public.branches WHERE id=r.branch_id AND is_active) THEN RAISE EXCEPTION 'QR_LINK_INVALID'; END IF;
    FOR i IN SELECT value FROM jsonb_array_elements(r.items) ORDER BY value->>'product_id' LOOP
      SELECT x.* INTO p FROM public.products x JOIN qr_private.menu_products m ON m.product_id=x.id AND m.branch_id=x.branch_id
        WHERE x.id=(i->>'product_id')::uuid AND x.branch_id=r.branch_id AND x.is_active FOR SHARE OF x;
      IF p.id IS NULL THEN RAISE EXCEPTION 'QR_PRODUCT_UNAVAILABLE'; END IF;
      PERFORM qr_private.customer_assert_snapshot_candidate(r.branch_id,i,p.name);
      staff_quote:=public.resolve_product_modifiers(p.id,r.branch_id,COALESCE(i->'modifier_option_ids','[]'::jsonb));
      IF NOT COALESCE((staff_quote->>'success')::boolean,false)
        OR COALESCE(staff_quote->'snapshot','[]'::jsonb) IS DISTINCT FROM COALESCE(i->'modifiers_snapshot','[]'::jsonb)
        OR round(greatest(p.sale_price+COALESCE((staff_quote->>'price_delta')::numeric,0),0),2)<>(i->>'price')::numeric
      THEN RAISE EXCEPTION 'QR_MODIFIER_CHANGED'; END IF;
    END LOOP;
    SELECT count(*) INTO n FROM public.orders WHERE table_id=t.id AND status IN ('open','held')
      AND EXISTS(SELECT 1 FROM public.order_items WHERE order_id=orders.id AND quantity>0);
    IF n>1 THEN RAISE EXCEPTION 'QR_AMBIGUOUS_TABLE'; END IF;
    SELECT * INTO o FROM public.orders WHERE table_id=t.id AND status IN ('open','held')
      AND EXISTS(SELECT 1 FROM public.order_items WHERE order_id=orders.id AND quantity>0) FOR UPDATE;
    IF r.target_order_id IS NOT NULL AND r.target_order_id IS DISTINCT FROM o.id THEN RAISE EXCEPTION 'QR_TABLE_SESSION_CHANGED'; END IF;
    IF o.id IS NOT NULL THEN
      IF o.branch_id<>r.branch_id OR o.order_type<>'dine_in' OR (o.cashier_id IS DISTINCT FROM auth.uid() AND NOT public.can_manage_other_pos_orders()) THEN RAISE EXCEPTION 'QR_ORDER_OPERATOR_REQUIRED'; END IF;
      FOR i IN SELECT value FROM jsonb_array_elements(r.items) LOOP
        candidate_ids:=ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(COALESCE(i->'modifier_option_ids','[]'::jsonb)) ORDER BY value::uuid);
        -- Match the POS cart configuration without changing sent quantities or prior discounts.
        SELECT oi.id INTO matched_item FROM public.order_items oi
          WHERE oi.order_id=o.id AND oi.product_id=(i->>'product_id')::uuid AND oi.unit_name='piece'
            AND oi.modifier_option_ids=candidate_ids AND COALESCE(oi.notes,'')=COALESCE(i->>'notes','')
            AND oi.discount_amount=0 AND oi.bonus_quantity=0 AND oi.unit_price=(i->>'price')::numeric
          ORDER BY oi.created_at,oi.id LIMIT 1 FOR UPDATE;
        IF matched_item IS NOT NULL THEN
          UPDATE public.order_items SET quantity=quantity+(i->>'quantity')::numeric WHERE id=matched_item RETURNING unit_price,modifiers_snapshot INTO actual_price,actual_snapshot;
        ELSE
          item_note:=NULLIF(i->>'notes','');
          IF EXISTS(SELECT 1 FROM public.order_items oi WHERE oi.order_id=o.id AND oi.product_id=(i->>'product_id')::uuid
            AND oi.modifier_option_ids=candidate_ids AND COALESCE(oi.notes,'')=COALESCE(item_note,'')) THEN
            item_note:=concat_ws(E'\n',item_note,'[QR '||r.id::text||']');
          END IF;
          INSERT INTO public.order_items(order_id,product_id,unit_name,quantity,unit_price,notes,modifier_option_ids)
            VALUES(o.id,(i->>'product_id')::uuid,'piece',(i->>'quantity')::numeric,(i->>'price')::numeric,item_note,candidate_ids) RETURNING unit_price,modifiers_snapshot INTO actual_price,actual_snapshot;
        END IF;
        IF actual_price<>(i->>'price')::numeric THEN RAISE EXCEPTION 'QR_PRICE_CHANGED'; END IF;
        IF actual_snapshot IS DISTINCT FROM COALESCE(i->'modifiers_snapshot','[]'::jsonb) THEN RAISE EXCEPTION 'QR_MODIFIER_CHANGED'; END IF;
      END LOOP;
    ELSE
      PERFORM qr_private.require_staff(r.branch_id,'pos.order.create');
      SELECT jsonb_agg(value||jsonb_build_object('unit_name','piece','unit_price',value->'price')) INTO new_items FROM jsonb_array_elements(r.items);
      result:=public.create_order(p_branch_id=>r.branch_id,p_order_type=>'dine_in',p_table_id=>t.id,p_items=>new_items);
      IF NOT COALESCE((result->>'success')::boolean,false) THEN RAISE EXCEPTION 'QR_CREATE_FAILED: %',result->>'error'; END IF;
      o.id:=(result->>'order_id')::uuid;
    END IF;
    -- Existing authoritative pricing / ownership / totals triggers remain active.
    -- A changed trigger price must roll back the entire acceptance too.
    IF result IS NOT NULL AND (
      (SELECT count(*) FROM public.order_items oi WHERE oi.order_id=o.id)<>jsonb_array_length(r.items)
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(r.items) line
        WHERE NOT EXISTS(SELECT 1 FROM public.order_items oi WHERE oi.order_id=o.id
          AND oi.product_id=(line.value->>'product_id')::uuid
          AND oi.modifier_option_ids=ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(COALESCE(line.value->'modifier_option_ids','[]'::jsonb)) ORDER BY value::uuid)
          AND oi.quantity=(line.value->>'quantity')::numeric AND oi.unit_price=(line.value->>'price')::numeric
          AND COALESCE(oi.notes,'')=COALESCE(line.value->>'notes','')
          AND oi.modifiers_snapshot=COALESCE(line.value->'modifiers_snapshot','[]'::jsonb)))
    ) THEN RAISE EXCEPTION 'QR_MODIFIER_CHANGED'; END IF;
    -- Item triggers already recalculate totals including existing line discounts and branch tax.
    UPDATE public.orders SET qr_revision=qr_revision+1 WHERE id=o.id;
  END IF;
  UPDATE qr_private.requests SET status=CASE WHEN p_accept THEN 'accepted' ELSE 'rejected' END,
    order_id=o.id,decided_by=auth.uid(),decided_at=now() WHERE id=p_id RETURNING * INTO r;
  RETURN jsonb_build_object('status',r.status,'order_id',r.order_id);
END $$;

CREATE OR REPLACE FUNCTION qr_private.decide_delivery(p_id uuid, p_accept boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r qr_private.requests; t public.dining_tables; o public.orders;
  i jsonb; p public.products; result jsonb; new_items jsonb; n integer; actual_price numeric;
  matched_item uuid; item_note text; candidate_ids uuid[]; actual_snapshot jsonb; staff_quote jsonb; v qr_private.visits; profile qr_private.customer_profiles;
BEGIN
  SELECT * INTO r FROM qr_private.requests WHERE id=p_id;
  IF r.id IS NULL OR p_accept IS NULL THEN RAISE EXCEPTION 'QR_REQUEST_NOT_FOUND'; END IF;
  PERFORM qr_private.require_staff(r.branch_id,'pos.order.edit');
  SELECT * INTO v FROM qr_private.visits WHERE id=r.visit_id;
  SELECT * INTO profile FROM qr_private.customer_profiles WHERE id=v.profile_id;
  -- Same origin table lock as guest intake and device resume.
  SELECT * INTO t FROM public.dining_tables WHERE id=v.origin_table_id FOR UPDATE;
  SELECT * INTO r FROM qr_private.requests WHERE id=p_id FOR UPDATE;
  IF r.status<>'pending' THEN
    IF (r.status='accepted')<>p_accept THEN RAISE EXCEPTION 'QR_ALREADY_DECIDED'; END IF;
    RETURN jsonb_build_object('status',r.status,'order_id',r.order_id);
  END IF;
  IF p_accept THEN
    IF r.created_at < now()-interval '30 minutes' THEN RAISE EXCEPTION 'QR_REQUEST_EXPIRED'; END IF;
    IF v.status='closed' OR v.expires_at<=now() THEN RAISE EXCEPTION 'QR_VISIT_CLOSED'; END IF;
    FOR i IN SELECT value FROM jsonb_array_elements(r.items) ORDER BY value->>'product_id' LOOP
      SELECT x.* INTO p FROM public.products x JOIN qr_private.menu_products m ON m.product_id=x.id AND m.branch_id=x.branch_id
        WHERE x.id=(i->>'product_id')::uuid AND x.branch_id=r.branch_id AND x.is_active FOR SHARE OF x;
      IF p.id IS NULL THEN RAISE EXCEPTION 'QR_PRODUCT_UNAVAILABLE'; END IF;
      PERFORM qr_private.customer_assert_snapshot_candidate(r.branch_id,i,p.name);
      staff_quote:=public.resolve_product_modifiers(p.id,r.branch_id,COALESCE(i->'modifier_option_ids','[]'::jsonb));
      IF NOT COALESCE((staff_quote->>'success')::boolean,false)
        OR COALESCE(staff_quote->'snapshot','[]'::jsonb) IS DISTINCT FROM COALESCE(i->'modifiers_snapshot','[]'::jsonb)
        OR round(greatest(p.sale_price+COALESCE((staff_quote->>'price_delta')::numeric,0),0),2)<>(i->>'price')::numeric
      THEN RAISE EXCEPTION 'QR_MODIFIER_CHANGED'; END IF;
    END LOOP;
    SELECT * INTO o FROM public.orders WHERE id=v.order_id AND branch_id=r.branch_id AND status IN('open','held') FOR UPDATE;
    IF o.id IS NOT NULL THEN
      IF o.branch_id<>r.branch_id OR o.order_type IS DISTINCT FROM (CASE WHEN v.order_type='pickup' THEN 'takeaway' ELSE 'delivery' END) OR (o.cashier_id IS DISTINCT FROM auth.uid() AND NOT public.can_manage_other_pos_orders()) THEN RAISE EXCEPTION 'QR_ORDER_OPERATOR_REQUIRED'; END IF;
      FOR i IN SELECT value FROM jsonb_array_elements(r.items) LOOP
        candidate_ids:=ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(COALESCE(i->'modifier_option_ids','[]'::jsonb)) ORDER BY value::uuid);
        -- Match the POS cart configuration without changing sent quantities or prior discounts.
        SELECT oi.id INTO matched_item FROM public.order_items oi
          WHERE oi.order_id=o.id AND oi.product_id=(i->>'product_id')::uuid AND oi.unit_name='piece'
            AND oi.modifier_option_ids=candidate_ids AND COALESCE(oi.notes,'')=COALESCE(i->>'notes','')
            AND oi.discount_amount=0 AND oi.bonus_quantity=0 AND oi.unit_price=(i->>'price')::numeric
          ORDER BY oi.created_at,oi.id LIMIT 1 FOR UPDATE;
        IF matched_item IS NOT NULL THEN
          UPDATE public.order_items SET quantity=quantity+(i->>'quantity')::numeric WHERE id=matched_item RETURNING unit_price,modifiers_snapshot INTO actual_price,actual_snapshot;
        ELSE
          item_note:=NULLIF(i->>'notes','');
          IF EXISTS(SELECT 1 FROM public.order_items oi WHERE oi.order_id=o.id AND oi.product_id=(i->>'product_id')::uuid
            AND oi.modifier_option_ids=candidate_ids AND COALESCE(oi.notes,'')=COALESCE(item_note,'')) THEN
            item_note:=concat_ws(E'\n',item_note,'[QR '||r.id::text||']');
          END IF;
          INSERT INTO public.order_items(order_id,product_id,unit_name,quantity,unit_price,notes,modifier_option_ids)
            VALUES(o.id,(i->>'product_id')::uuid,'piece',(i->>'quantity')::numeric,(i->>'price')::numeric,item_note,candidate_ids) RETURNING unit_price,modifiers_snapshot INTO actual_price,actual_snapshot;
        END IF;
        IF actual_price<>(i->>'price')::numeric THEN RAISE EXCEPTION 'QR_PRICE_CHANGED'; END IF;
        IF actual_snapshot IS DISTINCT FROM COALESCE(i->'modifiers_snapshot','[]'::jsonb) THEN RAISE EXCEPTION 'QR_MODIFIER_CHANGED'; END IF;
      END LOOP;
    ELSE
      PERFORM qr_private.require_staff(r.branch_id,'pos.order.create');
      SELECT jsonb_agg(value||jsonb_build_object('unit_name','piece','unit_price',value->'price')) INTO new_items FROM jsonb_array_elements(r.items);
      IF v.order_type='pickup' THEN
        result:=public.create_order(p_branch_id=>r.branch_id,p_order_type=>'takeaway',
          p_items=>new_items,p_notes=>'استلام من المطعم: '||profile.name||' · '||profile.phone);
      ELSE
        result:=public.create_service_order(p_branch_id=>r.branch_id,p_order_type=>'delivery',p_items=>new_items,p_service_details=>jsonb_build_object('phone',profile.phone,'address',v.address,'note','طلب عميل: '||profile.name));
      END IF;
      IF NOT COALESCE((result->>'success')::boolean,false) THEN RAISE EXCEPTION 'QR_CREATE_FAILED: %',result->>'error'; END IF;
      o.id:=(result->>'order_id')::uuid;
    END IF;
    -- Existing authoritative pricing / ownership / totals triggers remain active.
    -- A changed trigger price must roll back the entire acceptance too.
    IF result IS NOT NULL AND (
      (SELECT count(*) FROM public.order_items oi WHERE oi.order_id=o.id)<>jsonb_array_length(r.items)
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(r.items) line
        WHERE NOT EXISTS(SELECT 1 FROM public.order_items oi WHERE oi.order_id=o.id
          AND oi.product_id=(line.value->>'product_id')::uuid
          AND oi.modifier_option_ids=ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(COALESCE(line.value->'modifier_option_ids','[]'::jsonb)) ORDER BY value::uuid)
          AND oi.quantity=(line.value->>'quantity')::numeric AND oi.unit_price=(line.value->>'price')::numeric
          AND COALESCE(oi.notes,'')=COALESCE(line.value->>'notes','')
          AND oi.modifiers_snapshot=COALESCE(line.value->'modifiers_snapshot','[]'::jsonb)))
    ) THEN RAISE EXCEPTION 'QR_MODIFIER_CHANGED'; END IF;
    -- Item triggers already recalculate totals including existing line discounts and branch tax.
    UPDATE public.orders SET qr_revision=qr_revision+1 WHERE id=o.id;
  END IF;
  UPDATE qr_private.requests SET status=CASE WHEN p_accept THEN 'accepted' ELSE 'rejected' END,
    order_id=o.id,decided_by=auth.uid(),decided_at=now() WHERE id=p_id RETURNING * INTO r;
  RETURN jsonb_build_object('status',r.status,'order_id',r.order_id);
END $$;

-- Keep the existing tracking scope and totals intact; expose server snapshots
-- only on configured lines. Refuse an unexpected installed source anchor.
DO $candidate_track$
DECLARE definition text; anchor text:= $anchor$jsonb_build_object('name',p.name,'quantity',oi.quantity,'unit_price',oi.unit_price,'total',oi.total)$anchor$;
BEGIN
  SELECT pg_get_functiondef('qr_private.track_core(text,text)'::regprocedure) INTO definition;
  IF (length(definition)-length(replace(definition,anchor,'')))/length(anchor)<>1 THEN
    RAISE EXCEPTION 'QR_MODIFIER_DRAFT_TRACK_SOURCE_DRIFT'; END IF;
  EXECUTE replace(definition,anchor,anchor||$replacement$||CASE WHEN jsonb_array_length(COALESCE(oi.modifiers_snapshot,'[]'::jsonb))>0
    THEN jsonb_build_object('modifiers_snapshot',oi.modifiers_snapshot) ELSE '{}'::jsonb END$replacement$);
END $candidate_track$;
