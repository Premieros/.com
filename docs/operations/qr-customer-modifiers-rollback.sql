-- REVIEW-ONLY, guarded function-only reversal of migration 20270101124851.
-- Not a migration, not disaster recovery, not a customer-data backup. Run only
-- after independent authorization and exact manual traffic quiescence. Never
-- use this file to erase or modify accepted requests, orders, sales or stock.
-- Operator must explicitly set the reviewed migration marker and verified
-- quiescence marker in the same transaction; these are not authorization.
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='45s';
DO $quiesce$
BEGIN
 IF current_setting('app.qr_modifier_rollback_reviewed',true) IS DISTINCT FROM '20270101124851'
 OR current_setting('app.qr_modifier_rollback_quiesced',true) IS DISTINCT FROM 'yes'
 THEN RAISE EXCEPTION 'QR_MODIFIER_ROLLBACK_REVIEW_REQUIRED'; END IF;
END $quiesce$;
LOCK TABLE public.branches IN SHARE MODE NOWAIT;
DO $fence$
DECLARE b record;
BEGIN
 IF (SELECT count(*) FROM public.branches WHERE is_active)>500 THEN RAISE EXCEPTION 'QR_MODIFIER_ROLLBACK_SCOPE_TOO_LARGE'; END IF;
 FOR b IN SELECT id FROM public.branches WHERE is_active ORDER BY id LOOP
  IF NOT pg_try_advisory_xact_lock(hashtextextended('premier_qr_modifiers_v1:'||b.id::text,0))
  THEN RAISE EXCEPTION 'QR_MODIFIER_ROLLBACK_ACTIVE_WRITER'; END IF;
 END LOOP;
END $fence$;
LOCK TABLE qr_private.requests IN SHARE ROW EXCLUSIVE MODE NOWAIT;
DO $pending$
BEGIN
 IF EXISTS (
  SELECT 1 FROM qr_private.requests r WHERE r.status='pending' AND (
   jsonb_typeof(r.items) IS DISTINCT FROM 'array' OR jsonb_typeof(r.payload) IS DISTINCT FROM 'array'
   OR EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.items)='array' THEN r.items ELSE '[]'::jsonb END) i
      WHERE jsonb_typeof(i.value) IS DISTINCT FROM 'object' OR i.value ? 'modifier_option_ids' OR i.value ? 'modifiers_snapshot')
   OR EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.payload)='array' THEN r.payload ELSE '[]'::jsonb END) i
      WHERE jsonb_typeof(i.value) IS DISTINCT FROM 'object' OR i.value ? 'modifier_option_ids' OR i.value ? 'modifiers_snapshot')
  )
 ) THEN RAISE EXCEPTION 'QR_MODIFIER_ROLLBACK_PENDING_SELECTION'; END IF;
END $pending$;
CREATE TEMP TABLE qr_modifier_rollback_preflight ON COMMIT DROP AS
SELECT p.oid,p.oid::regprocedure::text signature,p.proowner,p.proacl::text acl,p.prosecdef,p.proconfig,p.provolatile,p.prorettype,p.proargtypes::text args,p.proargnames FROM pg_proc p WHERE p.oid=ANY(ARRAY['public.archive_modifier_group(uuid)','qr_private.branch_customer_history(uuid)','qr_private.configure(uuid,uuid[])','qr_private.decide_delivery(uuid,boolean)','qr_private.decide(uuid,boolean)','qr_private.guest_place(text,text,uuid,jsonb,uuid)','qr_private.menu_core_scoped(text,boolean)','qr_private.save_settings(uuid,boolean,jsonb,text[])','qr_private.submit_selected_core(text,uuid,jsonb,uuid)','qr_private.track_core(text,text)','public.save_modifier_group(uuid,uuid,jsonb,jsonb)','public.save_product_modifiers(uuid,jsonb)','public.set_modifier_group_product_link(uuid,uuid,uuid,boolean)']::regprocedure[]);
CREATE TEMP TABLE qr_modifier_rollback_exact_sources ON COMMIT DROP AS
SELECT * FROM (VALUES
('public.archive_modifier_group(uuid)'::regprocedure,$preimage_0$
DECLARE
  v_branch_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.is_active = true) THEN
    RETURN jsonb_build_object('success', false, 'error', 'USER_NOT_FOUND');
  END IF;
  IF NOT public.can_permission('products.modifiers.manage') THEN
    RETURN jsonb_build_object('success', false, 'error', 'PERMISSION_DENIED', 'permission', 'products.modifiers.manage');
  END IF;

  SELECT branch_id INTO v_branch_id FROM public.product_modifier_groups WHERE id = p_group_id AND is_active = true;
  IF v_branch_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'MODIFIER_GROUP_NOT_FOUND'); END IF;
  IF NOT public.user_may_access_branch(v_branch_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.product_modifier_group_products gp
    JOIN public.order_items oi ON oi.product_id = gp.product_id
    JOIN public.orders ord ON ord.id = oi.order_id
    WHERE gp.group_id = p_group_id AND ord.status IN ('open', 'held')
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'MODIFIER_GROUP_HAS_OPEN_ORDERS');
  END IF;

  UPDATE public.product_modifier_groups SET is_active = false, updated_at = now() WHERE id = p_group_id;
  INSERT INTO public.audit_log(user_id, action, entity, entity_id, details, branch_id)
  VALUES (auth.uid(), 'MODIFIER_GROUP_ARCHIVED', 'product_modifier_group', p_group_id, '{}'::jsonb, v_branch_id);
  RETURN jsonb_build_object('success', true, 'group_id', p_group_id);
END;
$preimage_0$,'fc128272fb20ea84ff3cb7b9881351d2','fc128272fb20ea84ff3cb7b9881351d2','aa8f5842ddc522e8493fc7dd3d24a649','aa8f5842ddc522e8493fc7dd3d24a649'),
('qr_private.branch_customer_history(uuid)'::regprocedure,$preimage_1$
DECLARE result jsonb;
BEGIN
  PERFORM qr_private.require_staff(p_branch, 'customers.view');
  WITH profiles AS (
    SELECT p.id, p.name, p.phone, p.branch_id, p.created_at
    FROM qr_private.customer_profiles p WHERE p.branch_id = p_branch
  ),
  linked_orders AS (
    SELECT DISTINCT v.profile_id, o.id AS order_id
    FROM qr_private.visits v
    JOIN public.orders o ON o.id = v.order_id AND o.branch_id = p_branch
    WHERE v.branch_id = p_branch AND v.profile_id IS NOT NULL
    UNION
    SELECT DISTINCT v.profile_id, o.id
    FROM qr_private.visits v
    JOIN qr_private.requests r ON r.visit_id = v.id AND r.branch_id = p_branch AND r.status = 'accepted'
    JOIN public.orders o ON o.id = COALESCE(r.order_id, r.target_order_id) AND o.branch_id = p_branch
    WHERE v.branch_id = p_branch AND v.profile_id IS NOT NULL
  ),
  unambiguous_orders AS (
    SELECT l.profile_id, l.order_id
    FROM linked_orders l
    WHERE NOT EXISTS (
      SELECT 1 FROM linked_orders other
      WHERE other.order_id = l.order_id AND other.profile_id <> l.profile_id
    )
  ),
  completed_sales AS (
    SELECT DISTINCT l.profile_id, s.id, s.invoice_number, s.source_order_id, s.created_at, s.total, s.refunded_amount
    FROM unambiguous_orders l
    JOIN public.sales s ON s.source_order_id = l.order_id AND s.branch_id = p_branch
    WHERE s.status = 'completed' AND s.customer_id IS NULL
  ),
  purchase_totals AS (
    SELECT profile_id,
      count(*)::integer AS purchase_count,
      coalesce(sum(greatest(0, total - coalesce(refunded_amount, 0))), 0) AS total_spent
    FROM completed_sales GROUP BY profile_id
  ),
  rating_totals AS (
    SELECT v.profile_id, count(*)::integer AS rating_count, round(avg(g.overall)::numeric, 2) AS average_rating
    FROM qr_private.guest_ratings g
    JOIN qr_private.visits v ON v.id = g.visit_id AND v.branch_id = p_branch
    WHERE g.branch_id = p_branch AND v.profile_id IS NOT NULL
    GROUP BY v.profile_id
  )
  SELECT coalesce(jsonb_agg(to_jsonb(final_row) ORDER BY final_row.total_spent DESC, final_row.name, final_row.id),'[]'::jsonb)
  INTO result FROM (
    SELECT p.id, p.branch_id, p.name, p.phone,
      coalesce(t.purchase_count,0) AS purchase_count,
      coalesce(t.total_spent,0) AS total_spent,
      coalesce(rt.rating_count,0) AS rating_count,
      rt.average_rating,
      (
        SELECT coalesce(jsonb_agg(to_jsonb(h) ORDER BY h.created_at DESC),'[]'::jsonb)
        FROM (
          SELECT r.id, r.created_at, r.status, r.order_type,
            CASE WHEN jsonb_typeof(r.items) = 'array' THEN
              (SELECT coalesce(jsonb_agg(jsonb_build_object(
                'name', left(coalesce(item.value->>'name',''), 120),
                'quantity', coalesce(item.value->>'quantity', '0'),
                'price', coalesce(item.value->>'price', '0'),
                'notes', left(coalesce(item.value->>'notes',''), 300)
              ) ORDER BY item.ordinality), '[]'::jsonb)
              FROM jsonb_array_elements(r.items) WITH ORDINALITY item(value, ordinality)
              WHERE item.ordinality <= 30)
            ELSE '[]'::jsonb END AS items,
            CASE WHEN jsonb_typeof(r.items) = 'array' THEN jsonb_array_length(r.items) > 30 ELSE false END AS items_truncated,
            coalesce(dt.name,'—') AS table_name,
            o.order_number, o.status AS order_status,
            o.id AS linked_order_id,
            o.status AS linked_order_status,
            NULL::numeric AS paid_value
          FROM qr_private.visits v
          JOIN qr_private.requests r ON r.visit_id = v.id AND r.branch_id = p_branch
          LEFT JOIN public.orders o ON o.id = coalesce(r.order_id,r.target_order_id)
            AND o.branch_id = p_branch
          LEFT JOIN public.dining_tables dt ON dt.id = coalesce(r.assigned_table_id,r.requested_table_id)
            AND dt.branch_id = p_branch
          WHERE v.profile_id = p.id AND v.branch_id = p_branch
          ORDER BY r.created_at DESC LIMIT 50
        ) h
      ) AS orders,
      (
        -- One row per completed invoice, never once per QR request.
        SELECT coalesce(jsonb_agg(to_jsonb(sale) ORDER BY sale.created_at DESC),'[]'::jsonb)
        FROM (
          SELECT cs.id, cs.invoice_number, cs.source_order_id, cs.created_at,
            greatest(0, cs.total - coalesce(cs.refunded_amount,0)) AS net_paid
          FROM completed_sales cs
          WHERE cs.profile_id = p.id
          ORDER BY cs.created_at DESC, cs.id LIMIT 50
        ) sale
      ) AS purchases,
      (
        SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.created_at DESC),'[]'::jsonb)
        FROM (
          SELECT g.overall, g.food, g.service, g.note, g.created_at
          FROM qr_private.visits v
          JOIN qr_private.guest_ratings g ON g.visit_id = v.id AND g.branch_id = p_branch
          WHERE v.branch_id = p_branch AND v.profile_id = p.id
          ORDER BY g.created_at DESC LIMIT 20
        ) a
      ) AS ratings,
      (
        SELECT coalesce(jsonb_agg(to_jsonb(h) ORDER BY h.created_at DESC),'[]'::jsonb)
        FROM (
          SELECT c.id, c.kind, c.status, c.note, c.created_at,
            coalesce(dt.name, '—') AS table_name
          FROM qr_private.visits v
          JOIN qr_private.service_calls c ON c.visit_id = v.id AND c.branch_id = p_branch
          LEFT JOIN public.dining_tables dt ON dt.id = c.table_id AND dt.branch_id = p_branch
          WHERE v.profile_id = p.id AND v.branch_id = p_branch
          ORDER BY c.created_at DESC LIMIT 30
        ) h
      ) AS service_history
    FROM profiles p
    LEFT JOIN purchase_totals t ON t.profile_id = p.id
    LEFT JOIN rating_totals rt ON rt.profile_id = p.id
    ORDER BY coalesce(t.total_spent,0) DESC, p.name, p.id LIMIT 250
  ) final_row;
  RETURN coalesce(result,'[]'::jsonb);
END $preimage_1$,'f3dde827feb3952255d3e707311577f8','ef07131d2f98de75dbf927784e0e0c94','3e77405e835c892c8eb646c17613963d','334de4462951de4a04b1daa2c9471e5a'),
('qr_private.configure(uuid,uuid[])'::regprocedure,$preimage_2$
BEGIN
  PERFORM qr_private.require_settings(p_branch);
  PERFORM 1 FROM public.branches WHERE id=p_branch FOR UPDATE;
  IF p_products IS NULL OR cardinality(p_products)>1000 OR EXISTS(
    SELECT 1 FROM unnest(p_products) id WHERE NOT EXISTS(SELECT 1 FROM public.products p WHERE p.id=id AND p.branch_id=p_branch AND p.is_active)
  ) THEN RAISE EXCEPTION 'QR_PRODUCT_UNAVAILABLE'; END IF;
  DELETE FROM qr_private.menu_products WHERE branch_id=p_branch;
  INSERT INTO qr_private.menu_products SELECT DISTINCT id,p_branch FROM unnest(p_products) id;
END $preimage_2$,'68901df2ae0f5ce100978ebb4caf8a1a','1ec4564204f559aa78fc2811a1312c3c','d517124fb2e55d3a3abd8fd2eeb14d12','5c53655b7ac14ba3a0854582a1895e04'),
('qr_private.decide_delivery(uuid,boolean)'::regprocedure,$preimage_3$
DECLARE r qr_private.requests; t public.dining_tables; o public.orders;
  i jsonb; p public.products; result jsonb; new_items jsonb; n integer; actual_price numeric;
  matched_item uuid; item_note text; v qr_private.visits; profile qr_private.customer_profiles;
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
      IF p.id IS NULL OR NOT COALESCE((public.resolve_product_modifiers(p.id,r.branch_id,'[]')->>'success')::boolean,false) THEN RAISE EXCEPTION 'QR_PRODUCT_UNAVAILABLE'; END IF;
      IF round(p.sale_price,2)<>(i->>'price')::numeric THEN RAISE EXCEPTION 'QR_PRICE_CHANGED'; END IF;
    END LOOP;
    SELECT * INTO o FROM public.orders WHERE id=v.order_id AND branch_id=r.branch_id AND status IN('open','held') FOR UPDATE;
    IF o.id IS NOT NULL THEN
      IF o.branch_id<>r.branch_id OR o.order_type IS DISTINCT FROM (CASE WHEN v.order_type='pickup' THEN 'takeaway' ELSE 'delivery' END) OR (o.cashier_id IS DISTINCT FROM auth.uid() AND NOT public.can_manage_other_pos_orders()) THEN RAISE EXCEPTION 'QR_ORDER_OPERATOR_REQUIRED'; END IF;
      FOR i IN SELECT value FROM jsonb_array_elements(r.items) LOOP
        -- Match the POS cart configuration without changing sent quantities or prior discounts.
        SELECT oi.id INTO matched_item FROM public.order_items oi
          WHERE oi.order_id=o.id AND oi.product_id=(i->>'product_id')::uuid AND oi.unit_name='piece'
            AND oi.modifier_option_ids='{}'::uuid[] AND COALESCE(oi.notes,'')=COALESCE(i->>'notes','')
            AND oi.discount_amount=0 AND oi.bonus_quantity=0 AND oi.unit_price=(i->>'price')::numeric
          ORDER BY oi.created_at,oi.id LIMIT 1 FOR UPDATE;
        IF matched_item IS NOT NULL THEN
          UPDATE public.order_items SET quantity=quantity+(i->>'quantity')::numeric WHERE id=matched_item RETURNING unit_price INTO actual_price;
        ELSE
          item_note:=NULLIF(i->>'notes','');
          IF EXISTS(SELECT 1 FROM public.order_items oi WHERE oi.order_id=o.id AND oi.product_id=(i->>'product_id')::uuid
            AND oi.modifier_option_ids='{}'::uuid[] AND COALESCE(oi.notes,'')=COALESCE(item_note,'')) THEN
            item_note:=concat_ws(E'\n',item_note,'[QR '||r.id::text||']');
          END IF;
          INSERT INTO public.order_items(order_id,product_id,unit_name,quantity,unit_price,notes)
            VALUES(o.id,(i->>'product_id')::uuid,'piece',(i->>'quantity')::numeric,(i->>'price')::numeric,item_note) RETURNING unit_price INTO actual_price;
        END IF;
        IF actual_price<>(i->>'price')::numeric THEN RAISE EXCEPTION 'QR_PRICE_CHANGED'; END IF;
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
    IF EXISTS(SELECT 1 FROM public.order_items oi JOIN jsonb_array_elements(r.items) line ON oi.product_id=(line.value->>'product_id')::uuid
      WHERE oi.order_id=o.id AND result IS NOT NULL AND oi.unit_price<>(line.value->>'price')::numeric) THEN RAISE EXCEPTION 'QR_PRICE_CHANGED'; END IF;
    -- Item triggers already recalculate totals including existing line discounts and branch tax.
    UPDATE public.orders SET qr_revision=qr_revision+1 WHERE id=o.id;
  END IF;
  UPDATE qr_private.requests SET status=CASE WHEN p_accept THEN 'accepted' ELSE 'rejected' END,
    order_id=o.id,decided_by=auth.uid(),decided_at=now() WHERE id=p_id RETURNING * INTO r;
  RETURN jsonb_build_object('status',r.status,'order_id',r.order_id);
END $preimage_3$,'2d4b1b2dbeb09da32c5b6f0e293b729b','bcdc4e318c13bde60d3ea97152c57d71','5b9e5b1dba623bf73515101a34dbddb9','5b9e5b1dba623bf73515101a34dbddb9'),
('qr_private.decide(uuid,boolean)'::regprocedure,$preimage_4$
DECLARE r qr_private.requests; t public.dining_tables; o public.orders;
  i jsonb; p public.products; result jsonb; new_items jsonb; n integer; actual_price numeric;
  matched_item uuid; item_note text;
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
      IF p.id IS NULL OR NOT COALESCE((public.resolve_product_modifiers(p.id,r.branch_id,'[]')->>'success')::boolean,false) THEN RAISE EXCEPTION 'QR_PRODUCT_UNAVAILABLE'; END IF;
      IF round(p.sale_price,2)<>(i->>'price')::numeric THEN RAISE EXCEPTION 'QR_PRICE_CHANGED'; END IF;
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
        -- Match the POS cart configuration without changing sent quantities or prior discounts.
        SELECT oi.id INTO matched_item FROM public.order_items oi
          WHERE oi.order_id=o.id AND oi.product_id=(i->>'product_id')::uuid AND oi.unit_name='piece'
            AND oi.modifier_option_ids='{}'::uuid[] AND COALESCE(oi.notes,'')=COALESCE(i->>'notes','')
            AND oi.discount_amount=0 AND oi.bonus_quantity=0 AND oi.unit_price=(i->>'price')::numeric
          ORDER BY oi.created_at,oi.id LIMIT 1 FOR UPDATE;
        IF matched_item IS NOT NULL THEN
          UPDATE public.order_items SET quantity=quantity+(i->>'quantity')::numeric WHERE id=matched_item RETURNING unit_price INTO actual_price;
        ELSE
          item_note:=NULLIF(i->>'notes','');
          IF EXISTS(SELECT 1 FROM public.order_items oi WHERE oi.order_id=o.id AND oi.product_id=(i->>'product_id')::uuid
            AND oi.modifier_option_ids='{}'::uuid[] AND COALESCE(oi.notes,'')=COALESCE(item_note,'')) THEN
            item_note:=concat_ws(E'\n',item_note,'[QR '||r.id::text||']');
          END IF;
          INSERT INTO public.order_items(order_id,product_id,unit_name,quantity,unit_price,notes)
            VALUES(o.id,(i->>'product_id')::uuid,'piece',(i->>'quantity')::numeric,(i->>'price')::numeric,item_note) RETURNING unit_price INTO actual_price;
        END IF;
        IF actual_price<>(i->>'price')::numeric THEN RAISE EXCEPTION 'QR_PRICE_CHANGED'; END IF;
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
    IF EXISTS(SELECT 1 FROM public.order_items oi JOIN jsonb_array_elements(r.items) line ON oi.product_id=(line.value->>'product_id')::uuid
      WHERE oi.order_id=o.id AND result IS NOT NULL AND oi.unit_price<>(line.value->>'price')::numeric) THEN RAISE EXCEPTION 'QR_PRICE_CHANGED'; END IF;
    -- Item triggers already recalculate totals including existing line discounts and branch tax.
    UPDATE public.orders SET qr_revision=qr_revision+1 WHERE id=o.id;
  END IF;
  UPDATE qr_private.requests SET status=CASE WHEN p_accept THEN 'accepted' ELSE 'rejected' END,
    order_id=o.id,decided_by=auth.uid(),decided_at=now() WHERE id=p_id RETURNING * INTO r;
  RETURN jsonb_build_object('status',r.status,'order_id',r.order_id);
END $preimage_4$,'797fa770c5ba50f3d973b2f2b6d85868','031fad23f45ad7a595af7a3fa9d463da','b0ebe2cfa8caea2363f905cc1b6483d0','b0ebe2cfa8caea2363f905cc1b6483d0'),
('qr_private.guest_place(text,text,uuid,jsonb,uuid)'::regprocedure,$preimage_5$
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
  -- The only client fields used: product, whole quantity, quoted price, plain text note.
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
  IF (SELECT count(DISTINCT value->>'product_id') FROM jsonb_array_elements(p_items)) <> jsonb_array_length(p_items) THEN RAISE EXCEPTION 'QR_DUPLICATE_PRODUCT'; END IF;
  SELECT jsonb_agg(jsonb_build_object('product_id',(value->>'product_id')::uuid,
    'quantity',(value->>'quantity')::integer,'price',(value->>'price')::numeric,
    'notes',COALESCE(value->>'notes','')) ORDER BY value->>'product_id') INTO canonical FROM jsonb_array_elements(p_items);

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
    IF p.id IS NULL OR EXISTS(SELECT 1 FROM public.product_modifier_group_products gp JOIN public.product_modifier_groups g ON g.id=gp.group_id
      WHERE gp.product_id=p.id AND gp.branch_id=v.branch_id AND g.branch_id=v.branch_id AND g.is_active AND g.min_selections>0) THEN RAISE EXCEPTION 'QR_PRODUCT_UNAVAILABLE'; END IF;
    IF round(p.sale_price,2)<>(i->>'price')::numeric THEN RAISE EXCEPTION 'QR_PRICE_CHANGED'; END IF;
    snapshot:=snapshot||jsonb_build_array(i||jsonb_build_object('name',p.name));
  END LOOP;

  INSERT INTO qr_private.requests(table_id,requested_table_id,branch_id,generation,request_key,payload,items,guest_hash,visit_id,order_type,target_order_id)
  VALUES(NULL,NULL,v.branch_id,l.generation,p_key,canonical,snapshot,v.guest_hash,v.id,v.order_type,v.order_id) RETURNING * INTO r;
  result:=jsonb_build_object('id',r.id,'status',r.status);
 END IF;
 IF v.pin_hash IS NULL THEN code:=qr_private.new_pin(v.id);END IF;
 RETURN result||jsonb_build_object('recovery_code',code);
END $preimage_5$,'b0a95ce17c06b89296bbb99ee216b32d','8f2f7c509c39e45827e3a4506ad7c84b','c8d455c31c0baad495d43b15801164e3','c8d455c31c0baad495d43b15801164e3'),
('qr_private.menu_core_scoped(text,boolean)'::regprocedure,$preimage_6$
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
    'price',round(p.sale_price,2),'image_url',p.image_url,'category_id',p.category_id,'category_name',c.name) ORDER BY p.name),'[]') INTO result
    FROM public.products p JOIN qr_private.menu_products m ON m.product_id=p.id AND m.branch_id=p.branch_id
    LEFT JOIN public.categories c ON c.id=p.category_id AND c.branch_id=p.branch_id
    WHERE p.branch_id=t.branch_id AND p.is_active AND p.sale_price>=0
      AND NOT EXISTS(SELECT 1 FROM public.product_modifier_group_products gp JOIN public.product_modifier_groups g ON g.id=gp.group_id
        WHERE gp.product_id=p.id AND gp.branch_id=t.branch_id AND g.branch_id=t.branch_id AND g.is_active AND g.min_selections>0);
  RETURN jsonb_build_object('table_name',CASE WHEN v_branch_link THEN 'اختر طاولتك' ELSE t.name END,'table_id',CASE WHEN v_branch_link THEN NULL ELSE t.id END,'products',result,
    'branch_name',(SELECT name FROM public.branches WHERE id=t.branch_id),
    'appearance',COALESCE((SELECT appearance FROM qr_private.branch_settings WHERE branch_id=t.branch_id),'{}'::jsonb),
    'currency',COALESCE(NULLIF((SELECT currency FROM public.branch_settings WHERE branch_id=t.branch_id),''),'ج.م'),
    'tables',CASE WHEN p_include_tables THEN qr_private.tables(t.branch_id) ELSE NULL END);
END $preimage_6$,'03471ac5f9b732631e818bd6bb3c0fab','03471ac5f9b732631e818bd6bb3c0fab','527a1ac020d7d467b5ef23107e9771ef','527a1ac020d7d467b5ef23107e9771ef'),
('qr_private.save_settings(uuid,boolean,jsonb,text[])'::regprocedure,$preimage_7$
DECLARE clean jsonb;
BEGIN
  PERFORM qr_private.require_settings(p_branch);
  PERFORM 1 FROM public.branches WHERE id=p_branch FOR UPDATE;
  IF p_enabled IS NULL OR jsonb_typeof(p_appearance) IS DISTINCT FROM 'object' OR octet_length(p_appearance::text)>8000
    OR p_roles IS NULL OR cardinality(p_roles)>40 OR EXISTS(SELECT 1 FROM unnest(p_roles) x WHERE x IS NULL OR length(x)>100)
  THEN RAISE EXCEPTION 'QR_SETTINGS_INVALID'; END IF;
  -- Only presentational fields are public; no arbitrary configuration can leak.
  SELECT COALESCE(jsonb_object_agg(key,value),'{}') INTO clean FROM jsonb_each(p_appearance)
    WHERE key IN ('brand_name','subtitle','logo_url','banner_image_url','banner_text') AND jsonb_typeof(value)='string';
  IF EXISTS(SELECT 1 FROM jsonb_each_text(clean) WHERE (key LIKE '%url' AND value<>'' AND value !~ '^https://') OR length(value)>1500)
    THEN RAISE EXCEPTION 'QR_SETTINGS_INVALID'; END IF;
  INSERT INTO qr_private.branch_settings(branch_id,enabled,appearance,reviewer_roles,updated_by)
    VALUES(p_branch,p_enabled,clean,p_roles,auth.uid())
    ON CONFLICT(branch_id) DO UPDATE SET enabled=excluded.enabled,appearance=excluded.appearance,
      reviewer_roles=excluded.reviewer_roles,updated_by=excluded.updated_by,updated_at=now();
END $preimage_7$,'c5b23b595a65892abcf0deaa846c4da3','ea19c25a8ff9804c19d979f58faab6da','07009b3ecd67da8bb2c4ad6c8abd9ce1','1637304ec294f689c415e367df41d015'),
('qr_private.submit_selected_core(text,uuid,jsonb,uuid)'::regprocedure,$preimage_8$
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
  -- The only client fields used: product, whole quantity, quoted price, plain text note.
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
  IF (SELECT count(DISTINCT value->>'product_id') FROM jsonb_array_elements(p_items)) <> jsonb_array_length(p_items) THEN RAISE EXCEPTION 'QR_DUPLICATE_PRODUCT'; END IF;
  SELECT jsonb_agg(jsonb_build_object('product_id',(value->>'product_id')::uuid,
    'quantity',(value->>'quantity')::integer,'price',(value->>'price')::numeric,
    'notes',COALESCE(value->>'notes','')) ORDER BY value->>'product_id') INTO canonical FROM jsonb_array_elements(p_items);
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
    IF p.id IS NULL OR EXISTS(SELECT 1 FROM public.product_modifier_group_products gp JOIN public.product_modifier_groups g ON g.id=gp.group_id
      WHERE gp.product_id=p.id AND gp.branch_id=t.branch_id AND g.branch_id=t.branch_id AND g.is_active AND g.min_selections>0) THEN RAISE EXCEPTION 'QR_PRODUCT_UNAVAILABLE'; END IF;
    IF round(p.sale_price,2)<>(i->>'price')::numeric THEN RAISE EXCEPTION 'QR_PRICE_CHANGED'; END IF;
    snapshot:=snapshot||jsonb_build_array(i||jsonb_build_object('name',p.name));
  END LOOP;
  IF (SELECT count(*) FROM public.orders o WHERE o.table_id=t.id AND o.status IN ('open','held')
    AND EXISTS(SELECT 1 FROM public.order_items oi WHERE oi.order_id=o.id AND oi.quantity>0))>1 THEN RAISE EXCEPTION 'QR_AMBIGUOUS_TABLE'; END IF;
  INSERT INTO qr_private.requests(table_id,requested_table_id,branch_id,generation,request_key,payload,items,target_order_id)
    VALUES(t.id,t.id,t.branch_id,l.generation,p_key,canonical,snapshot,
      (SELECT o.id FROM public.orders o WHERE o.table_id=t.id AND o.status IN ('open','held')
        AND EXISTS(SELECT 1 FROM public.order_items oi WHERE oi.order_id=o.id AND oi.quantity>0))) RETURNING * INTO r;
  RETURN jsonb_build_object('id',r.id,'status',r.status);
END $preimage_8$,'390350b9c41f5410b4b14f39c0d5e065','e82eb6f379641b8975b7cb785dc3b4c2','ab6fdac5b3f7a26415fa769ae3ecff29','ab6fdac5b3f7a26415fa769ae3ecff29'),
('qr_private.track_core(text,text)'::regprocedure,$preimage_9$
DECLARE l qr_private.table_links; h text; requests jsonb; bills jsonb; calls jsonb;
BEGIN
 l:=qr_private.guest_scope(p_token,p_session); h:=encode(sha256(convert_to(p_session,'UTF8')),'hex');
 SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.created_at DESC),'[]') INTO requests FROM (
  SELECT r.id,r.status,r.items,r.created_at,d.name requested_table,a.name assigned_table
  FROM qr_private.requests r LEFT JOIN public.dining_tables d ON d.id=r.requested_table_id LEFT JOIN public.dining_tables a ON a.id=r.assigned_table_id
  WHERE r.branch_id=l.branch_id AND r.generation=l.generation AND r.guest_hash=h AND r.created_at>now()-interval '24 hours'
  ORDER BY r.created_at DESC LIMIT 50
 ) x;
 -- Follow immutable accepted order IDs, never whichever bill occupies a table next.
 SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.created_at),'[]') INTO bills FROM (
  SELECT o.id,o.order_number,o.status,o.kitchen_status,o.payment_status,o.created_at,d.id table_id,d.name table_name,
   EXISTS(SELECT 1 FROM public.order_items oi WHERE oi.order_id=o.id AND oi.quantity>COALESCE((SELECT sum(s.sent_quantity) FROM public.order_kitchen_sends s WHERE s.order_item_id=oi.id),0)) has_unsent,
   o.subtotal,o.discount_amount,o.discount_type,o.tax_amount,o.total,
   LEAST(GREATEST(COALESCE(pay.paid,0),0),GREATEST(o.total,0)) paid_amount,
   COALESCE(pay.refunded,0) refunded_amount,
   CASE WHEN o.status='cancelled' THEN 0 ELSE GREATEST(o.total-COALESCE(pay.refunded,0)-GREATEST(COALESCE(pay.paid,0),0),0) END balance,
   COALESCE((SELECT jsonb_agg(jsonb_build_object('name',p.name,'quantity',oi.quantity,'unit_price',oi.unit_price,'total',oi.total) ORDER BY oi.created_at)
     FROM public.order_items oi JOIN public.products p ON p.id=oi.product_id WHERE oi.order_id=o.id AND oi.quantity>0),'[]') items
  FROM public.orders o LEFT JOIN public.dining_tables d ON d.id=o.table_id AND d.branch_id=o.branch_id
  LEFT JOIN LATERAL(SELECT sum(s.paid_amount-COALESCE(s.refunded_amount,0)) paid,sum(COALESCE(s.refunded_amount,0)) refunded FROM public.sales s
   WHERE s.branch_id=o.branch_id AND (s.source_order_id=o.id OR s.id IN(SELECT e.settled_sale_id FROM public.order_kitchen_inventory_events e WHERE e.order_id=o.id AND e.settled_sale_id IS NOT NULL))) pay ON true
  WHERE o.branch_id=l.branch_id AND EXISTS(SELECT 1 FROM qr_private.requests r WHERE r.order_id=o.id AND r.status='accepted'
    AND r.generation=l.generation AND r.guest_hash=h AND r.branch_id=l.branch_id AND r.created_at>now()-interval '24 hours')
 ) x;
 SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.created_at DESC),'[]') INTO calls FROM (
  SELECT c.id,c.kind,c.note,c.status,c.created_at,d.name table_name FROM qr_private.service_calls c JOIN public.dining_tables d ON d.id=c.table_id
  WHERE c.branch_id=l.branch_id AND c.generation=l.generation AND c.guest_hash=h AND c.created_at>now()-interval '24 hours' ORDER BY c.created_at DESC LIMIT 30
 ) x;
 RETURN jsonb_build_object('requests',requests,'bills',bills,'calls',calls);
END $preimage_9$,'334891d46b989cba9c5966d93f2f2ec7','334891d46b989cba9c5966d93f2f2ec7','9524fc8824ca709d4fe12a7838ede7b2','9524fc8824ca709d4fe12a7838ede7b2'),
('public.save_modifier_group(uuid,uuid,jsonb,jsonb)'::regprocedure,$preimage_10$
DECLARE
  v_group_id uuid;
  v_group jsonb := COALESCE(p_group, '{}'::jsonb);
  v_option jsonb;
  v_effect jsonb;
  v_option_id uuid;
  v_target_id uuid;
  v_product_id uuid;
  v_origin_product_id uuid;
  v_min integer;
  v_max integer;
  v_option_count integer;
  v_default_count integer;
  v_delta numeric;
  v_seen_products uuid[] := '{}'::uuid[];
  v_seen_options uuid[] := '{}'::uuid[];
BEGIN
  IF auth.uid() IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.is_active = true) THEN
    RETURN jsonb_build_object('success', false, 'error', 'USER_NOT_FOUND');
  END IF;
  IF NOT public.can_permission('products.modifiers.manage') THEN
    RETURN jsonb_build_object('success', false, 'error', 'PERMISSION_DENIED', 'permission', 'products.modifiers.manage');
  END IF;
  IF p_branch_id IS NULL OR NOT public.user_may_access_branch(p_branch_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
  END IF;
  IF jsonb_typeof(v_group) <> 'object' OR NULLIF(btrim(v_group->>'name'), '') IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'MODIFIER_GROUP_NAME_REQUIRED');
  END IF;
  IF p_product_ids IS NULL OR jsonb_typeof(p_product_ids) <> 'array' THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_PRODUCT_ASSIGNMENTS');
  END IF;
  IF v_group ? 'options' AND jsonb_typeof(v_group->'options') <> 'array' THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_MODIFIER_OPTIONS');
  END IF;

  BEGIN
    v_min := COALESCE((v_group->>'min_selections')::integer, 0);
    v_max := COALESCE((v_group->>'max_selections')::integer, 1);
    PERFORM COALESCE((v_group->>'sort_order')::integer, 0);
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_MODIFIER_GROUP_BOUNDS');
  END;

  SELECT COUNT(*), COUNT(*) FILTER (WHERE COALESCE((opt->>'is_default')::boolean, false))
  INTO v_option_count, v_default_count
  FROM jsonb_array_elements(COALESCE(v_group->'options', '[]'::jsonb)) options(opt);

  IF v_min < 0 OR v_max < 1 OR v_max < v_min OR v_min > v_option_count OR v_max > GREATEST(v_option_count, 1) THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_MODIFIER_GROUP_BOUNDS');
  END IF;
  IF v_default_count > v_max THEN
    RETURN jsonb_build_object('success', false, 'error', 'TOO_MANY_DEFAULT_MODIFIER_OPTIONS');
  END IF;

  -- Validate assigned products and reject duplicates before mutation.
  FOR v_product_id IN
    SELECT NULLIF(value, '')::uuid FROM jsonb_array_elements_text(p_product_ids)
  LOOP
    IF v_product_id IS NULL OR v_product_id = ANY(v_seen_products) THEN
      RETURN jsonb_build_object('success', false, 'error', 'INVALID_PRODUCT_ASSIGNMENTS');
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.products p
      WHERE p.id = v_product_id AND p.branch_id = p_branch_id AND p.is_active = true
    ) THEN
      RETURN jsonb_build_object('success', false, 'error', 'PRODUCT_NOT_IN_BRANCH', 'product_id', v_product_id);
    END IF;
    v_seen_products := array_append(v_seen_products, v_product_id);
    IF v_origin_product_id IS NULL THEN v_origin_product_id := v_product_id; END IF;
  END LOOP;

  -- Validate options/effects before mutation.
  FOR v_option IN SELECT value FROM jsonb_array_elements(COALESCE(v_group->'options', '[]'::jsonb))
  LOOP
    IF jsonb_typeof(v_option) <> 'object' OR NULLIF(btrim(v_option->>'name'), '') IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'MODIFIER_OPTION_NAME_REQUIRED');
    END IF;
    IF NULLIF(v_option->>'id', '') IS NOT NULL THEN
      BEGIN v_option_id := (v_option->>'id')::uuid;
      EXCEPTION WHEN invalid_text_representation THEN
        RETURN jsonb_build_object('success', false, 'error', 'INVALID_MODIFIER_OPTION_ID');
      END;
      IF v_option_id = ANY(v_seen_options) THEN
        RETURN jsonb_build_object('success', false, 'error', 'DUPLICATE_MODIFIER_OPTION');
      END IF;
      IF p_group_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.product_modifier_options o
        WHERE o.id = v_option_id AND o.group_id = p_group_id AND o.branch_id = p_branch_id
      ) THEN
        RETURN jsonb_build_object('success', false, 'error', 'MODIFIER_OPTION_NOT_IN_GROUP');
      END IF;
      v_seen_options := array_append(v_seen_options, v_option_id);
    END IF;

    BEGIN
      PERFORM COALESCE((v_option->>'price_delta')::numeric, 0);
      PERFORM COALESCE((v_option->>'is_default')::boolean, false);
      PERFORM COALESCE((v_option->>'sort_order')::integer, 0);
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RETURN jsonb_build_object('success', false, 'error', 'INVALID_MODIFIER_CONFIG_VALUE');
    END;

    IF v_option ? 'inventory_effects' AND jsonb_typeof(v_option->'inventory_effects') <> 'array' THEN
      RETURN jsonb_build_object('success', false, 'error', 'INVALID_MODIFIER_INVENTORY_EFFECT');
    END IF;

    FOR v_effect IN SELECT value FROM jsonb_array_elements(COALESCE(v_option->'inventory_effects', '[]'::jsonb))
    LOOP
      BEGIN
        v_target_id := NULLIF(v_effect->>'target_id', '')::uuid;
        v_delta := COALESCE((v_effect->>'quantity_delta')::numeric, 0);
      EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
        RETURN jsonb_build_object('success', false, 'error', 'INVALID_MODIFIER_INVENTORY_EFFECT');
      END;
      IF v_target_id IS NULL OR v_delta = 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'INVALID_MODIFIER_INVENTORY_EFFECT');
      END IF;
      IF v_effect->>'target_type' = 'raw_material' THEN
        IF NOT EXISTS (SELECT 1 FROM public.raw_materials rm WHERE rm.id = v_target_id AND rm.branch_id = p_branch_id AND rm.is_active = true) THEN
          RETURN jsonb_build_object('success', false, 'error', 'RAW_MATERIAL_NOT_IN_BRANCH');
        END IF;
      ELSIF v_effect->>'target_type' = 'inventory_unit' THEN
        IF NOT EXISTS (SELECT 1 FROM public.inventory_units iu WHERE iu.id = v_target_id AND iu.branch_id = p_branch_id AND iu.is_active = true) THEN
          RETURN jsonb_build_object('success', false, 'error', 'INVENTORY_UNIT_NOT_IN_BRANCH');
        END IF;
      ELSE
        RETURN jsonb_build_object('success', false, 'error', 'INVALID_MODIFIER_TARGET_TYPE');
      END IF;
    END LOOP;
  END LOOP;

  IF p_group_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.product_modifier_groups g
      WHERE g.id = p_group_id AND g.branch_id = p_branch_id AND g.is_active = true
    ) THEN
      RETURN jsonb_build_object('success', false, 'error', 'MODIFIER_GROUP_NOT_FOUND');
    END IF;

    -- Any change to a group used by an open/held product could change the
    -- authoritative checkout result. Refuse the edit instead of mutating an
    -- in-flight order's meaning.
    IF EXISTS (
      SELECT 1
      FROM public.product_modifier_group_products gp
      JOIN public.order_items oi ON oi.product_id = gp.product_id
      JOIN public.orders ord ON ord.id = oi.order_id
      WHERE gp.group_id = p_group_id AND ord.status IN ('open', 'held')
    ) THEN
      RETURN jsonb_build_object('success', false, 'error', 'MODIFIER_GROUP_HAS_OPEN_ORDERS');
    END IF;

    v_group_id := p_group_id;
    UPDATE public.product_modifier_groups
    SET product_id = v_origin_product_id,
        name = btrim(v_group->>'name'),
        name_en = NULLIF(btrim(v_group->>'name_en'), ''),
        min_selections = v_min,
        max_selections = v_max,
        sort_order = COALESCE((v_group->>'sort_order')::integer, 0),
        is_active = true,
        updated_at = now()
    WHERE id = v_group_id;
  ELSE
    -- A new required group would make an already-open order incomplete.
    IF v_min > 0 AND EXISTS (
      SELECT 1
      FROM public.order_items oi
      JOIN public.orders ord ON ord.id = oi.order_id
      WHERE oi.product_id = ANY(v_seen_products)
        AND ord.status IN ('open', 'held')
    ) THEN
      RETURN jsonb_build_object('success', false, 'error', 'REQUIRED_MODIFIER_HAS_OPEN_ORDERS');
    END IF;

    INSERT INTO public.product_modifier_groups(
      branch_id, product_id, name, name_en,
      min_selections, max_selections, sort_order, is_active
    ) VALUES (
      p_branch_id, v_origin_product_id,
      btrim(v_group->>'name'), NULLIF(btrim(v_group->>'name_en'), ''),
      v_min, v_max, COALESCE((v_group->>'sort_order')::integer, 0), true
    ) RETURNING id INTO v_group_id;
  END IF;

  DELETE FROM public.product_modifier_group_products WHERE group_id = v_group_id;
  FOR v_product_id IN SELECT unnest(v_seen_products)
  LOOP
    INSERT INTO public.product_modifier_group_products(group_id, product_id, branch_id, sort_order)
    VALUES (v_group_id, v_product_id, p_branch_id, COALESCE((v_group->>'sort_order')::integer, 0));
  END LOOP;

  -- Preserve option ids. Options removed from the editor are deactivated rather
  -- than deleted, keeping historical references intact.
  UPDATE public.product_modifier_options
  SET is_active = false, updated_at = now()
  WHERE group_id = v_group_id;

  FOR v_option IN SELECT value FROM jsonb_array_elements(COALESCE(v_group->'options', '[]'::jsonb))
  LOOP
    IF NULLIF(v_option->>'id', '') IS NOT NULL THEN
      v_option_id := (v_option->>'id')::uuid;
      UPDATE public.product_modifier_options
      SET name = btrim(v_option->>'name'),
          name_en = NULLIF(btrim(v_option->>'name_en'), ''),
          price_delta = COALESCE((v_option->>'price_delta')::numeric, 0),
          is_default = COALESCE((v_option->>'is_default')::boolean, false),
          sort_order = COALESCE((v_option->>'sort_order')::integer, 0),
          is_active = true,
          updated_at = now()
      WHERE id = v_option_id AND group_id = v_group_id;
      DELETE FROM public.product_modifier_inventory_effects WHERE option_id = v_option_id;
    ELSE
      INSERT INTO public.product_modifier_options(
        branch_id, group_id, name, name_en, price_delta, is_default, sort_order, is_active
      ) VALUES (
        p_branch_id, v_group_id, btrim(v_option->>'name'), NULLIF(btrim(v_option->>'name_en'), ''),
        COALESCE((v_option->>'price_delta')::numeric, 0),
        COALESCE((v_option->>'is_default')::boolean, false),
        COALESCE((v_option->>'sort_order')::integer, 0), true
      ) RETURNING id INTO v_option_id;
    END IF;

    FOR v_effect IN SELECT value FROM jsonb_array_elements(COALESCE(v_option->'inventory_effects', '[]'::jsonb))
    LOOP
      v_target_id := (v_effect->>'target_id')::uuid;
      v_delta := (v_effect->>'quantity_delta')::numeric;
      IF v_effect->>'target_type' = 'raw_material' THEN
        INSERT INTO public.product_modifier_inventory_effects(
          branch_id, option_id, target_type, raw_material_id, quantity_delta
        ) VALUES (p_branch_id, v_option_id, 'raw_material', v_target_id, v_delta);
      ELSE
        INSERT INTO public.product_modifier_inventory_effects(
          branch_id, option_id, target_type, inventory_unit_id, quantity_delta
        ) VALUES (p_branch_id, v_option_id, 'inventory_unit', v_target_id, v_delta);
      END IF;
    END LOOP;
  END LOOP;

  INSERT INTO public.audit_log(user_id, action, entity, entity_id, details, branch_id)
  VALUES (
    auth.uid(), 'MODIFIER_GROUP_SAVED', 'product_modifier_group', v_group_id,
    jsonb_build_object('product_count', cardinality(v_seen_products), 'option_count', v_option_count),
    p_branch_id
  );

  RETURN jsonb_build_object('success', true, 'group_id', v_group_id);
EXCEPTION
  WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_MODIFIER_CONFIG_VALUE');
  WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', 'SAVE_MODIFIER_GROUP_FAILED', 'detail', SQLERRM);
END;
$preimage_10$,'1a62078168f6506954a798a8cafb6480','1a62078168f6506954a798a8cafb6480','fa8b4e333b8e6c51b3bca74786c961e7','fa8b4e333b8e6c51b3bca74786c961e7'),
('public.save_product_modifiers(uuid,jsonb)'::regprocedure,$preimage_11$
DECLARE
  v_branch_id uuid;
  v_group jsonb;
  v_candidate_group_id uuid;
  v_result jsonb;
  v_saved_group_id uuid;
  v_saved_group_ids uuid[] := '{}'::uuid[];
  v_previous_group_ids uuid[] := '{}'::uuid[];
BEGIN
  SELECT branch_id INTO v_branch_id
  FROM public.products
  WHERE id = p_product_id;

  IF v_branch_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'PRODUCT_NOT_FOUND');
  END IF;
  IF p_groups IS NULL OR jsonb_typeof(p_groups) <> 'array' THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_MODIFIER_CONFIG');
  END IF;
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.is_active = true
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
  END IF;
  IF NOT public.can_permission('products.modifiers.manage') THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'PERMISSION_DENIED',
      'permission', 'products.modifiers.manage'
    );
  END IF;
  IF NOT public.user_may_access_branch(v_branch_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.order_items oi
    JOIN public.orders ord ON ord.id = oi.order_id
    WHERE oi.product_id = p_product_id
      AND ord.status IN ('open', 'held')
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'MODIFIER_GROUP_HAS_OPEN_ORDERS');
  END IF;

  SELECT COALESCE(array_agg(gp.group_id), '{}'::uuid[])
  INTO v_previous_group_ids
  FROM public.product_modifier_group_products gp
  WHERE gp.product_id = p_product_id;

  FOR v_group IN
    SELECT value FROM jsonb_array_elements(p_groups)
  LOOP
    v_candidate_group_id := NULL;

    IF NULLIF(v_group->>'id', '') IS NOT NULL THEN
      BEGIN
        v_candidate_group_id := (v_group->>'id')::uuid;
      EXCEPTION WHEN invalid_text_representation THEN
        v_candidate_group_id := NULL;
      END;

      IF v_candidate_group_id IS NOT NULL AND NOT EXISTS (
        SELECT 1
        FROM public.product_modifier_groups g
        WHERE g.id = v_candidate_group_id
          AND g.branch_id = v_branch_id
          AND g.is_active = true
      ) THEN
        v_candidate_group_id := NULL;
      END IF;
    END IF;

    -- A product-first client has no concept of shared groups. If the submitted
    -- group is currently shared with another product, clone it for this product
    -- instead of mutating the shared definition or replacing its assignments.
    IF v_candidate_group_id IS NOT NULL AND EXISTS (
      SELECT 1
      FROM public.product_modifier_group_products gp
      WHERE gp.group_id = v_candidate_group_id
        AND gp.product_id <> p_product_id
    ) THEN
      v_candidate_group_id := NULL;

      v_group := jsonb_set(
        v_group - 'id',
        '{options}',
        COALESCE((
          SELECT jsonb_agg(opt - 'id' ORDER BY ordinality)
          FROM jsonb_array_elements(COALESCE(v_group->'options', '[]'::jsonb))
               WITH ORDINALITY AS x(opt, ordinality)
        ), '[]'::jsonb),
        true
      );
    END IF;

    v_result := public.save_modifier_group(
      v_candidate_group_id,
      v_branch_id,
      v_group,
      jsonb_build_array(p_product_id)
    );

    IF COALESCE((v_result->>'success')::boolean, false) IS NOT TRUE THEN
      -- Raise so PostgreSQL rolls back every group mutation made earlier in
      -- this function invocation instead of leaving a partially saved product.
      RAISE EXCEPTION 'LEGACY_MODIFIER_SAVE_FAILED:%', COALESCE(v_result->>'error', 'UNKNOWN');
    END IF;

    v_saved_group_id := (v_result->>'group_id')::uuid;
    v_saved_group_ids := array_append(v_saved_group_ids, v_saved_group_id);
  END LOOP;

  -- Detach definitions the stale client removed, but never delete history.
  DELETE FROM public.product_modifier_group_products gp
  WHERE gp.product_id = p_product_id
    AND NOT (gp.group_id = ANY(v_saved_group_ids));

  -- Dedicated legacy groups that are no longer linked anywhere are archived.
  UPDATE public.product_modifier_groups g
  SET is_active = false,
      updated_at = now()
  WHERE g.id = ANY(v_previous_group_ids)
    AND NOT (g.id = ANY(v_saved_group_ids))
    AND NOT EXISTS (
      SELECT 1
      FROM public.product_modifier_group_products gp
      WHERE gp.group_id = g.id
    );

  RETURN jsonb_build_object(
    'success', true,
    'group_ids', to_jsonb(v_saved_group_ids)
  );
EXCEPTION
  WHEN raise_exception THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', split_part(SQLERRM, ':', 2),
      'detail', SQLERRM
    );
  WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_MODIFIER_CONFIG_VALUE');
END;
$preimage_11$,'b219826d7b12963e59a8a23f8774b3df','b219826d7b12963e59a8a23f8774b3df','24571869812d8aa99f5c16b6c5ce260f','24571869812d8aa99f5c16b6c5ce260f'),
('public.set_modifier_group_product_link(uuid,uuid,uuid,boolean)'::regprocedure,$preimage_12$
declare
  v_uid uuid := auth.uid();
  v_sort integer;
  v_was_linked boolean;
begin
  if v_uid is null then
    return jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
  end if;
  if not exists (select 1 from public.users u where u.id = v_uid and u.is_active)
     or not coalesce(public.can_permission('products.modifiers.manage'), false) then
    return jsonb_build_object('success', false, 'error', 'PERMISSION_DENIED');
  end if;
  if p_branch_id is null
     or not coalesce(public.user_may_access_branch(p_branch_id), false)
     or not exists (select 1 from public.branches b where b.id = p_branch_id and b.is_active) then
    return jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
  end if;
  if p_product_id is null or p_group_id is null or p_linked is null then
    return jsonb_build_object('success', false, 'error', 'INVALID_MODIFIER_LINK');
  end if;

  -- Share the existing group row lock used by the central group editor.
  select g.sort_order into v_sort
  from public.product_modifier_groups g
  where g.id = p_group_id and g.branch_id = p_branch_id and g.is_active
  for no key update;
  if not found then
    return jsonb_build_object('success', false, 'error', 'MODIFIER_GROUP_NOT_FOUND');
  end if;

  perform 1 from public.products p
  where p.id = p_product_id and p.branch_id = p_branch_id and p.is_active
  for no key update;
  if not found then
    return jsonb_build_object('success', false, 'error', 'PRODUCT_NOT_IN_BRANCH');
  end if;

  select exists (
    select 1 from public.product_modifier_group_products gp
     where gp.group_id = p_group_id and gp.product_id = p_product_id and gp.branch_id = p_branch_id
  ) into v_was_linked;
  if v_was_linked = p_linked then
    return jsonb_build_object('success', true, 'linked', p_linked);
  end if;

  -- Match the existing in-flight-order protection: do not change the
  -- required selections or the interpretation of already selected options.
  if exists (
    select 1 from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where oi.product_id = p_product_id and o.branch_id = p_branch_id
      and o.status in ('open', 'held')
  ) then
    return jsonb_build_object('success', false, 'error', 'MODIFIER_GROUP_HAS_OPEN_ORDERS');
  end if;

  if p_linked then
    insert into public.product_modifier_group_products(group_id, product_id, branch_id, sort_order)
    values (p_group_id, p_product_id, p_branch_id, v_sort)
    on conflict (group_id, product_id) do nothing;
  else
    delete from public.product_modifier_group_products gp
    where gp.group_id = p_group_id and gp.product_id = p_product_id and gp.branch_id = p_branch_id;
  end if;
  return jsonb_build_object('success', true, 'linked', p_linked);
end
$preimage_12$,'fc4750dc649dca4b6a10952dd2982a9e','fc4750dc649dca4b6a10952dd2982a9e','328bf3cec571c460f6515f24b1ff80ec','328bf3cec571c460f6515f24b1ff80ec')
) AS expected(fn,lf_source,lf_preimage,production_preimage,lf_postimage,production_postimage);
DO $restore$
DECLARE production boolean; lf boolean; e record; p record; d text; target text; expected_digest text;
BEGIN
 IF (SELECT count(*) FROM pg_temp.qr_modifier_rollback_preflight)<>13 THEN RAISE EXCEPTION 'QR_MODIFIER_ROLLBACK_METADATA_DRIFT'; END IF;
 SELECT bool_and(md5(f.prosrc)=src.lf_postimage),bool_and(md5(f.prosrc)=src.production_postimage)
 INTO lf,production FROM pg_temp.qr_modifier_rollback_exact_sources src JOIN pg_proc f ON f.oid=src.fn;
 IF NOT COALESCE(lf,false) AND NOT COALESCE(production,false) THEN RAISE EXCEPTION 'QR_MODIFIER_ROLLBACK_POSTIMAGE_DRIFT'; END IF;
 IF EXISTS (
 SELECT 1 FROM (VALUES
('qr_private.customer_modifier_catalog_v1(uuid,uuid)'::regprocedure,'767c19537601ec6783b37d1f6c380cfa'),
('qr_private.customer_modifier_quote_v1(uuid,uuid,jsonb)'::regprocedure,'73f78099410eefc85e9e9260bd3c42d3'),
('qr_private.customer_items_canonical_v1(jsonb)'::regprocedure,'934b84e090d7a80a8b912dcdadf37979'),
('qr_private.customer_line_snapshot_v1(uuid,jsonb,text)'::regprocedure,'b387b3e8c6525d1cb35cd03991f63980'),
('qr_private.customer_assert_snapshot_v1(uuid,jsonb,text)'::regprocedure,'958437c03545d8f3322927bc05c8cd46'),
('qr_private.customer_modifier_fence_v1(uuid,boolean)'::regprocedure,'b1037501e872b97a1455836c62ac9c83')
 ) AS h(fn,digest) JOIN pg_proc f ON f.oid=h.fn
 WHERE md5(f.prosrc) IS DISTINCT FROM h.digest OR f.prosecdef OR f.proconfig IS DISTINCT FROM ARRAY['search_path=""']::text[]
  OR has_function_privilege('anon',h.fn,'EXECUTE') OR has_function_privilege('authenticated',h.fn,'EXECUTE')
  OR has_function_privilege('service_role',h.fn,'EXECUTE')
  OR EXISTS(SELECT 1 FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.grantee<>f.proowner)
 ) THEN RAISE EXCEPTION 'QR_MODIFIER_ROLLBACK_HELPER_DRIFT'; END IF;
 FOR e IN SELECT * FROM pg_temp.qr_modifier_rollback_exact_sources ORDER BY fn LOOP
  SELECT prosrc INTO STRICT p FROM pg_proc WHERE oid=e.fn;
  d:=pg_get_functiondef(e.fn);
  target:=CASE WHEN production AND e.production_preimage<>e.lf_preimage THEN replace(e.lf_source,E'\n',E'\r\n') ELSE e.lf_source END;
  expected_digest:=CASE WHEN production THEN e.production_preimage ELSE e.lf_preimage END;
  IF md5(target) IS DISTINCT FROM expected_digest
    OR length(d)-length(replace(d,p.prosrc,''))<>length(p.prosrc)
  THEN RAISE EXCEPTION 'QR_MODIFIER_ROLLBACK_PREIMAGE_DRIFT'; END IF;
  EXECUTE replace(d,p.prosrc,target);
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=e.fn) IS DISTINCT FROM expected_digest THEN RAISE EXCEPTION 'QR_MODIFIER_ROLLBACK_RESTORE_FAILED'; END IF;
 END LOOP;
END $restore$;
DROP FUNCTION qr_private.customer_assert_snapshot_v1(uuid,jsonb,text);
DROP FUNCTION qr_private.customer_line_snapshot_v1(uuid,jsonb,text);
DROP FUNCTION qr_private.customer_items_canonical_v1(jsonb);
DROP FUNCTION qr_private.customer_modifier_quote_v1(uuid,uuid,jsonb);
DROP FUNCTION qr_private.customer_modifier_catalog_v1(uuid,uuid);
DROP FUNCTION qr_private.customer_modifier_fence_v1(uuid,boolean);
DO $verify$
BEGIN
 IF EXISTS ((SELECT * FROM pg_temp.qr_modifier_rollback_preflight EXCEPT SELECT p.oid,p.oid::regprocedure::text signature,p.proowner,p.proacl::text acl,p.prosecdef,p.proconfig,p.provolatile,p.prorettype,p.proargtypes::text args,p.proargnames FROM pg_proc p WHERE p.oid=ANY(ARRAY['public.archive_modifier_group(uuid)','qr_private.branch_customer_history(uuid)','qr_private.configure(uuid,uuid[])','qr_private.decide_delivery(uuid,boolean)','qr_private.decide(uuid,boolean)','qr_private.guest_place(text,text,uuid,jsonb,uuid)','qr_private.menu_core_scoped(text,boolean)','qr_private.save_settings(uuid,boolean,jsonb,text[])','qr_private.submit_selected_core(text,uuid,jsonb,uuid)','qr_private.track_core(text,text)','public.save_modifier_group(uuid,uuid,jsonb,jsonb)','public.save_product_modifiers(uuid,jsonb)','public.set_modifier_group_product_link(uuid,uuid,uuid,boolean)']::regprocedure[]))
 UNION ALL (SELECT p.oid,p.oid::regprocedure::text signature,p.proowner,p.proacl::text acl,p.prosecdef,p.proconfig,p.provolatile,p.prorettype,p.proargtypes::text args,p.proargnames FROM pg_proc p WHERE p.oid=ANY(ARRAY['public.archive_modifier_group(uuid)','qr_private.branch_customer_history(uuid)','qr_private.configure(uuid,uuid[])','qr_private.decide_delivery(uuid,boolean)','qr_private.decide(uuid,boolean)','qr_private.guest_place(text,text,uuid,jsonb,uuid)','qr_private.menu_core_scoped(text,boolean)','qr_private.save_settings(uuid,boolean,jsonb,text[])','qr_private.submit_selected_core(text,uuid,jsonb,uuid)','qr_private.track_core(text,text)','public.save_modifier_group(uuid,uuid,jsonb,jsonb)','public.save_product_modifiers(uuid,jsonb)','public.set_modifier_group_product_link(uuid,uuid,uuid,boolean)']::regprocedure[]) EXCEPT SELECT * FROM pg_temp.qr_modifier_rollback_preflight))
 THEN RAISE EXCEPTION 'QR_MODIFIER_ROLLBACK_AUTHORIZATION_DRIFT'; END IF;
END $verify$;
DROP TABLE pg_temp.qr_modifier_rollback_exact_sources;
DROP TABLE pg_temp.qr_modifier_rollback_preflight;
