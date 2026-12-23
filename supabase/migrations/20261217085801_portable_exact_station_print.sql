-- Additive, opt-in namespace. Legacy agents cannot see exact queue rows.
CREATE TABLE premier_native_print.exact_station_branches (
  branch_id uuid PRIMARY KEY REFERENCES public.branches(id),
  enabled_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE premier_native_print.exact_station_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES public.branches(id),
  station_id uuid NOT NULL REFERENCES public.kitchen_stations(id),
  event_key text NOT NULL CHECK (length(event_key) BETWEEN 1 AND 256),
  template jsonb NOT NULL CHECK (jsonb_typeof(template) = 'object' AND template->>'kind' IS NOT DISTINCT FROM 'kitchen'),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','claimed','accepted','failed','unknown')),
  claim_id uuid UNIQUE,
  claimed_by uuid REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(branch_id,station_id,event_key)
);
CREATE INDEX exact_station_jobs_pending ON premier_native_print.exact_station_jobs(branch_id,station_id,created_at,id) WHERE state='pending';
ALTER TABLE premier_native_print.exact_station_branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE premier_native_print.exact_station_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON premier_native_print.exact_station_branches,premier_native_print.exact_station_jobs FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.desktop_portable_exact_station_context(p_branch_id uuid,p_station_id uuid,p_manage boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $f$
DECLARE bucket text;
BEGIN
  IF NOT coalesce(premier_native_print.may_use_branch(p_branch_id),false)
    THEN RAISE EXCEPTION 'PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  SELECT coalesce(premier_native_print.portable_station(s.code),'kitchen') INTO bucket
    FROM public.kitchen_stations s WHERE s.id=p_station_id AND s.branch_id=p_branch_id
      AND s.is_active AND lower(btrim(s.code))<>'cashier';
  IF NOT FOUND THEN RAISE EXCEPTION 'PRINT_STATION_NOT_AVAILABLE' USING ERRCODE='42501'; END IF;
  PERFORM public.desktop_portable_print_context(p_branch_id,bucket,p_manage);
  RETURN jsonb_build_object('authorized',true,'branchId',p_branch_id,'stationId',p_station_id,'station',bucket);
END $f$;

CREATE FUNCTION public.desktop_portable_exact_station_list(p_branch_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $f$
DECLARE result jsonb;
BEGIN
  IF NOT coalesce(premier_native_print.may_use_branch(p_branch_id),false) OR NOT (
      coalesce(public.can_permission('settings.manage'),false) OR
      coalesce(premier_native_print.station_permission('kitchen'),false))
    THEN RAISE EXCEPTION 'PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'code',s.code,'nameAr',s.name_ar,'nameEn',s.name_en,
    'station',coalesce(premier_native_print.portable_station(s.code),'kitchen'),
    'pending', (SELECT count(*) FROM premier_native_print.exact_station_jobs j
      WHERE j.branch_id=p_branch_id AND j.station_id=s.id AND j.state='pending'))
    ORDER BY s.sort_order,s.id),'[]'::jsonb) INTO result
    FROM public.kitchen_stations s WHERE s.branch_id=p_branch_id AND s.is_active AND lower(btrim(s.code))<>'cashier';
  RETURN jsonb_build_object('version',1,'enabled',EXISTS(
    SELECT FROM premier_native_print.exact_station_branches b WHERE b.branch_id=p_branch_id),'stations',result);
END $f$;

-- The renderer calls this only after Windows has saved a verified exact route.
-- Printer queue names never leave that computer.
CREATE FUNCTION public.desktop_portable_enable_exact_station(p_branch_id uuid,p_station_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
BEGIN
  PERFORM public.desktop_portable_exact_station_context(p_branch_id,p_station_id,true);
  PERFORM 1 FROM public.branches WHERE id=p_branch_id FOR UPDATE;
  INSERT INTO premier_native_print.exact_station_branches(branch_id) VALUES(p_branch_id) ON CONFLICT DO NOTHING;
  INSERT INTO public.branch_settings(branch_id,remote_kitchen_print_enabled) VALUES(p_branch_id,true)
    ON CONFLICT (branch_id) DO UPDATE SET remote_kitchen_print_enabled=true;
  RETURN jsonb_build_object('success',true);
END $f$;

CREATE FUNCTION public.desktop_portable_exact_station_claim(p_branch_id uuid,p_station_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE entry premier_native_print.exact_station_jobs%ROWTYPE; token uuid:=gen_random_uuid();
BEGIN
  PERFORM public.desktop_portable_print_context(p_branch_id,'kitchen',false);
  IF coalesce(cardinality(p_station_ids),0) NOT BETWEEN 1 AND 64
    THEN RAISE EXCEPTION 'INVALID_STATIONS' USING ERRCODE='22023'; END IF;
  SELECT j.* INTO entry FROM premier_native_print.exact_station_jobs j
    JOIN public.kitchen_stations s ON s.id=j.station_id AND s.branch_id=j.branch_id AND s.is_active
    WHERE j.branch_id=p_branch_id AND j.station_id=ANY(p_station_ids) AND j.state='pending'
      AND EXISTS (SELECT FROM premier_native_print.exact_station_branches b WHERE b.branch_id=p_branch_id)
    ORDER BY j.created_at,j.id LIMIT 1 FOR UPDATE OF j SKIP LOCKED;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',true,'job',null); END IF;
  PERFORM public.desktop_portable_exact_station_context(p_branch_id,entry.station_id,false);
  UPDATE premier_native_print.exact_station_jobs j SET state='claimed',claim_id=token,claimed_by=auth.uid() WHERE j.id=entry.id;
  RETURN jsonb_build_object('success',true,'job',jsonb_build_object('id',entry.id,'branchId',entry.branch_id,
    'stationId',entry.station_id,'claimId',token,'template',entry.template));
END $f$;

CREATE FUNCTION public.desktop_portable_exact_station_ack(p_branch_id uuid,p_job_id uuid,p_claim_id uuid,p_outcome text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE entry premier_native_print.exact_station_jobs%ROWTYPE;
BEGIN
  PERFORM public.desktop_portable_print_context(p_branch_id,'kitchen',false);
  IF p_outcome IS NULL OR p_outcome NOT IN ('accepted','failed','unknown')
    THEN RAISE EXCEPTION 'INVALID_OUTCOME' USING ERRCODE='22023'; END IF;
  SELECT * INTO entry FROM premier_native_print.exact_station_jobs WHERE id=p_job_id AND branch_id=p_branch_id
    AND claim_id=p_claim_id AND claimed_by=auth.uid() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  IF entry.state=p_outcome THEN RETURN jsonb_build_object('success',true); END IF;
  IF entry.state<>'claimed' THEN RAISE EXCEPTION 'PRINT_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;
  UPDATE premier_native_print.exact_station_jobs SET state=p_outcome WHERE id=p_job_id;
  RETURN jsonb_build_object('success',true);
END $f$;

REVOKE ALL ON FUNCTION public.desktop_portable_exact_station_context(uuid,uuid,boolean),
  public.desktop_portable_exact_station_list(uuid), public.desktop_portable_enable_exact_station(uuid,uuid),
  public.desktop_portable_exact_station_claim(uuid,uuid[]),public.desktop_portable_exact_station_ack(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.desktop_portable_exact_station_context(uuid,uuid,boolean),
  public.desktop_portable_exact_station_list(uuid), public.desktop_portable_enable_exact_station(uuid,uuid),
  public.desktop_portable_exact_station_claim(uuid,uuid[]),public.desktop_portable_exact_station_ack(uuid,uuid,uuid,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.send_to_kitchen_with_branch_print(p_order_id uuid, p_sent_by uuid DEFAULT NULL::uuid, p_is_ar boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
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
  v_exact boolean;
  v_template jsonb;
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

  -- Serialize the opt-in boundary with sends; canonical send already locks this order.
  PERFORM 1 FROM public.branches b WHERE b.id=v_branch FOR UPDATE;
  SELECT EXISTS(SELECT FROM premier_native_print.exact_station_branches b WHERE b.branch_id=v_branch),
    coalesce((SELECT bs.remote_kitchen_print_enabled FROM public.branch_settings bs WHERE bs.branch_id=v_branch),false)
    INTO v_exact, v_queue;
  IF NOT v_queue THEN
    IF v_exact THEN RETURN v_result || jsonb_build_object('branch_print_handled',true,'branch_print_stations','[]'::jsonb); END IF;
    RETURN v_result;
  END IF;
  IF NOT public.user_may_access_branch(v_branch) OR NOT public.can_permission('pos.send_kitchen') THEN
    -- Fail atomically rather than leave a sent delta without its ticket.
    RAISE EXCEPTION 'KITCHEN_PRINT_SCOPE_DENIED';
  END IF;

  v_title := CASE WHEN v_ar THEN 'تذكرة المطبخ' ELSE 'KITCHEN TICKET' END;
  v_order := coalesce(nullif(v_result->>'order_number',''),p_order_id::text);

  FOR v_entry IN
    SELECT k.station,k.station_id,
      string_agg(k.send_id || ':' || trim_scale(k.current_qty)::text || ':' || k.event_identity, ',' ORDER BY k.send_id) AS key_seed,
      count(*) FILTER (WHERE k.send_id IS NULL OR k.event_identity IS NULL OR k.current_qty IS NULL) AS missing_identities,
      jsonb_agg(jsonb_strip_nulls(jsonb_build_object('qty',trim_scale(k.qty)::text,'name',k.name,
        'notes',nullif(k.notes,''),'modifiers',k.modifiers)) ORDER BY k.ordinality) AS rows,
      string_agg(trim_scale(k.qty)::text || ' × ' || k.name ||
        coalesce(CASE WHEN jsonb_array_length(k.modifiers) > 0 THEN
          E'\n' || (SELECT string_agg(x.value, ', ') FROM jsonb_array_elements_text(k.modifiers) x)
        END,'') || coalesce(E'\n' || nullif(k.notes,''),''), E'\n' ORDER BY k.ordinality) AS text_rows
    FROM (
      SELECT lower(btrim(x.item->>'station_code')) AS station,s.id AS station_id,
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
    GROUP BY k.station,k.station_id ORDER BY k.station,k.station_id
  LOOP
    IF v_entry.key_seed IS NULL OR v_entry.missing_identities > 0 THEN RAISE EXCEPTION 'KITCHEN_PRINT_DELTA_IDENTITY_MISSING'; END IF;
    v_template := jsonb_build_object(
          'version',1,'kind','kitchen','isAr',v_ar,'paperWidthMm',80,'storeName','','storeSubtitle','',
          'title',v_title,'station',v_entry.station,'itemsHeading',CASE WHEN v_ar THEN 'الأصناف' ELSE 'ITEMS' END,
          'meta',jsonb_build_array(
            jsonb_build_object('label',CASE WHEN v_ar THEN 'رقم الطلب' ELSE 'Order' END,'value',v_order,'emphasis',true)
          ) || CASE WHEN nullif(v_result->>'table_name','') IS NULL THEN '[]'::jsonb ELSE 
            jsonb_build_array(jsonb_build_object('label',CASE WHEN v_ar THEN 'الطاولة' ELSE 'Table' END,'value',v_result->>'table_name')) END,
          'items',v_entry.rows,
          'footerLines',jsonb_build_array(CASE WHEN v_ar THEN 'نهاية الطلب' ELSE 'END OF ORDER' END)
        );
    IF v_exact THEN
      INSERT INTO premier_native_print.exact_station_jobs(branch_id,station_id,event_key,template)
      VALUES(v_branch,v_entry.station_id,'kitchen:'||encode(sha256(convert_to(v_entry.key_seed,'UTF8')),'hex'),v_template)
      ON CONFLICT (branch_id,station_id,event_key) DO NOTHING;
    ELSE
      v_reply := public.enqueue_cloud_kitchen_print(
        v_branch, v_entry.station,
        jsonb_build_object(
          'paperWidthMm',80,'copies',1,
          'text',concat_ws(E'\n',v_title,v_entry.station,v_order,nullif(v_result->>'table_name',''),v_entry.text_rows),
          'template',v_template
        ),
        -- Include persisted event identities: after a void and new send the
        -- same cumulative quantity must still get a fresh ticket. Bound the
        -- unique-index key even when a single send has many lines.
        'kitchen:' || encode(sha256(convert_to(v_entry.station || ':' || v_entry.key_seed,'UTF8')),'hex')
      );
      IF NOT coalesce((v_reply->>'success')::boolean,false) THEN
        RAISE EXCEPTION 'KITCHEN_PRINT_ENQUEUE_FAILED: %', coalesce(v_reply->>'error','UNKNOWN');
      END IF;
      PERFORM premier_native_print.bind_committed_ticket((v_reply->>'job_id')::uuid);
    END IF;
    v_stations := v_stations || jsonb_build_array(jsonb_build_object(
      'station_code',v_entry.station,'item_count',jsonb_array_length(v_entry.rows),'state','queued'
    ));
  END LOOP;

  -- An opted-in order must never also print on the phone or after timeout.
  RETURN v_result || jsonb_build_object('branch_print_handled',true,'branch_print_stations',v_stations);
END
$function$;

CREATE OR REPLACE FUNCTION public.send_to_kitchen_portable(p_order_id uuid,p_branch_id uuid,p_sent_by uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.can_permission('pos.send_kitchen'),false)
    THEN RAISE EXCEPTION 'PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  IF NOT coalesce(premier_native_print.may_use_branch(p_branch_id),false)
     OR NOT EXISTS (SELECT FROM public.orders o WHERE o.id=p_order_id AND o.branch_id=p_branch_id)
    THEN RAISE EXCEPTION 'PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM public.orders WHERE id=p_order_id AND branch_id=p_branch_id FOR UPDATE;
  PERFORM 1 FROM public.branches WHERE id=p_branch_id FOR UPDATE;
  IF EXISTS(SELECT FROM premier_native_print.exact_station_branches WHERE branch_id=p_branch_id) THEN
    RETURN public.send_to_kitchen_with_branch_print(p_order_id,p_sent_by,true);
  END IF;
  RETURN public.send_to_kitchen(p_order_id,p_sent_by);
END $f$;

NOTIFY pgrst, 'reload schema';
