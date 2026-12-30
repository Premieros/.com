-- Route NEW approved cancellation notices through the configured print mode.
-- Preserve the business void, audit, historical jobs and original legacy text.
BEGIN;
DO $migration$
DECLARE v_def text;
BEGIN
  v_def:=pg_get_functiondef('public.enqueue_kitchen_void_print()'::regprocedure);
  IF position('kitchen-void:' in v_def)=0 OR position('KITCHEN_VOID_PRINT_ROUTE_MISSING' in v_def)=0 OR
     position('public.cloud_print_jobs' in v_def)=0 OR position('kitchen_receipt_print_enabled' in v_def)>0 THEN
    RAISE EXCEPTION 'KITCHEN_VOID_PRINT_BASELINE_CHANGED';
  END IF;
END $migration$;
CREATE OR REPLACE FUNCTION public.enqueue_kitchen_void_print()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$
DECLARE
  v_station_code text;
  v_station_id uuid;
  v_order_number text;
  v_text text;
  v_idempotency_key text;
  v_store text;
  v_master boolean;
  v_remote boolean;
  v_exact boolean;
  v_branch_serialized boolean;
  v_template jsonb;
  v_job_id uuid;
BEGIN
  -- No wait for a print-route lock in a legitimate business void.
  PERFORM 1 FROM public.branches b WHERE b.id=NEW.branch_id FOR NO KEY UPDATE SKIP LOCKED;
  v_branch_serialized := FOUND;
  SELECT coalesce(nullif(btrim(b.name),''),'Premier'),coalesce(bs.kitchen_receipt_print_enabled,true),coalesce(bs.remote_kitchen_print_enabled,false),
    EXISTS(SELECT 1 FROM premier_native_print.exact_station_branches e WHERE e.branch_id=b.id)
    INTO v_store,v_master,v_remote,v_exact
    FROM public.branches b LEFT JOIN public.branch_settings bs ON bs.branch_id=b.id WHERE b.id=NEW.branch_id;
  IF NOT FOUND OR NOT v_master THEN RETURN NEW; END IF;

  SELECT lower(btrim(ks.code)),ks.id INTO v_station_code,v_station_id
  FROM public.products p JOIN public.categories c ON c.id=p.category_id AND c.branch_id=NEW.branch_id
  JOIN public.kitchen_stations ks ON ks.id=c.kitchen_station_id AND ks.branch_id=NEW.branch_id AND ks.is_active=true
  WHERE p.id=NEW.product_id AND p.branch_id=NEW.branch_id AND lower(btrim(ks.code))<>'cashier' LIMIT 1;
  IF coalesce(v_station_code,'')='' THEN
    INSERT INTO public.audit_log(user_id,action,entity,entity_id,details,branch_id)
    VALUES(NEW.voided_by,'KITCHEN_VOID_PRINT_ROUTE_MISSING','order_kitchen_void',NEW.id,
      jsonb_build_object('order_id',NEW.order_id,'order_item_id',NEW.order_item_id,'product_id',NEW.product_id,'product_name',NEW.product_name),NEW.branch_id);
    RETURN NEW;
  END IF;

  SELECT o.order_number::text INTO v_order_number FROM public.orders o WHERE o.id=NEW.order_id AND o.branch_id=NEW.branch_id;
  v_order_number:=coalesce(v_order_number,NEW.order_id::text);
  v_text:=v_store || E'\n' || '*** إلغاء / VOID ***' || E'\n' || 'طلب: ' || v_order_number || E'\n' || 'الصنف: ' || NEW.product_name || E'\n'
    || 'الكمية الملغاة: ' || trim(to_char(NEW.quantity,'FM999999990.####')) || E'\n' || 'السبب: ' || NEW.reason || E'\n' || '----------------';
  -- The native legacy renderer discards the header; keep VOID explicitly in the item name and notes.
  v_template:=jsonb_build_object('version',1,'kind','kitchen','isAr',true,'paperWidthMm',80,'storeName',v_store,'storeSubtitle','',
    'title','*** إلغاء / VOID ***','station',v_station_code,'itemsHeading','الأصناف الملغاة / CANCELLED ITEMS',
    'meta',jsonb_build_array(jsonb_build_object('label','رقم الطلب / Order','value',v_order_number,'emphasis',true)),
    'items',jsonb_build_array(jsonb_build_object('qty',trim_scale(NEW.quantity)::text,'name','إلغاء / VOID: '||NEW.product_name,'notes','السبب / Reason: '||NEW.reason,'modifiers','[]'::jsonb)),
    'footerLines',jsonb_build_array('إلغاء فقط / VOID ONLY'));
  v_idempotency_key:='kitchen-void:'||NEW.id::text||':'||v_station_code;
  IF v_exact AND v_remote THEN
    -- Exact station worker must receive the notice, never an additional cloud copy.
    INSERT INTO premier_native_print.exact_station_jobs(branch_id,station_id,event_key,template)
    VALUES(NEW.branch_id,v_station_id,'kitchen-void:'||NEW.id::text,v_template)
    ON CONFLICT (branch_id,station_id,event_key) DO NOTHING;
  ELSE
    -- Preserve the established legacy cloud path (including browser-only branches; no client VOID delivery proven).
    INSERT INTO public.cloud_print_jobs(branch_id,requested_by,kind,station_code,payload,idempotency_key)
    VALUES(NEW.branch_id,NEW.voided_by,'kitchen',v_station_code,jsonb_build_object('text',v_text,'event','kitchen_void','void_id',NEW.id,
      'order_id',NEW.order_id,'order_item_id',NEW.order_item_id,'product_id',NEW.product_id,'product_name',NEW.product_name,
      'quantity',NEW.quantity,'reason',NEW.reason,'station_code',v_station_code,'paperWidthMm',80,'copies',1,'template',v_template),v_idempotency_key)
    ON CONFLICT (branch_id,idempotency_key) DO NOTHING RETURNING id INTO v_job_id;
    IF v_job_id IS NOT NULL AND v_remote AND v_branch_serialized THEN
      -- A new notice alone may bind to the currently configured native route. Do not touch conflict or historical rows.
      BEGIN
        PERFORM premier_native_print.bind_committed_ticket(v_job_id);
      EXCEPTION WHEN lock_not_available OR foreign_key_violation OR check_violation THEN
        UPDATE public.cloud_print_jobs SET last_error='KITCHEN_VOID_NATIVE_BIND_DEFERRED' WHERE id=v_job_id AND status='pending';
        INSERT INTO public.audit_log(user_id,action,entity,entity_id,details,branch_id)
        VALUES(NEW.voided_by,'KITCHEN_VOID_NATIVE_BIND_DEFERRED','order_kitchen_void',NEW.id,jsonb_build_object('job_id',v_job_id),NEW.branch_id);
      END;
    ELSIF v_job_id IS NOT NULL AND v_remote AND NOT v_branch_serialized THEN
      UPDATE public.cloud_print_jobs SET last_error='KITCHEN_VOID_NATIVE_BIND_DEFERRED' WHERE id=v_job_id AND status='pending';
      INSERT INTO public.audit_log(user_id,action,entity,entity_id,details,branch_id)
      VALUES(NEW.voided_by,'KITCHEN_VOID_NATIVE_BIND_DEFERRED','order_kitchen_void',NEW.id,jsonb_build_object('job_id',v_job_id),NEW.branch_id);
    END IF;
  END IF;
  RETURN NEW;
END $f$;
COMMIT;
NOTIFY pgrst, 'reload schema';
