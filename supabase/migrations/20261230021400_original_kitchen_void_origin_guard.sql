-- Preserve newly created original kitchen tickets after confirmed full cancellation.
-- Never infer provenance for historical jobs; protect already reserved/printed work.
-- Exact baseline guard accepts only the reviewed definitions, authorization and catalog.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';
DO $fingerprint$ BEGIN
IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid='public.send_to_kitchen_with_branch_print(uuid,uuid,boolean)'::regprocedure AND md5(pg_get_functiondef(p.oid))='2525ae15740d377f76b995f0cbef6899' AND p.proacl::text IS NOT DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}' AND p.proowner::regrole::text='postgres') THEN RAISE EXCEPTION 'PRINT_BASELINE_FINGERPRINT_MISMATCH'; END IF;
IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid='public.cancel_sent_order_item_exact(uuid,uuid,numeric,text)'::regprocedure AND md5(pg_get_functiondef(p.oid))='74eaf131ae42efd4535e4adef7d8b3fe' AND array(select x::text from unnest(p.proacl) x order by x::text)=ARRAY['authenticated=X/postgres','postgres=X/postgres','service_role=X/postgres'] AND p.proowner::regrole::text='postgres') THEN RAISE EXCEPTION 'PRINT_BASELINE_FINGERPRINT_MISMATCH'; END IF;
IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid='public.desktop_portable_exact_station_claim(uuid,uuid[])'::regprocedure AND md5(pg_get_functiondef(p.oid))='70d2c739938592110a5d7748445bc481' AND p.proacl::text IS NOT DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}' AND p.proowner::regrole::text='postgres') THEN RAISE EXCEPTION 'PRINT_BASELINE_FINGERPRINT_MISMATCH'; END IF;
IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid='public.desktop_print_claim(uuid,uuid)'::regprocedure AND md5(replace(pg_get_functiondef(p.oid),chr(13)||chr(10),chr(10)))='63a4feb9eb721e3deb754d99030228a8' AND p.proacl::text IS NOT DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}' AND p.proowner::regrole::text='postgres') THEN RAISE EXCEPTION 'PRINT_BASELINE_FINGERPRINT_MISMATCH'; END IF;
IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid='public.desktop_portable_mobile_claim(uuid,text)'::regprocedure AND md5(pg_get_functiondef(p.oid))='8046075741048528358b876891f1180a' AND p.proacl::text IS NOT DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}' AND p.proowner::regrole::text='postgres') THEN RAISE EXCEPTION 'PRINT_BASELINE_FINGERPRINT_MISMATCH'; END IF;
IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid='public.claim_cloud_print_jobs(uuid,uuid,integer)'::regprocedure AND md5(pg_get_functiondef(p.oid))='a9bc236f310c9bcad17a360afdbb411d' AND p.proacl::text IS NOT DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}' AND p.proowner::regrole::text='postgres') THEN RAISE EXCEPTION 'PRINT_BASELINE_FINGERPRINT_MISMATCH'; END IF;
IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid='public.desktop_print_handoff_manual(uuid,uuid)'::regprocedure AND md5(pg_get_functiondef(p.oid))='f61d341d89d4e5efe751d8ca7dc3d7d3' AND p.proacl::text IS NOT DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}' AND p.proowner::regrole::text='postgres') THEN RAISE EXCEPTION 'PRINT_BASELINE_FINGERPRINT_MISMATCH'; END IF;
IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid='public.desktop_portable_exact_station_list(uuid)'::regprocedure AND md5(pg_get_functiondef(p.oid))='f2f828b63fc3fa743bf9aac3e072b472' AND p.proacl::text IS NOT DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}' AND p.proowner::regrole::text='postgres') THEN RAISE EXCEPTION 'PRINT_BASELINE_FINGERPRINT_MISMATCH'; END IF;
IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid='public.enqueue_kitchen_void_print()'::regprocedure AND md5(pg_get_functiondef(p.oid))='8c61bf82658d81f3159cc3049de03ab0' AND p.proacl::text IS NOT DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}' AND p.proowner::regrole::text='postgres') THEN RAISE EXCEPTION 'PRINT_BASELINE_FINGERPRINT_MISMATCH'; END IF;
IF NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid='premier_native_print.exact_station_jobs'::regclass AND c.conname='exact_station_jobs_state_check' AND c.convalidated AND md5(pg_get_constraintdef(c.oid))='980dc7e46f834a47f42754de50aa3185') THEN RAISE EXCEPTION 'PRINT_BASELINE_CONSTRAINT_MISMATCH'; END IF;
IF NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid='public.cloud_print_jobs'::regclass AND c.conname='cloud_print_jobs_status_check' AND c.convalidated AND md5(pg_get_constraintdef(c.oid))='9d6863e2264a2934b21b1652edf4e933') THEN RAISE EXCEPTION 'PRINT_BASELINE_CONSTRAINT_MISMATCH'; END IF;
IF NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid='premier_native_print.tickets'::regclass AND c.conname='tickets_outcome_check' AND c.convalidated AND md5(pg_get_constraintdef(c.oid))='323cee211620264269e3a2a09d9ddbc5') THEN RAISE EXCEPTION 'PRINT_BASELINE_CONSTRAINT_MISMATCH'; END IF;
IF to_regclass('premier_native_print.kitchen_job_origins') IS NOT NULL OR to_regprocedure('public.get_cloud_print_void_review(uuid,uuid[])') IS NOT NULL THEN RAISE EXCEPTION 'PRINT_BASELINE_OBJECT_EXISTS'; END IF;
IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgfoid='public.enqueue_kitchen_void_print()'::regprocedure AND tgname='trg_enqueue_kitchen_void_print' AND tgenabled='O' AND NOT tgisinternal) THEN RAISE EXCEPTION 'PRINT_VOID_TRIGGER_BASELINE_CHANGED'; END IF;
END $fingerprint$;
-- New private provenance and narrowly scoped full cancellation.
CREATE TABLE premier_native_print.kitchen_job_origins(queue_kind text NOT NULL CHECK(queue_kind IN ('exact','cloud')),job_id uuid NOT NULL,branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,order_id uuid NOT NULL,events jsonb NOT NULL CHECK(jsonb_typeof(events)='array'),disposition text NOT NULL DEFAULT 'unreviewed',PRIMARY KEY(queue_kind,job_id));
CREATE INDEX ON premier_native_print.kitchen_job_origins(branch_id,order_id);
ALTER TABLE premier_native_print.kitchen_job_origins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON premier_native_print.kitchen_job_origins FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE premier_native_print.exact_station_jobs DROP CONSTRAINT exact_station_jobs_state_check;
ALTER TABLE premier_native_print.exact_station_jobs ADD CONSTRAINT exact_station_jobs_state_check CHECK (state IN ('pending','claimed','accepted','failed','unknown','superseded'));
ALTER TABLE public.cloud_print_jobs DROP CONSTRAINT cloud_print_jobs_status_check;
ALTER TABLE public.cloud_print_jobs ADD CONSTRAINT cloud_print_jobs_status_check CHECK(status IN ('pending','claimed','printing','submitted','printed','failed','manual','superseded'));
ALTER TABLE premier_native_print.tickets DROP CONSTRAINT tickets_outcome_check;
ALTER TABLE premier_native_print.tickets ADD CONSTRAINT tickets_outcome_check CHECK(outcome IN ('accepted','failed','unknown','manual','portable','superseded'));
CREATE FUNCTION premier_native_print.review_jobs_after_full_void(p_order uuid,p_branch uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE j record; native_row premier_native_print.tickets%ROWTYPE; cloud_row public.cloud_print_jobs%ROWTYPE; exact_row premier_native_print.exact_station_jobs%ROWTYPE; native_exists boolean;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.orders o WHERE o.id=p_order AND o.branch_id=p_branch AND o.status='cancelled' AND coalesce(o.payment_status,'unpaid')='unpaid' AND o.payment_at IS NULL) OR
    EXISTS(SELECT 1 FROM public.order_items i WHERE i.order_id=p_order AND i.quantity>0) OR
    EXISTS(SELECT 1 FROM public.order_kitchen_sends s WHERE s.order_id=p_order AND s.sent_quantity>0) THEN RETURN; END IF;
  -- This private routine must only be called by the precise successful full-void transaction, under its order lock.
  PERFORM 1 FROM public.branches b WHERE b.id=p_branch FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
     UPDATE premier_native_print.kitchen_job_origins SET disposition='deferred_branch_busy' WHERE branch_id=p_branch AND order_id=p_order AND disposition='unreviewed'; RETURN;
  END IF;
  FOR j IN SELECT * FROM premier_native_print.kitchen_job_origins WHERE branch_id=p_branch AND order_id=p_order AND disposition='unreviewed' ORDER BY queue_kind,job_id LOOP
    IF jsonb_array_length(j.events)=0 OR EXISTS(SELECT 1 FROM jsonb_array_elements(j.events) a WHERE jsonb_typeof(a.value) IS DISTINCT FROM 'array' OR jsonb_array_length(a.value)=0) OR
      EXISTS(SELECT 1 FROM jsonb_array_elements(j.events) a CROSS JOIN LATERAL jsonb_array_elements(a.value) snapshot
        WHERE NOT EXISTS(SELECT 1 FROM public.order_kitchen_inventory_events e WHERE e.id=(snapshot.value->>'id')::uuid AND e.order_id=p_order AND e.branch_id=p_branch
        AND e.order_item_id=(snapshot.value->>'item_id')::uuid
        AND (e.kitchen_send_id IS NOT DISTINCT FROM (snapshot.value->>'send_id')::uuid OR
          (e.kitchen_send_id IS NULL AND snapshot.value->>'send_id' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.order_kitchen_sends s WHERE s.id=(snapshot.value->>'send_id')::uuid)))
        AND e.sent_quantity=(snapshot.value->>'quantity')::numeric AND e.voided_quantity=e.sent_quantity AND e.settled_sale_id IS NULL
        AND NOT EXISTS(SELECT 1 FROM public.order_kitchen_inventory_events d WHERE d.transfer_origin_event_id=e.id))) THEN
      UPDATE premier_native_print.kitchen_job_origins SET disposition='preserved_evidence_changed' WHERE queue_kind=j.queue_kind AND job_id=j.job_id; CONTINUE;
    END IF;
    IF j.queue_kind='exact' THEN
      SELECT * INTO exact_row FROM premier_native_print.exact_station_jobs q WHERE q.id=j.job_id AND q.branch_id=p_branch FOR UPDATE SKIP LOCKED;
      IF NOT FOUND THEN
        UPDATE premier_native_print.kitchen_job_origins SET disposition='deferred_missing_or_busy' WHERE queue_kind=j.queue_kind AND job_id=j.job_id; CONTINUE;
      END IF;
      IF exact_row.state<>'pending' OR exact_row.claim_id IS NOT NULL OR exact_row.claimed_by IS NOT NULL THEN
        UPDATE premier_native_print.kitchen_job_origins SET disposition='preserved_print_state' WHERE queue_kind=j.queue_kind AND job_id=j.job_id; CONTINUE;
      END IF;
      UPDATE premier_native_print.exact_station_jobs SET state='superseded' WHERE id=j.job_id;
    ELSE
      -- Branch serializes manual/portable. Native claim/ack takes ticket first; never acquire device locks here.
      SELECT EXISTS(SELECT 1 FROM premier_native_print.tickets t WHERE t.job_id=j.job_id) INTO native_exists;
      IF native_exists THEN
        SELECT * INTO native_row FROM premier_native_print.tickets t WHERE t.job_id=j.job_id AND t.branch_id=p_branch FOR UPDATE SKIP LOCKED;
        IF NOT FOUND THEN
          UPDATE premier_native_print.kitchen_job_origins SET disposition='deferred_native_busy' WHERE queue_kind=j.queue_kind AND job_id=j.job_id; CONTINUE;
        END IF;
        IF native_row.claim_id IS NOT NULL OR native_row.outcome IS NOT NULL OR native_row.ack_at IS NOT NULL THEN
          UPDATE premier_native_print.kitchen_job_origins SET disposition='preserved_print_state' WHERE queue_kind=j.queue_kind AND job_id=j.job_id; CONTINUE;
        END IF;
      END IF;
      SELECT * INTO cloud_row FROM public.cloud_print_jobs q WHERE q.id=j.job_id AND q.branch_id=p_branch AND q.kind='kitchen' FOR UPDATE SKIP LOCKED;
      IF NOT FOUND THEN
        UPDATE premier_native_print.kitchen_job_origins SET disposition='deferred_cloud_busy' WHERE queue_kind=j.queue_kind AND job_id=j.job_id; CONTINUE;
      END IF;
      IF cloud_row.status<>'pending' OR cloud_row.attempts<>0 OR cloud_row.claimed_agent_id IS NOT NULL OR cloud_row.claimed_by_user IS NOT NULL OR cloud_row.claimed_at IS NOT NULL OR cloud_row.lease_expires_at IS NOT NULL OR cloud_row.submitted_at IS NOT NULL OR cloud_row.printed_at IS NOT NULL OR cloud_row.last_error IS NOT NULL OR
        EXISTS(SELECT 1 FROM premier_native_print.portable_mobile_claims p WHERE p.job_id=j.job_id) OR EXISTS(SELECT 1 FROM premier_native_print.manual_handoffs m WHERE m.job_id=j.job_id) THEN
        UPDATE premier_native_print.kitchen_job_origins SET disposition='preserved_print_state' WHERE queue_kind=j.queue_kind AND job_id=j.job_id; CONTINUE;
      END IF;
      IF native_exists THEN UPDATE premier_native_print.tickets SET outcome='superseded' WHERE job_id=j.job_id; END IF;
      UPDATE public.cloud_print_jobs SET status='superseded',updated_at=now() WHERE id=j.job_id;
    END IF;
    UPDATE premier_native_print.kitchen_job_origins SET disposition='superseded' WHERE queue_kind=j.queue_kind AND job_id=j.job_id;
  END LOOP;
END $f$;
REVOKE ALL ON FUNCTION premier_native_print.review_jobs_after_full_void(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION premier_native_print.enqueue_cloud_kitchen_canonical_origin(p_branch_id uuid, p_station_code text, p_payload jsonb, p_idempotency_key text, p_order_id uuid, p_events jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_job public.cloud_print_jobs%ROWTYPE;
  v_station_code text;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
  END IF;
  IF p_branch_id IS NULL OR NOT public.user_may_access_branch(p_branch_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
  END IF;
  IF NOT public.can_permission('pos.send_kitchen') THEN
    RETURN jsonb_build_object('success', false, 'error', 'PERMISSION_DENIED', 'permission', 'pos.send_kitchen');
  END IF;

  v_station_code := lower(btrim(COALESCE(p_station_code, '')));
  IF v_station_code = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'STATION_REQUIRED');
  END IF;
  IF v_station_code = 'cashier' THEN
    RETURN jsonb_build_object('success', false, 'error', 'CASHIER_RESERVED_FOR_RECEIPTS');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.kitchen_stations s
    WHERE s.branch_id = p_branch_id
      AND lower(btrim(s.code)) = v_station_code
      AND s.is_active = true
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'STATION_BRANCH_MISMATCH');
  END IF;
  IF COALESCE(btrim(p_idempotency_key), '') = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'IDEMPOTENCY_KEY_REQUIRED');
  END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_PAYLOAD');
  END IF;

  INSERT INTO public.cloud_print_jobs(
    branch_id, requested_by, kind, station_code, payload, idempotency_key
  ) VALUES (
    p_branch_id, auth.uid(), 'kitchen', v_station_code, p_payload, btrim(p_idempotency_key)
  )
  ON CONFLICT (branch_id, idempotency_key) DO NOTHING RETURNING * INTO v_job;
  IF NOT FOUND THEN
    -- The unmodified existing endpoint still handles idempotent conflicts; no origin backfill.
    RETURN public.enqueue_cloud_kitchen_print(p_branch_id,p_station_code,p_payload,p_idempotency_key);
  END IF;
  INSERT INTO premier_native_print.kitchen_job_origins(queue_kind,job_id,branch_id,order_id,events) VALUES('cloud',v_job.id,p_branch_id,p_order_id,p_events);

  RETURN jsonb_build_object('success', true, 'job_id', v_job.id, 'status', v_job.status);
END
$function$
;
REVOKE ALL ON FUNCTION premier_native_print.enqueue_cloud_kitchen_canonical_origin(uuid,text,jsonb,text,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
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
  v_new_exact_job uuid;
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
  IF NOT coalesce((SELECT bs.kitchen_receipt_print_enabled FROM public.branch_settings bs WHERE bs.branch_id=v_branch),true) THEN
       RETURN v_result || jsonb_build_object('branch_print_handled',true,'branch_print_stations','[]'::jsonb);
     END IF;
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
      jsonb_agg(k.event_snapshot ORDER BY k.ordinality) AS origin_events,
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
        x.item->>'notes' AS notes, x.ordinality, events.identity AS event_identity, events.snapshot AS event_snapshot,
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
        SELECT string_agg(e.id::text, ',' ORDER BY e.id) AS identity,
          jsonb_agg(jsonb_build_object('id',e.id,'item_id',e.order_item_id,'send_id',e.kitchen_send_id,'quantity',e.sent_quantity) ORDER BY e.id) AS snapshot
        FROM public.order_kitchen_inventory_events e
        WHERE e.branch_id=v_branch AND e.order_id=p_order_id AND e.order_item_id=oi.id
      ) events ON true
      WHERE lower(btrim(s.code))<>'cashier' AND (x.item->>'quantity')::numeric > 0
    ) k
    GROUP BY k.station,k.station_id ORDER BY k.station,k.station_id
  LOOP
    IF v_entry.key_seed IS NULL OR v_entry.missing_identities > 0 THEN RAISE EXCEPTION 'KITCHEN_PRINT_DELTA_IDENTITY_MISSING'; END IF;
    v_template := jsonb_build_object(
          'version',1,'kind','kitchen','isAr',v_ar,'paperWidthMm',80,'storeName',coalesce((SELECT nullif(btrim(b.name),'') FROM public.branches b WHERE b.id=v_branch),'Premier'),'storeSubtitle','',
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
      ON CONFLICT (branch_id,station_id,event_key) DO NOTHING RETURNING id INTO v_new_exact_job;
      IF FOUND THEN
        INSERT INTO premier_native_print.kitchen_job_origins(queue_kind,job_id,branch_id,order_id,events) VALUES('exact',v_new_exact_job,v_branch,p_order_id,v_entry.origin_events);
      END IF;
    ELSE
      v_reply := premier_native_print.enqueue_cloud_kitchen_canonical_origin(
        v_branch, v_entry.station,
        jsonb_build_object(
          'paperWidthMm',80,'copies',1,
          'text',concat_ws(E'\n',coalesce((SELECT nullif(btrim(b.name),'') FROM public.branches b WHERE b.id=v_branch),'Premier'),v_title,v_entry.station,v_order,nullif(v_result->>'table_name',''),v_entry.text_rows),
          'template',v_template
        ),
        -- Include persisted event identities: after a void and new send the
        -- same cumulative quantity must still get a fresh ticket. Bound the
        -- unique-index key even when a single send has many lines.
        'kitchen:' || encode(sha256(convert_to(v_entry.station || ':' || v_entry.key_seed,'UTF8')),'hex'),p_order_id,v_entry.origin_events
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
$function$
;
CREATE OR REPLACE FUNCTION public.cancel_sent_order_item_exact(p_order_id uuid, p_order_item_id uuid, p_quantity numeric, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_user public.users%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_item public.order_items%ROWTYPE;
  v_product_name text;
  v_request public.approval_requests%ROWTYPE;
  v_request_result jsonb;
  v_new_qty numeric(14,4);
  v_new_discount numeric(14,4);
  v_new_total numeric(14,4);
  v_subtotal numeric(14,4);
  v_total numeric(14,4);
  v_note text;
  v_privileged boolean := false;
  v_inventory jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
  END IF;

  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'INVALID_QUANTITY');
  END IF;

  IF p_reason IS NULL OR length(trim(p_reason)) < 3 THEN
    RETURN jsonb_build_object('success', false, 'error', 'REASON_REQUIRED');
  END IF;

  SELECT * INTO v_user
  FROM public.users
  WHERE id = auth.uid() AND is_active = true;
  IF v_user.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'USER_NOT_FOUND');
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;
  IF v_order.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'ORDER_NOT_FOUND');
  END IF;
  IF v_order.status NOT IN ('open', 'held') THEN
    RETURN jsonb_build_object('success', false, 'error', 'ORDER_NOT_EDITABLE');
  END IF;
  IF NOT public.user_may_access_branch(v_order.branch_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
  END IF;

  SELECT oi.* INTO v_item
  FROM public.order_items oi
  WHERE oi.id = p_order_item_id
    AND oi.order_id = p_order_id
    AND EXISTS (
      SELECT 1
      FROM public.order_kitchen_sends s
      WHERE s.order_item_id = oi.id
    )
  FOR UPDATE;

  IF v_item.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'SENT_ITEM_NOT_FOUND');
  END IF;

  IF p_quantity > v_item.quantity THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'VOID_QUANTITY_EXCEEDS_SENT',
      'available_quantity', v_item.quantity
    );
  END IF;

  SELECT name INTO v_product_name FROM public.products WHERE id = v_item.product_id;
  v_product_name := COALESCE(v_product_name, 'Unknown product');
  v_privileged := public.can_permission('pos.void') OR public.can_permission('approvals.review');

  IF NOT v_privileged THEN
    SELECT * INTO v_request
    FROM public.approval_requests ar
    WHERE ar.requester_id = auth.uid()
      AND ar.branch_id = v_order.branch_id
      AND ar.action_type = 'cancel_sent_item'
      AND ar.entity_type = 'order_item'
      AND ar.entity_id = v_item.id
      AND ar.status = 'approved'
      AND ar.expires_at > now()
      AND ar.payload->>'order_id' = p_order_id::text
      AND ar.payload->>'order_item_id' = v_item.id::text
      AND abs(COALESCE((ar.payload->>'quantity')::numeric, -1) - p_quantity) < 0.0001
    ORDER BY ar.decided_at DESC NULLS LAST, ar.created_at DESC
    LIMIT 1
    FOR UPDATE;

    IF v_request.id IS NULL THEN
      v_request_result := public.request_manager_approval(
        'cancel_sent_item',
        'order_item',
        v_item.id,
        jsonb_build_object(
          'order_id', p_order_id,
          'order_item_id', v_item.id,
          'product_id', v_item.product_id,
          'product_name', v_product_name,
          'modifier_option_ids', COALESCE(v_item.modifier_option_ids, ARRAY[]::uuid[]),
          'modifiers_snapshot', COALESCE(v_item.modifiers_snapshot, '[]'::jsonb),
          'quantity', p_quantity
        ),
        trim(p_reason)
      );

      RETURN jsonb_build_object(
        'success', false,
        'error', 'MANAGER_APPROVAL_REQUIRED',
        'action', 'cancel_sent_item',
        'request_id', v_request_result->>'request_id',
        'status', COALESCE(v_request_result->>'status', 'pending')
      );
    END IF;

    v_request_result := public.consume_manager_approval(
      v_request.id,
      'cancel_sent_item',
      v_item.id
    );
    IF COALESCE((v_request_result->>'success')::boolean, false) IS NOT TRUE THEN
      RETURN COALESCE(v_request_result, jsonb_build_object('success', false, 'error', 'APPROVAL_REQUIRED'));
    END IF;
  END IF;

  v_inventory := public._restore_kitchen_inventory_for_void(p_order_id, v_item.id, p_quantity);
  IF COALESCE((v_inventory->>'success')::boolean, false) IS NOT TRUE THEN
    RETURN v_inventory;
  END IF;

  PERFORM set_config('app.approved_sent_item_void', '1', true);
  PERFORM set_config('app.sent_item_void_authorized', '1', true);
  PERFORM set_config('app.sent_item_void_order_id', p_order_id::text, true);
  PERFORM set_config('app.sent_item_void_item_id', v_item.id::text, true);
  PERFORM set_config('app.sent_item_void_actor_id', auth.uid()::text, true);

  UPDATE public.order_kitchen_sends
  SET sent_quantity = GREATEST(sent_quantity - p_quantity, 0), sent_at = now(), sent_by = auth.uid()
  WHERE order_item_id = v_item.id;

  PERFORM set_config('app.approved_sent_item_void', '1', true);
  v_new_qty := v_item.quantity - p_quantity;

  IF v_new_qty <= 0 THEN
    DELETE FROM public.order_items WHERE id = v_item.id;
  ELSE
    v_new_discount := CASE
      WHEN v_item.quantity > 0 THEN round((v_item.discount_amount * v_new_qty / v_item.quantity)::numeric, 4)
      ELSE 0
    END;
    v_new_total := round((v_new_qty * v_item.unit_price - v_new_discount)::numeric, 4);
    UPDATE public.order_items
    SET quantity = v_new_qty,
        discount_amount = v_new_discount,
        total = GREATEST(v_new_total, 0)
    WHERE id = v_item.id;
  END IF;

  SELECT COALESCE(sum(quantity * unit_price), 0)
  INTO v_subtotal
  FROM public.order_items
  WHERE order_id = p_order_id;

  v_total := GREATEST(
    v_subtotal - COALESCE(v_order.discount_amount, 0) + COALESCE(v_order.tax_amount, 0),
    0
  );

  v_note := format(
    '[Kitchen void: %s x %s - %s]',
    trim(to_char(p_quantity, 'FM999999990.####')),
    v_product_name,
    trim(p_reason)
  );

  IF NOT EXISTS (
       SELECT 1
       FROM public.order_items oi
       WHERE oi.order_id=p_order_id
         AND oi.quantity>0
     )
     AND NOT EXISTS (
       SELECT 1
       FROM public.order_kitchen_sends oks
       WHERE oks.order_id=p_order_id
         AND oks.sent_quantity>0
     )
     AND COALESCE(v_order.payment_status,'unpaid')='unpaid'
     AND v_order.payment_at IS NULL THEN
    UPDATE public.orders
    SET subtotal=0,
        total=0,
        status='cancelled',
        kitchen_status='cancelled',
        completed_at=COALESCE(completed_at,now()),
        notes=concat_ws(
          E'\n',
          NULLIF(notes,''),
          v_note,
          '[SYSTEM] FULLY_VOIDED_ORDER_AUTO_CLOSED'
        ),
        updated_at=now()
    WHERE id=p_order_id;
    PERFORM premier_native_print.review_jobs_after_full_void(p_order_id,v_order.branch_id);
  ELSE
    UPDATE public.orders
    SET subtotal=v_subtotal,
        total=v_total,
        notes=concat_ws(E'\n',NULLIF(notes,''),v_note),
        updated_at=now()
    WHERE id=p_order_id;
  END IF;

  INSERT INTO public.order_kitchen_voids(
    branch_id, order_id, order_item_id, product_id, product_name, unit_name,
    quantity, reason, voided_by, approval_request_id
  ) VALUES (
    v_order.branch_id, p_order_id, v_item.id, v_item.product_id,
    v_product_name, COALESCE(v_item.unit_name, 'piece'), p_quantity,
    trim(p_reason), auth.uid(), CASE WHEN v_privileged THEN NULL ELSE v_request.id END
  );

  INSERT INTO public.audit_log(user_id,user_email,action,entity,entity_id,details,branch_id)
  VALUES(
    auth.uid(), v_user.email, 'SENT_ITEM_VOIDED', 'order_item', v_item.id,
    jsonb_build_object(
      'order_id', p_order_id,
      'order_item_id', v_item.id,
      'product_id', v_item.product_id,
      'modifier_option_ids', COALESCE(v_item.modifier_option_ids, ARRAY[]::uuid[]),
      'quantity', p_quantity,
      'reason', trim(p_reason),
      'approval_request_id', CASE WHEN v_privileged THEN NULL ELSE v_request.id END,
      'inventory_changed', COALESCE((v_inventory->>'inventory_changed')::boolean, false)
    ),
    v_order.branch_id
  );

  RETURN jsonb_build_object(
    'success', true,
    'order_id', p_order_id,
    'order_item_id', v_item.id,
    'product_id', v_item.product_id,
    'voided_quantity', p_quantity,
    'remaining_quantity', GREATEST(v_new_qty, 0),
    'inventory_changed', COALESCE((v_inventory->>'inventory_changed')::boolean, false),
    'approval_request_id', CASE WHEN v_privileged THEN NULL ELSE v_request.id END
  );
END;
$function$
;
-- Suppress new claims of deferred or superseded original tickets.
CREATE FUNCTION premier_native_print.dispatch_origin_allowed(p_queue text,p_job uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $f$
 SELECT NOT EXISTS(SELECT 1 FROM premier_native_print.kitchen_job_origins o WHERE o.queue_kind=p_queue AND o.job_id=p_job AND (left(o.disposition,9)='deferred_' OR o.disposition='superseded'));
$f$;
REVOKE ALL ON FUNCTION premier_native_print.dispatch_origin_allowed(text,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.desktop_portable_exact_station_claim(p_branch_id uuid, p_station_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE entry premier_native_print.exact_station_jobs%ROWTYPE; token uuid:=gen_random_uuid();
BEGIN
  PERFORM public.desktop_portable_print_context(p_branch_id,'kitchen',false);
  IF coalesce(cardinality(p_station_ids),0) NOT BETWEEN 1 AND 64
    THEN RAISE EXCEPTION 'INVALID_STATIONS' USING ERRCODE='22023'; END IF;
  SELECT j.* INTO entry FROM premier_native_print.exact_station_jobs j
    JOIN public.kitchen_stations s ON s.id=j.station_id AND s.branch_id=j.branch_id AND s.is_active
    WHERE j.branch_id=p_branch_id AND j.station_id=ANY(p_station_ids) AND j.state='pending' AND premier_native_print.dispatch_origin_allowed('exact',j.id)
      AND EXISTS (SELECT FROM premier_native_print.exact_station_branches b WHERE b.branch_id=p_branch_id)
    ORDER BY j.created_at,j.id LIMIT 1 FOR UPDATE OF j SKIP LOCKED;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',true,'job',null); END IF;
  PERFORM public.desktop_portable_exact_station_context(p_branch_id,entry.station_id,false);
  UPDATE premier_native_print.exact_station_jobs j SET state='claimed',claim_id=token,claimed_by=auth.uid() WHERE j.id=entry.id;
  RETURN jsonb_build_object('success',true,'job',jsonb_build_object('id',entry.id,'branchId',entry.branch_id,
    'stationId',entry.station_id,'claimId',token,'template',entry.template));
END $function$
;
CREATE OR REPLACE FUNCTION public.desktop_print_claim(p_branch_id uuid, p_device_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v_ticket premier_native_print.tickets%ROWTYPE;
BEGIN
 PERFORM public.desktop_print_context(p_branch_id,p_device_id);
 -- One simultaneous worker per enrolled device; reconnect returns the same claim.
 PERFORM pg_advisory_xact_lock(hashtextextended('native-print:'||p_branch_id::text||':'||p_device_id::text,0));
 SELECT t.* INTO v_ticket FROM premier_native_print.tickets t
 JOIN premier_native_print.routes r ON r.branch_id=t.branch_id AND r.station=t.station
 WHERE t.branch_id=p_branch_id AND t.device_id=p_device_id AND t.owner_staff_id=auth.uid()
   AND r.device_id=p_device_id AND r.staff_id=auth.uid()
   AND t.outcome IS NULL AND (t.claim_id IS NOT NULL OR premier_native_print.dispatch_origin_allowed('cloud',t.job_id)) AND premier_native_print.station_permission(t.station)
 ORDER BY (t.claim_id IS NOT NULL) DESC,t.created_at,t.job_id LIMIT 1 FOR UPDATE OF t;
 IF NOT FOUND THEN RETURN jsonb_build_object('job',null); END IF;
 IF v_ticket.claim_id IS NULL THEN
   UPDATE premier_native_print.tickets SET claim_id=gen_random_uuid() WHERE job_id=v_ticket.job_id RETURNING * INTO v_ticket;
 END IF;
 RETURN jsonb_build_object('job',v_ticket.body || jsonb_build_object(
   'branchId',v_ticket.branch_id,'deviceId',v_ticket.device_id,'ticketId',v_ticket.job_id,
   'claimId',v_ticket.claim_id,'station',v_ticket.station));
END $function$
;
CREATE OR REPLACE FUNCTION public.desktop_portable_mobile_claim(p_branch_id uuid, p_station text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v_id uuid; v_claim uuid:=gen_random_uuid(); v_job public.cloud_print_jobs%ROWTYPE; v_cutover timestamptz;
BEGIN
  IF p_station NOT IN ('kitchen','bar') OR p_station IS NULL
    THEN RAISE EXCEPTION 'INVALID_STATION' USING ERRCODE='22023'; END IF;
  PERFORM public.desktop_portable_print_context(p_branch_id,p_station,false);
  SELECT eligible_from INTO STRICT v_cutover FROM premier_native_print.portable_mobile_cutover WHERE singleton;
  -- Serialize with manual handoff and branch route changes.
  PERFORM 1 FROM public.branches WHERE id=p_branch_id FOR UPDATE;
  -- Take the native ticket lock first, as the existing F2 claim does.
  SELECT t.job_id INTO v_id FROM premier_native_print.tickets t
    JOIN public.cloud_print_jobs j ON j.id=t.job_id
    WHERE t.branch_id=p_branch_id AND t.outcome IS NULL AND t.claim_id IS NULL
      AND j.kind='kitchen' AND j.status='pending' AND j.created_at >= v_cutover AND premier_native_print.dispatch_origin_allowed('cloud',j.id)
      AND premier_native_print.portable_station(j.station_code)=p_station
    ORDER BY j.created_at,j.id LIMIT 1 FOR UPDATE OF t SKIP LOCKED;
  IF FOUND THEN
    SELECT * INTO v_job FROM public.cloud_print_jobs WHERE id=v_id AND status='pending' FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success',true,'job',null); END IF;
    UPDATE premier_native_print.tickets SET outcome='portable',error='PORTABLE_CLAIMED' WHERE job_id=v_id;
  ELSE
    SELECT j.id INTO v_id FROM public.cloud_print_jobs j
      WHERE j.branch_id=p_branch_id AND j.kind='kitchen' AND j.status='pending' AND j.created_at >= v_cutover AND premier_native_print.dispatch_origin_allowed('cloud',j.id)
        AND premier_native_print.portable_station(j.station_code)=p_station
        AND NOT EXISTS (SELECT FROM premier_native_print.tickets t WHERE t.job_id=j.id)
      ORDER BY j.created_at,j.id LIMIT 1 FOR UPDATE OF j SKIP LOCKED;
    IF NOT FOUND THEN RETURN jsonb_build_object('success',true,'job',null); END IF;
    SELECT * INTO v_job FROM public.cloud_print_jobs WHERE id=v_id;
  END IF;
  IF jsonb_typeof(v_job.payload->'template') IS DISTINCT FROM 'object'
     OR v_job.payload->'template'->>'kind' IS DISTINCT FROM 'kitchen'
    THEN RAISE EXCEPTION 'INVALID_PRINT_CONTENT' USING ERRCODE='22023'; END IF;
  INSERT INTO premier_native_print.portable_mobile_claims(job_id,branch_id,staff_id,station,claim_id)
    VALUES(v_id,p_branch_id,auth.uid(),p_station,v_claim);
  UPDATE public.cloud_print_jobs SET status='printing',claimed_agent_id=v_claim,claimed_by_user=auth.uid(),
    claimed_at=now(),lease_expires_at=NULL,attempts=greatest(attempts,5),last_error='PORTABLE_CLAIMED',updated_at=now()
    WHERE id=v_id;
  RETURN jsonb_build_object('success',true,'job',jsonb_build_object('id',v_id,'branchId',p_branch_id,
    'claimId',v_claim,'stationCode',v_job.station_code,'template',v_job.payload->'template'));
END $function$
;
CREATE OR REPLACE FUNCTION public.claim_cloud_print_jobs(p_branch_id uuid, p_agent_id uuid, p_limit integer DEFAULT 12)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_jobs jsonb := '[]'::jsonb;
  v_limit integer := LEAST(25, GREATEST(1, COALESCE(p_limit, 12)));
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'AUTH_REQUIRED');
  END IF;
  IF p_agent_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'AGENT_ID_REQUIRED');
  END IF;
  IF p_branch_id IS NULL OR NOT public.user_may_access_branch(p_branch_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'BRANCH_MISMATCH');
  END IF;

  UPDATE public.cloud_print_jobs
  SET status = CASE WHEN attempts >= 5 THEN 'failed' ELSE 'pending' END,
      claimed_agent_id = NULL,
      claimed_by_user = NULL,
      claimed_at = NULL,
      lease_expires_at = NULL,
      next_attempt_at = CASE WHEN attempts >= 5 THEN next_attempt_at ELSE now() END,
      last_error = COALESCE(last_error, 'CLAIM_LEASE_EXPIRED'),
      updated_at = now()
  WHERE branch_id = p_branch_id
    AND status = 'claimed'
    AND lease_expires_at < now();

  UPDATE public.cloud_print_jobs
  SET status = 'failed',
      attempts = GREATEST(attempts, 5),
      claimed_agent_id = NULL,
      claimed_by_user = NULL,
      claimed_at = NULL,
      lease_expires_at = NULL,
      last_error = 'PRINT_OUTCOME_UNKNOWN',
      updated_at = now()
  WHERE branch_id = p_branch_id
    AND status = 'printing'
    AND lease_expires_at < now();

  WITH picked AS (
    SELECT id
    FROM public.cloud_print_jobs
    WHERE branch_id = p_branch_id
      AND public.can_execute_cloud_print_kind(kind)
      AND status IN ('pending', 'failed') AND premier_native_print.dispatch_origin_allowed('cloud',cloud_print_jobs.id)
      AND NOT EXISTS (SELECT FROM premier_native_print.tickets d WHERE d.job_id=cloud_print_jobs.id)
      AND attempts < 5
      AND next_attempt_at <= now()
    ORDER BY created_at, id
    FOR UPDATE SKIP LOCKED
    LIMIT v_limit
  ), claimed AS (
    UPDATE public.cloud_print_jobs j
    SET status = 'claimed',
        claimed_agent_id = p_agent_id,
        claimed_by_user = auth.uid(),
        claimed_at = now(),
        lease_expires_at = now() + interval '45 seconds',
        attempts = j.attempts + 1,
        last_error = NULL,
        updated_at = now()
    FROM picked
    WHERE j.id = picked.id
    RETURNING j.id, j.branch_id, j.kind, j.station_code, j.payload,
              j.sale_id, j.expected_print_number, j.attempts, j.created_at
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(claimed) ORDER BY created_at, id), '[]'::jsonb)
    INTO v_jobs
  FROM claimed;

  RETURN jsonb_build_object('success', true, 'jobs', v_jobs);
END
$function$
;
CREATE OR REPLACE FUNCTION public.desktop_print_handoff_manual(p_branch_id uuid, p_ticket_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ticket premier_native_print.tickets%ROWTYPE;
  v_job public.cloud_print_jobs%ROWTYPE;
  v_route premier_native_print.routes%ROWTYPE;
  v_handoff premier_native_print.manual_handoffs%ROWTYPE;
  v_station text;
  v_device_id uuid;
  v_payload jsonb;
BEGIN
  IF auth.uid() IS NULL OR p_ticket_id IS NULL
    OR NOT COALESCE(premier_native_print.may_use_branch(p_branch_id),false)
  THEN RAISE EXCEPTION 'DESKTOP_PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;

  -- Read the immutable route key without locking the ticket, then take the
  -- same device advisory lock as F2 claim before any ticket row lock.
  SELECT j.* INTO v_job FROM public.cloud_print_jobs j
    WHERE j.id=p_ticket_id AND j.branch_id=p_branch_id;
  IF NOT FOUND OR v_job.kind NOT IN ('kitchen','receipt') THEN
    RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000';
  END IF;
  IF v_job.kind='kitchen' THEN
    SELECT t.station,t.device_id INTO v_station,v_device_id FROM premier_native_print.tickets t
      WHERE t.job_id=p_ticket_id AND t.branch_id=p_branch_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('native-print:'||p_branch_id::text||':'||v_device_id::text,0));
  END IF;

  PERFORM 1 FROM public.branches b WHERE b.id=p_branch_id FOR UPDATE;
  SELECT j.* INTO v_job FROM public.cloud_print_jobs j
    WHERE j.id=p_ticket_id AND j.branch_id=p_branch_id FOR UPDATE;
  IF NOT FOUND OR v_job.kind NOT IN ('kitchen','receipt') THEN
    RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000';
  END IF;

  -- An unstarted manual handoff can be reopened from its history row. Return the
  -- original route and document snapshot; never enqueue or create a second handoff.
  IF v_job.status='manual' THEN
    SELECT h.* INTO v_handoff FROM premier_native_print.manual_handoffs h
      WHERE h.job_id=p_ticket_id AND h.branch_id=p_branch_id FOR UPDATE;
    IF NOT FOUND OR v_handoff.print_started_at IS NOT NULL
       OR v_job.last_error='MANUAL_PRINT_STARTED'
       OR NOT premier_native_print.station_permission(v_handoff.station)
    THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;
    RETURN jsonb_build_object('success',true,'ticketId',p_ticket_id,'station',v_handoff.station,
      'printerName',v_handoff.printer_name,'paperWidthMm',v_handoff.paper_width_mm,'payload',v_handoff.payload,
      'resumed',true);
  END IF;

  IF NOT premier_native_print.dispatch_origin_allowed('cloud',v_job.id) THEN RAISE EXCEPTION 'PRINT_VOID_REVIEW_REQUIRED' USING ERRCODE='55000'; END IF;
  IF v_job.status NOT IN ('pending','failed') OR v_job.claimed_agent_id IS NOT NULL
     OR v_job.claimed_by_user IS NOT NULL OR v_job.claimed_at IS NOT NULL
     OR v_job.submitted_at IS NOT NULL OR v_job.printed_at IS NOT NULL
  THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;

  IF v_job.kind='kitchen' THEN
    SELECT t.* INTO v_ticket FROM premier_native_print.tickets t
      WHERE t.job_id=p_ticket_id AND t.branch_id=p_branch_id FOR UPDATE;
    IF NOT FOUND
      OR (v_ticket.outcome IS NULL AND v_ticket.claim_id IS NOT NULL)
      OR (v_ticket.outcome IS NOT NULL AND v_ticket.outcome<>'failed')
      OR (v_ticket.outcome='failed' AND coalesce(v_ticket.error,'') NOT IN
        ('PRINTER_NOT_FOUND','PRINTER_MISMATCH','PRINTER_NOT_CONFIGURED','INVALID_PRINTER_SETTINGS',
         'NO_CONTENT_TO_PRINT','NATIVE_STATION_TEST_FAILED'))
      OR NOT premier_native_print.station_permission(v_ticket.station)
    THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;
    v_station:=v_ticket.station;
    v_device_id:=v_ticket.device_id;
    SELECT r.* INTO v_route FROM premier_native_print.routes r
      WHERE r.branch_id=p_branch_id AND r.station=v_ticket.station
        AND r.device_id=v_ticket.device_id AND r.staff_id=v_ticket.owner_staff_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000'; END IF;
    v_station:=v_ticket.station;
  ELSE
    IF v_job.station_code NOT IN ('cashier','receipt')
       OR NOT premier_native_print.station_permission('cashier')
       OR NOT (v_job.payload ? 'template' OR coalesce(v_job.payload->>'html',v_job.payload->>'text','')<>'')
       OR (v_job.status='failed' AND coalesce(v_job.last_error,'') NOT IN
         ('PRINTER_NOT_FOUND','PRINTER_MISMATCH','PRINTER_NOT_CONFIGURED','INVALID_PRINTER_SETTINGS','NO_CONTENT_TO_PRINT'))
    THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;
    SELECT r.* INTO v_route FROM premier_native_print.routes r
      WHERE r.branch_id=p_branch_id AND r.station='cashier' AND r.staff_id=auth.uid()
      FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000'; END IF;
    v_station:='cashier';
    v_device_id:=v_route.device_id;
    PERFORM pg_advisory_xact_lock(hashtextextended('native-print:'||p_branch_id::text||':'||v_device_id::text,0));
    -- Lock the job again after taking the station lock; a competing cloud worker
    -- that claimed it first changes status and causes this transaction to abort.
    SELECT j.* INTO v_job FROM public.cloud_print_jobs j
      WHERE j.id=p_ticket_id AND j.branch_id=p_branch_id FOR UPDATE;
    IF NOT FOUND OR v_job.status NOT IN ('pending','failed')
       OR v_job.claimed_agent_id IS NOT NULL OR v_job.claimed_by_user IS NOT NULL
       OR v_job.claimed_at IS NOT NULL OR v_job.submitted_at IS NOT NULL OR v_job.printed_at IS NOT NULL
    THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;
  END IF;

  IF NOT premier_native_print.station_permission(v_station)
     OR coalesce(v_route.printer_name,'')='' OR v_route.paper_width_mm NOT IN (58,80)
     OR NOT (v_job.payload ? 'template' OR coalesce(v_job.payload->>'html',v_job.payload->>'text','')<>'')
  THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000'; END IF;

  v_payload:=v_job.payload || jsonb_build_object('paperWidthMm',v_route.paper_width_mm,'copies',1);
  IF jsonb_typeof(v_job.payload->'template')='object' THEN
    v_payload:=v_payload || jsonb_build_object('template',
      (v_job.payload->'template') || jsonb_build_object('station',v_station,'paperWidthMm',v_route.paper_width_mm));
  END IF;

  IF v_job.kind='kitchen' THEN
    UPDATE premier_native_print.tickets SET outcome='manual',error='MANUAL_HANDOFF',ack_at=now()
      WHERE job_id=p_ticket_id;
  END IF;
  UPDATE public.cloud_print_jobs SET status='manual',last_error='MANUAL_HANDOFF',updated_at=now()
    WHERE id=p_ticket_id;
  INSERT INTO premier_native_print.manual_handoffs(job_id,branch_id,station,staff_id,device_id,
    printer_name,paper_width_mm,payload)
    VALUES(p_ticket_id,p_branch_id,v_station,auth.uid(),v_device_id,
      v_route.printer_name,v_route.paper_width_mm,v_payload);

  RETURN jsonb_build_object('success',true,'ticketId',p_ticket_id,'station',v_station,
    'printerName',v_route.printer_name,'paperWidthMm',v_route.paper_width_mm,'payload',v_payload,'resumed',false);
END
$function$
;
-- Compatible branch serialization for portable and manual workers.
CREATE OR REPLACE FUNCTION public.desktop_portable_mobile_claim(p_branch_id uuid, p_station text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v_id uuid; v_claim uuid:=gen_random_uuid(); v_job public.cloud_print_jobs%ROWTYPE; v_cutover timestamptz;
BEGIN
  IF p_station NOT IN ('kitchen','bar') OR p_station IS NULL
    THEN RAISE EXCEPTION 'INVALID_STATION' USING ERRCODE='22023'; END IF;
  PERFORM public.desktop_portable_print_context(p_branch_id,p_station,false);
  SELECT eligible_from INTO STRICT v_cutover FROM premier_native_print.portable_mobile_cutover WHERE singleton;
  -- Serialize with manual handoff and branch route changes.
  PERFORM 1 FROM public.branches WHERE id=p_branch_id FOR NO KEY UPDATE;
  -- Take the native ticket lock first, as the existing F2 claim does.
  SELECT t.job_id INTO v_id FROM premier_native_print.tickets t
    JOIN public.cloud_print_jobs j ON j.id=t.job_id
    WHERE t.branch_id=p_branch_id AND t.outcome IS NULL AND t.claim_id IS NULL
      AND j.kind='kitchen' AND j.status='pending' AND j.created_at >= v_cutover AND premier_native_print.dispatch_origin_allowed('cloud',j.id)
      AND premier_native_print.portable_station(j.station_code)=p_station
    ORDER BY j.created_at,j.id LIMIT 1 FOR UPDATE OF t SKIP LOCKED;
  IF FOUND THEN
    SELECT * INTO v_job FROM public.cloud_print_jobs WHERE id=v_id AND status='pending' FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success',true,'job',null); END IF;
    UPDATE premier_native_print.tickets SET outcome='portable',error='PORTABLE_CLAIMED' WHERE job_id=v_id;
  ELSE
    SELECT j.id INTO v_id FROM public.cloud_print_jobs j
      WHERE j.branch_id=p_branch_id AND j.kind='kitchen' AND j.status='pending' AND j.created_at >= v_cutover AND premier_native_print.dispatch_origin_allowed('cloud',j.id)
        AND premier_native_print.portable_station(j.station_code)=p_station
        AND NOT EXISTS (SELECT FROM premier_native_print.tickets t WHERE t.job_id=j.id)
      ORDER BY j.created_at,j.id LIMIT 1 FOR UPDATE OF j SKIP LOCKED;
    IF NOT FOUND THEN RETURN jsonb_build_object('success',true,'job',null); END IF;
    SELECT * INTO v_job FROM public.cloud_print_jobs WHERE id=v_id;
  END IF;
  IF jsonb_typeof(v_job.payload->'template') IS DISTINCT FROM 'object'
     OR v_job.payload->'template'->>'kind' IS DISTINCT FROM 'kitchen'
    THEN RAISE EXCEPTION 'INVALID_PRINT_CONTENT' USING ERRCODE='22023'; END IF;
  INSERT INTO premier_native_print.portable_mobile_claims(job_id,branch_id,staff_id,station,claim_id)
    VALUES(v_id,p_branch_id,auth.uid(),p_station,v_claim);
  UPDATE public.cloud_print_jobs SET status='printing',claimed_agent_id=v_claim,claimed_by_user=auth.uid(),
    claimed_at=now(),lease_expires_at=NULL,attempts=greatest(attempts,5),last_error='PORTABLE_CLAIMED',updated_at=now()
    WHERE id=v_id;
  RETURN jsonb_build_object('success',true,'job',jsonb_build_object('id',v_id,'branchId',p_branch_id,
    'claimId',v_claim,'stationCode',v_job.station_code,'template',v_job.payload->'template'));
END $function$;
CREATE OR REPLACE FUNCTION public.desktop_print_handoff_manual(p_branch_id uuid, p_ticket_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ticket premier_native_print.tickets%ROWTYPE;
  v_job public.cloud_print_jobs%ROWTYPE;
  v_route premier_native_print.routes%ROWTYPE;
  v_handoff premier_native_print.manual_handoffs%ROWTYPE;
  v_station text;
  v_device_id uuid;
  v_payload jsonb;
BEGIN
  IF auth.uid() IS NULL OR p_ticket_id IS NULL
    OR NOT COALESCE(premier_native_print.may_use_branch(p_branch_id),false)
  THEN RAISE EXCEPTION 'DESKTOP_PRINT_FORBIDDEN' USING ERRCODE='42501'; END IF;

  -- Read the immutable route key without locking the ticket, then take the
  -- same device advisory lock as F2 claim before any ticket row lock.
  SELECT j.* INTO v_job FROM public.cloud_print_jobs j
    WHERE j.id=p_ticket_id AND j.branch_id=p_branch_id;
  IF NOT FOUND OR v_job.kind NOT IN ('kitchen','receipt') THEN
    RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000';
  END IF;
  IF v_job.kind='kitchen' THEN
    SELECT t.station,t.device_id INTO v_station,v_device_id FROM premier_native_print.tickets t
      WHERE t.job_id=p_ticket_id AND t.branch_id=p_branch_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('native-print:'||p_branch_id::text||':'||v_device_id::text,0));
  END IF;

  PERFORM 1 FROM public.branches b WHERE b.id=p_branch_id FOR NO KEY UPDATE;
  SELECT j.* INTO v_job FROM public.cloud_print_jobs j
    WHERE j.id=p_ticket_id AND j.branch_id=p_branch_id FOR UPDATE;
  IF NOT FOUND OR v_job.kind NOT IN ('kitchen','receipt') THEN
    RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000';
  END IF;

  -- An unstarted manual handoff can be reopened from its history row. Return the
  -- original route and document snapshot; never enqueue or create a second handoff.
  IF v_job.status='manual' THEN
    SELECT h.* INTO v_handoff FROM premier_native_print.manual_handoffs h
      WHERE h.job_id=p_ticket_id AND h.branch_id=p_branch_id FOR UPDATE;
    IF NOT FOUND OR v_handoff.print_started_at IS NOT NULL
       OR v_job.last_error='MANUAL_PRINT_STARTED'
       OR NOT premier_native_print.station_permission(v_handoff.station)
    THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;
    RETURN jsonb_build_object('success',true,'ticketId',p_ticket_id,'station',v_handoff.station,
      'printerName',v_handoff.printer_name,'paperWidthMm',v_handoff.paper_width_mm,'payload',v_handoff.payload,
      'resumed',true);
  END IF;

  IF NOT premier_native_print.dispatch_origin_allowed('cloud',v_job.id) THEN RAISE EXCEPTION 'PRINT_VOID_REVIEW_REQUIRED' USING ERRCODE='55000'; END IF;
  IF v_job.status NOT IN ('pending','failed') OR v_job.claimed_agent_id IS NOT NULL
     OR v_job.claimed_by_user IS NOT NULL OR v_job.claimed_at IS NOT NULL
     OR v_job.submitted_at IS NOT NULL OR v_job.printed_at IS NOT NULL
  THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;

  IF v_job.kind='kitchen' THEN
    SELECT t.* INTO v_ticket FROM premier_native_print.tickets t
      WHERE t.job_id=p_ticket_id AND t.branch_id=p_branch_id FOR UPDATE;
    IF NOT FOUND
      OR (v_ticket.outcome IS NULL AND v_ticket.claim_id IS NOT NULL)
      OR (v_ticket.outcome IS NOT NULL AND v_ticket.outcome<>'failed')
      OR (v_ticket.outcome='failed' AND coalesce(v_ticket.error,'') NOT IN
        ('PRINTER_NOT_FOUND','PRINTER_MISMATCH','PRINTER_NOT_CONFIGURED','INVALID_PRINTER_SETTINGS',
         'NO_CONTENT_TO_PRINT','NATIVE_STATION_TEST_FAILED'))
      OR NOT premier_native_print.station_permission(v_ticket.station)
    THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;
    v_station:=v_ticket.station;
    v_device_id:=v_ticket.device_id;
    SELECT r.* INTO v_route FROM premier_native_print.routes r
      WHERE r.branch_id=p_branch_id AND r.station=v_ticket.station
        AND r.device_id=v_ticket.device_id AND r.staff_id=v_ticket.owner_staff_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000'; END IF;
    v_station:=v_ticket.station;
  ELSE
    IF v_job.station_code NOT IN ('cashier','receipt')
       OR NOT premier_native_print.station_permission('cashier')
       OR NOT (v_job.payload ? 'template' OR coalesce(v_job.payload->>'html',v_job.payload->>'text','')<>'')
       OR (v_job.status='failed' AND coalesce(v_job.last_error,'') NOT IN
         ('PRINTER_NOT_FOUND','PRINTER_MISMATCH','PRINTER_NOT_CONFIGURED','INVALID_PRINTER_SETTINGS','NO_CONTENT_TO_PRINT'))
    THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;
    SELECT r.* INTO v_route FROM premier_native_print.routes r
      WHERE r.branch_id=p_branch_id AND r.station='cashier' AND r.staff_id=auth.uid()
      FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000'; END IF;
    v_station:='cashier';
    v_device_id:=v_route.device_id;
    PERFORM pg_advisory_xact_lock(hashtextextended('native-print:'||p_branch_id::text||':'||v_device_id::text,0));
    -- Lock the job again after taking the station lock; a competing cloud worker
    -- that claimed it first changes status and causes this transaction to abort.
    SELECT j.* INTO v_job FROM public.cloud_print_jobs j
      WHERE j.id=p_ticket_id AND j.branch_id=p_branch_id FOR UPDATE;
    IF NOT FOUND OR v_job.status NOT IN ('pending','failed')
       OR v_job.claimed_agent_id IS NOT NULL OR v_job.claimed_by_user IS NOT NULL
       OR v_job.claimed_at IS NOT NULL OR v_job.submitted_at IS NOT NULL OR v_job.printed_at IS NOT NULL
    THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' USING ERRCODE='55000'; END IF;
  END IF;

  IF NOT premier_native_print.station_permission(v_station)
     OR coalesce(v_route.printer_name,'')='' OR v_route.paper_width_mm NOT IN (58,80)
     OR NOT (v_job.payload ? 'template' OR coalesce(v_job.payload->>'html',v_job.payload->>'text','')<>'')
  THEN RAISE EXCEPTION 'DESKTOP_PRINT_MANUAL_UNAVAILABLE' USING ERRCODE='55000'; END IF;

  v_payload:=v_job.payload || jsonb_build_object('paperWidthMm',v_route.paper_width_mm,'copies',1);
  IF jsonb_typeof(v_job.payload->'template')='object' THEN
    v_payload:=v_payload || jsonb_build_object('template',
      (v_job.payload->'template') || jsonb_build_object('station',v_station,'paperWidthMm',v_route.paper_width_mm));
  END IF;

  IF v_job.kind='kitchen' THEN
    UPDATE premier_native_print.tickets SET outcome='manual',error='MANUAL_HANDOFF',ack_at=now()
      WHERE job_id=p_ticket_id;
  END IF;
  UPDATE public.cloud_print_jobs SET status='manual',last_error='MANUAL_HANDOFF',updated_at=now()
    WHERE id=p_ticket_id;
  INSERT INTO premier_native_print.manual_handoffs(job_id,branch_id,station,staff_id,device_id,
    printer_name,paper_width_mm,payload)
    VALUES(p_ticket_id,p_branch_id,v_station,auth.uid(),v_device_id,
      v_route.printer_name,v_route.paper_width_mm,v_payload);

  RETURN jsonb_build_object('success',true,'ticketId',p_ticket_id,'station',v_station,
    'printerName',v_route.printer_name,'paperWidthMm',v_route.paper_width_mm,'payload',v_payload,'resumed',false);
END
$function$;
-- Preserve #652 historical format compatibility in the revised selector.
DO $migration$
DECLARE v_def text; v_marker text := 'AND j.kind=''kitchen'' AND j.status=''pending'' AND j.created_at >= v_cutover';
BEGIN
  v_def := pg_get_functiondef('public.desktop_portable_mobile_claim(uuid,text)'::regprocedure);
  IF (length(v_def)-length(replace(v_def,v_marker,'')))/length(v_marker)<>2 OR
     position('INVALID_PRINT_CONTENT' in v_def)=0 OR position('FOR UPDATE OF t SKIP LOCKED' in v_def)=0 THEN
     RAISE EXCEPTION 'PORTABLE_VOID_COMPAT_BASELINE_CHANGED'; END IF;
  EXECUTE replace(v_def,v_marker,v_marker || $predicate$
      AND NOT coalesce((j.payload->>'event'='kitchen_void' AND NOT (j.payload ? 'template')
        AND jsonb_typeof(j.payload->'void_id')='string' AND nullif(j.payload->>'void_id','') IS NOT NULL
        AND jsonb_typeof(j.payload->'text')='string' AND nullif(btrim(j.payload->>'text'),'') IS NOT NULL
        AND j.idempotency_key='kitchen-void:'||(j.payload->>'void_id')||':'||j.station_code),false)$predicate$);
END $migration$;
-- Bounded, branch-authorized, read-only review projection.
CREATE FUNCTION public.get_cloud_print_void_review(p_branch_id uuid,p_job_ids uuid[])
RETURNS TABLE(job_id uuid,review_state text) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $f$
BEGIN
  IF auth.uid() IS NULL OR p_branch_id IS NULL OR NOT coalesce(public.user_may_access_branch(p_branch_id),false) OR NOT coalesce(public.can_permission('settings.manage'),false) THEN
    RAISE EXCEPTION 'PRINT_REVIEW_FORBIDDEN' USING ERRCODE='42501';
  END IF;
  IF coalesce(cardinality(p_job_ids),0)>250 THEN RAISE EXCEPTION 'PRINT_REVIEW_LIMIT' USING ERRCODE='22023'; END IF;
  RETURN QUERY SELECT o.job_id,o.disposition FROM premier_native_print.kitchen_job_origins o JOIN public.cloud_print_jobs j ON j.id=o.job_id AND j.branch_id=o.branch_id
  WHERE o.queue_kind='cloud' AND o.branch_id=p_branch_id AND o.job_id=ANY(p_job_ids)
    AND o.disposition IN ('deferred_branch_busy','deferred_missing_or_busy','deferred_native_busy','deferred_cloud_busy') AND j.status IN ('pending','failed');
END $f$;
REVOKE ALL ON FUNCTION public.get_cloud_print_void_review(uuid,uuid[]) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_cloud_print_void_review(uuid,uuid[]) TO authenticated;
DO $migration$
DECLARE v_def text; v_marker text:='WHERE j.branch_id=p_branch_id AND j.station_id=s.id AND j.state=''pending''))';
BEGIN
  v_def:=pg_get_functiondef('public.desktop_portable_exact_station_list(uuid)'::regprocedure);
  IF (length(v_def)-length(replace(v_def,v_marker,'')))/length(v_marker)<>1 THEN RAISE EXCEPTION 'PRINT_EXACT_LIST_BASELINE_CHANGED'; END IF;
  EXECUTE replace(v_def,v_marker,$new$WHERE j.branch_id=p_branch_id AND j.station_id=s.id AND j.state='pending' AND premier_native_print.dispatch_origin_allowed('exact',j.id)),
    'review', (SELECT count(*) FROM premier_native_print.exact_station_jobs j WHERE j.branch_id=p_branch_id AND j.station_id=s.id AND j.state='pending' AND NOT premier_native_print.dispatch_origin_allowed('exact',j.id)))$new$);
END $migration$;
COMMIT;
NOTIFY pgrst, 'reload schema';
