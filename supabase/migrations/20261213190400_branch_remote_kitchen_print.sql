-- Opt-in at the branch; delivery continues through the existing authenticated
-- print queue, not the sending phone. There is no anonymous print endpoint.
ALTER TABLE public.branch_settings
  ADD COLUMN IF NOT EXISTS remote_kitchen_print_enabled boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.send_to_kitchen_with_branch_print(
  p_order_id uuid, p_sent_by uuid DEFAULT NULL, p_is_ar boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_result jsonb;
  v_branch uuid;
  v_queue boolean;
  v_entry record;
  v_reply jsonb;
  v_stations jsonb := '[]'::jsonb;
  v_ar boolean := coalesce(p_is_ar, true);
  v_title text;
  v_order text;
BEGIN
  -- Canonical function performs membership/ownership/permission, order locking
  -- and stock deductions. Do not queue if it refused, or for a replay/no delta.
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
  END IF;

  v_result := public.send_to_kitchen(p_order_id, p_sent_by);
  IF NOT coalesce((v_result->>'success')::boolean, false) THEN
    RETURN v_result;
  END IF;

  SELECT o.branch_id, coalesce(bs.remote_kitchen_print_enabled,false)
    INTO v_branch, v_queue
  FROM public.orders o LEFT JOIN public.branch_settings bs ON bs.branch_id=o.branch_id
  WHERE o.id=p_order_id;

  IF NOT coalesce(v_queue,false) THEN RETURN v_result; END IF;
  IF NOT public.user_may_access_branch(v_branch) OR NOT public.can_permission('pos.send_kitchen') THEN
    -- Fail atomically rather than leave a sent delta without its ticket.
    RAISE EXCEPTION 'KITCHEN_PRINT_SCOPE_DENIED';
  END IF;

  v_title := CASE WHEN v_ar THEN 'تذكرة المطبخ' ELSE 'KITCHEN TICKET' END;
  v_order := coalesce(nullif(v_result->>'order_number',''),p_order_id::text);

  FOR v_entry IN
    SELECT k.station,
      string_agg(k.send_id || ':' || trim_scale(k.current_qty)::text || ':' || k.event_identity, ',' ORDER BY k.send_id) AS key_seed,
      count(*) FILTER (WHERE k.send_id IS NULL OR k.event_identity IS NULL OR k.current_qty IS NULL) AS missing_identities,
      jsonb_agg(jsonb_strip_nulls(jsonb_build_object('qty',trim_scale(k.qty)::text,'name',k.name,
        'notes',nullif(k.notes,''),'modifiers',k.modifiers)) ORDER BY k.ordinality) AS rows,
      string_agg(trim_scale(k.qty)::text || ' × ' || k.name ||
        coalesce(CASE WHEN jsonb_array_length(k.modifiers) > 0 THEN
          E'\n' || (SELECT string_agg(x.value, ', ') FROM jsonb_array_elements_text(k.modifiers) x)
        END,'') || coalesce(E'\n' || nullif(k.notes,''),''), E'\n' ORDER BY k.ordinality) AS text_rows
    FROM (
      SELECT lower(btrim(x.item->>'station_code')) AS station,
        coalesce(nullif(x.item->>'send_id',''),x.item->>'order_item_id') AS send_id,
        coalesce(x.item->>'product_name','—') AS name,
        x.item->>'notes' AS notes, x.ordinality, events.identity AS event_identity,
        (x.item->>'quantity')::numeric AS qty,
        (x.item->>'current_quantity')::numeric AS current_qty,
        (SELECT coalesce(jsonb_agg(m.label ORDER BY m.seq),'[]'::jsonb)
         FROM (SELECT coalesce(nullif(y.value->>(CASE WHEN v_ar THEN 'option_name' ELSE 'option_name_en' END),''),
             nullif(y.value->>'option_name',''),nullif(y.value->>'option_name_en','')) AS label, y.ordinality AS seq
           FROM jsonb_array_elements(coalesce(x.item->'modifiers','[]'::jsonb)) WITH ORDINALITY y) m
         WHERE m.label IS NOT NULL) AS modifiers
      FROM jsonb_array_elements(coalesce(v_result->'sent','[]'::jsonb)) WITH ORDINALITY x(item,ordinality)
      -- Only prep products with an explicit active branch station are printable.
      -- No inferred main/cashier route for items with no prep assignment.
      JOIN public.order_items oi ON oi.id=(x.item->>'order_item_id')::uuid AND oi.order_id=p_order_id
      JOIN public.products p ON p.id=oi.product_id AND p.branch_id=v_branch
      JOIN public.categories c ON c.id=p.category_id AND c.branch_id=v_branch
      JOIN public.kitchen_stations s ON s.id=c.kitchen_station_id AND s.branch_id=v_branch
        AND s.is_active AND lower(btrim(s.code))=lower(btrim(x.item->>'station_code'))
      LEFT JOIN LATERAL (
        SELECT string_agg(e.id::text, ',' ORDER BY e.id) AS identity
        FROM public.order_kitchen_inventory_events e
        WHERE e.branch_id=v_branch AND e.order_id=p_order_id AND e.order_item_id=oi.id
      ) events ON true
      WHERE lower(btrim(s.code))<>'cashier' AND (x.item->>'quantity')::numeric > 0
    ) k
    GROUP BY k.station ORDER BY k.station
  LOOP
    IF v_entry.key_seed IS NULL OR v_entry.missing_identities > 0 THEN RAISE EXCEPTION 'KITCHEN_PRINT_DELTA_IDENTITY_MISSING'; END IF;
    v_reply := public.enqueue_cloud_kitchen_print(
      v_branch, v_entry.station,
      jsonb_build_object(
        'paperWidthMm',80,'copies',1,
        'text',concat_ws(E'\n',v_title,v_entry.station,v_order,nullif(v_result->>'table_name',''),v_entry.text_rows),
        'template',jsonb_build_object(
          'version',1,'kind','kitchen','isAr',v_ar,'paperWidthMm',80,'storeName','','storeSubtitle','',
          'title',v_title,'station',v_entry.station,'itemsHeading',CASE WHEN v_ar THEN 'الأصناف' ELSE 'ITEMS' END,
          'meta',jsonb_build_array(
            jsonb_build_object('label',CASE WHEN v_ar THEN 'رقم الطلب' ELSE 'Order' END,'value',v_order,'emphasis',true)
          ) || CASE WHEN nullif(v_result->>'table_name','') IS NULL THEN '[]'::jsonb ELSE 
            jsonb_build_array(jsonb_build_object('label',CASE WHEN v_ar THEN 'الطاولة' ELSE 'Table' END,'value',v_result->>'table_name')) END,
          'items',v_entry.rows,
          'footerLines',jsonb_build_array(CASE WHEN v_ar THEN 'نهاية الطلب' ELSE 'END OF ORDER' END)
        )
      ),
      -- Include persisted event identities: after a void and new send the
      -- same cumulative quantity must still get a fresh ticket. Bound the
      -- unique-index key even when a single send has many lines.
      'kitchen:' || encode(sha256(convert_to(v_entry.station || ':' || v_entry.key_seed,'UTF8')),'hex')
    );
    IF NOT coalesce((v_reply->>'success')::boolean,false) THEN
      RAISE EXCEPTION 'KITCHEN_PRINT_ENQUEUE_FAILED: %', coalesce(v_reply->>'error','UNKNOWN');
    END IF;
    v_stations := v_stations || jsonb_build_array(jsonb_build_object(
      'station_code',v_entry.station,'item_count',jsonb_array_length(v_entry.rows),'state','queued'
    ));
  END LOOP;

  -- An opted-in order must never also print on the phone or after timeout.
  RETURN v_result || jsonb_build_object('branch_print_handled',true,'branch_print_stations',v_stations);
END
$function$;

REVOKE ALL ON FUNCTION public.send_to_kitchen_with_branch_print(uuid,uuid,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_to_kitchen_with_branch_print(uuid,uuid,boolean) TO authenticated;

NOTIFY pgrst, 'reload schema';
