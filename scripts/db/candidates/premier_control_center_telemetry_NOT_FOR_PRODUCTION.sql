-- Isolated candidate. Do not apply in production until separately approved.
-- No raw URLs, messages, client IDs, request bodies, or financial mutations.
CREATE TABLE private.control_center_presence (
 user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
 branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
 page text NOT NULL CHECK(length(page)<=60),
 last_seen timestamptz NOT NULL,
 PRIMARY KEY(user_id,branch_id,page)
);
CREATE INDEX control_center_presence_recent ON private.control_center_presence(last_seen);
CREATE TABLE private.control_center_issue_buckets (
 user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
 branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
 page text NOT NULL CHECK(length(page)<=60),
 action text NOT NULL,
 code text NOT NULL,
 message_key text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('expected','technical','unknown')),
 bucket timestamptz NOT NULL,
 occurrences integer NOT NULL CHECK(occurrences BETWEEN 1 AND 20),
 last_seen timestamptz NOT NULL,
 PRIMARY KEY(user_id,branch_id,page,action,code,message_key,bucket)
);
CREATE INDEX control_center_issue_recent ON private.control_center_issue_buckets(bucket);
CREATE INDEX control_center_issue_actor_bucket ON private.control_center_issue_buckets(user_id,bucket);
CREATE INDEX control_center_issue_branch ON private.control_center_issue_buckets(branch_id,bucket);
ALTER TABLE private.control_center_presence ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.control_center_issue_buckets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.control_center_presence,private.control_center_issue_buckets FROM PUBLIC,anon,authenticated;
CREATE FUNCTION private.control_center_page_allowed(p_page text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(p_page IN ('/dashboard','/super-admin','/v2','/pos','/delivery','/drive-thru','/operations','/inventory-center','/procurement-center','/people','/finance','/administration','/manufacturing-center','/floor-plan','/order-board','/products','/pricing','/product-modifiers','/product-modifier-options','/categories','/components','/inventory','/stock-balances','/stock-health','/warehouses','/raw-materials','/recipes','/production','/production/units','/transfers','/inventory-ledger','/stock-counts','/inventory-batches','/stock-valuation','/low-stock-alerts','/inventory-units','/kitchen-stations','/waste-center','/kitchen-display','/costing','/branches','/purchases','/purchases/requests','/purchases/rfqs','/purchases/receiving','/customers','/business-records','/suppliers','/expenses','/sales','/shifts','/reports','/reports/view','/reports/peak-hours','/reports/consumption','/reports/month-review','/reports/period-documents','/financial-reports','/accounting','/accounts','/opening-balances','/employee-receivables','/payments','/journal','/treasury','/reconciliation','/users','/permissions','/employees','/approvals','/audit-log','/settings','/settings/integrations','/ai-connections','/customer-service','/settings/basic','/system-health','/import-export'),false)
$$;
REVOKE ALL ON FUNCTION private.control_center_page_allowed(text) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.record_control_center_presence(p_branch_id uuid,p_page text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_user uuid:=auth.uid(); v_now timestamptz:=clock_timestamp();
BEGIN
 IF v_user IS NULL OR NOT EXISTS(SELECT 1 FROM public.users WHERE id=v_user AND is_active) THEN
  RETURN jsonb_build_object('success',false,'error','AUTH_REQUIRED');
 END IF;
 IF NOT private.control_center_page_allowed(p_page) THEN RETURN jsonb_build_object('success',false,'error','PAGE_NOT_ALLOWED'); END IF;
 IF p_branch_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.branches WHERE id=p_branch_id AND is_active) OR NOT public.user_may_access_branch(p_branch_id) THEN
  RETURN jsonb_build_object('success',false,'error','BRANCH_MISMATCH');
 END IF;
 -- Bounded by actor x assigned branch x canonical page; duplicate heartbeats
 -- inside 30s do not update the physical row. No transaction/financial touch.
 INSERT INTO private.control_center_presence AS t(user_id,branch_id,page,last_seen)
 VALUES(v_user,p_branch_id,p_page,v_now) ON CONFLICT(user_id,branch_id,page)
 DO UPDATE SET last_seen=excluded.last_seen WHERE t.last_seen<excluded.last_seen-interval '30 seconds';
 RETURN jsonb_build_object('success',true);
END $$;
REVOKE ALL ON FUNCTION public.record_control_center_presence(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_control_center_presence(uuid,text) TO authenticated;

-- Static catalog synchronized by native integration test; raw text never enters storage.
CREATE FUNCTION private.control_center_message_key(p_code text,p_message_key text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN
  (p_message_key IN ('PERMISSION_DENIED:ar','PERMISSION_DENIED:en') AND p_code IN ('PERMISSION_DENIED','UNCLASSIFIED')) OR
  (p_message_key IN ('TARGET_OUT_OF_SCOPE:ar','TARGET_OUT_OF_SCOPE:en') AND p_code IN ('TARGET_OUT_OF_SCOPE','UNCLASSIFIED')) OR
  (p_message_key IN ('BRANCH_ACCESS_DENIED:ar','BRANCH_ACCESS_DENIED:en') AND p_code IN ('BRANCH_ACCESS_DENIED','UNCLASSIFIED')) OR
  (p_message_key IN ('AUTH_REQUIRED:ar','AUTH_REQUIRED:en') AND p_code IN ('AUTH_REQUIRED','UNCLASSIFIED')) OR
  (p_message_key IN ('ROLE_NOT_ASSIGNABLE:ar','ROLE_NOT_ASSIGNABLE:en') AND p_code IN ('ROLE_NOT_ASSIGNABLE','UNCLASSIFIED')) OR
  (p_message_key IN ('INVALID_PRODUCT_TYPE:ar','INVALID_PRODUCT_TYPE:en') AND p_code IN ('INVALID_PRODUCT_TYPE','UNCLASSIFIED')) OR
  (p_message_key IN ('EMAIL_REQUIRED:ar','EMAIL_REQUIRED:en') AND p_code IN ('EMAIL_REQUIRED','UNCLASSIFIED')) OR
  (p_message_key IN ('USERNAME_TAKEN:ar','USERNAME_TAKEN:en') AND p_code IN ('USERNAME_TAKEN','UNCLASSIFIED')) OR
  (p_message_key IN ('EMAIL_TAKEN:ar','EMAIL_TAKEN:en') AND p_code IN ('EMAIL_TAKEN','UNCLASSIFIED')) OR
  (p_message_key IN ('INSUFFICIENT_STOCK:ar','INSUFFICIENT_STOCK:en') AND p_code IN ('INSUFFICIENT_STOCK','UNCLASSIFIED')) OR
  (p_message_key IN ('INSUFFICIENT_RAW_MATERIAL_STOCK:ar','INSUFFICIENT_RAW_MATERIAL_STOCK:en') AND p_code IN ('INSUFFICIENT_RAW_MATERIAL_STOCK','UNCLASSIFIED')) OR
  (p_message_key IN ('INSUFFICIENT_UNIT_STOCK:ar','INSUFFICIENT_UNIT_STOCK:en') AND p_code IN ('INSUFFICIENT_UNIT_STOCK','UNCLASSIFIED')) OR
  (p_message_key IN ('INSUFFICIENT_PRODUCT_STOCK:ar','INSUFFICIENT_PRODUCT_STOCK:en') AND p_code IN ('INSUFFICIENT_PRODUCT_STOCK','UNCLASSIFIED')) OR
  (p_message_key IN ('BUSINESS_DAY_NOT_FINISHED:ar','BUSINESS_DAY_NOT_FINISHED:en') AND p_code IN ('BUSINESS_DAY_NOT_FINISHED','UNCLASSIFIED')) OR
  (p_message_key IN ('WAREHOUSE_REQUIRED:ar','WAREHOUSE_REQUIRED:en') AND p_code IN ('WAREHOUSE_REQUIRED','UNCLASSIFIED')) OR
  (p_message_key IN ('SUPPLIER_REQUIRED:ar','SUPPLIER_REQUIRED:en') AND p_code IN ('SUPPLIER_REQUIRED','UNCLASSIFIED')) OR
  (p_message_key IN ('TABLE_BUSY:ar','TABLE_BUSY:en') AND p_code IN ('TABLE_BUSY','UNCLASSIFIED')) OR
  (p_message_key IN ('ORDER_CLOSED:ar','ORDER_CLOSED:en') AND p_code IN ('ORDER_CLOSED','UNCLASSIFIED')) OR
  (p_message_key IN ('ORDER_NOT_FOUND:ar','ORDER_NOT_FOUND:en') AND p_code IN ('ORDER_NOT_FOUND','UNCLASSIFIED')) OR
  (p_message_key IN ('ORDER_NOT_EDITABLE:ar','ORDER_NOT_EDITABLE:en') AND p_code IN ('ORDER_NOT_EDITABLE','UNCLASSIFIED')) OR
  (p_message_key IN ('KITCHEN_STATION_NOT_CONFIGURED:ar','KITCHEN_STATION_NOT_CONFIGURED:en') AND p_code IN ('KITCHEN_STATION_NOT_CONFIGURED','UNCLASSIFIED')) OR
  (p_message_key IN ('PRINT_API_CONTEXT_HTTP_502:ar','PRINT_API_CONTEXT_HTTP_502:en') AND p_code IN ('PRINT_API_CONTEXT_HTTP_502','UNCLASSIFIED')) OR
  (p_message_key IN ('ASSIGNMENT_SAVE_FAILED:ar','ASSIGNMENT_SAVE_FAILED:en') AND p_code IN ('ASSIGNMENT_SAVE_FAILED','UNCLASSIFIED')) OR
  (p_message_key IN ('TIMEOUT_TEXT:ar','TIMEOUT_TEXT:en') AND p_code IN ('TIMEOUT_ERROR','SQLSTATE_57014','UNCLASSIFIED')) OR
  (p_message_key IN ('NETWORK_TEXT:ar','NETWORK_TEXT:en') AND p_code IN ('NETWORK_TIMEOUT','UNCLASSIFIED')) OR
  (p_message_key IN ('RLS_TEXT:ar','RLS_TEXT:en') AND p_code IN ('PERMISSION_DENIED','UNCLASSIFIED'))
 THEN p_message_key ELSE 'UNAVAILABLE' END
$$;
REVOKE ALL ON FUNCTION private.control_center_message_key(text,text) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.record_control_center_issue(p_branch_id uuid,p_page text,p_action text,p_code text,p_message_key text DEFAULT 'UNAVAILABLE') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_user uuid:=auth.uid(); v_now timestamptz:=clock_timestamp(); v_bucket timestamptz:=date_trunc('minute',v_now);
 v_code text; v_message_key text; v_kind text; v_count integer;
BEGIN
 IF v_user IS NULL OR NOT EXISTS(SELECT 1 FROM public.users WHERE id=v_user AND is_active) THEN RETURN jsonb_build_object('success',false,'error','AUTH_REQUIRED'); END IF;
 IF NOT private.control_center_page_allowed(p_page) THEN RETURN jsonb_build_object('success',false,'error','PAGE_NOT_ALLOWED'); END IF;
 IF p_branch_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.branches WHERE id=p_branch_id AND is_active) OR NOT public.user_may_access_branch(p_branch_id) THEN RETURN jsonb_build_object('success',false,'error','BRANCH_MISMATCH'); END IF;
 IF p_action IS NULL OR p_action NOT IN ('toast_error','react_boundary','browser_error','unhandled_promise','pos_create_order','pos_update_order','pos_settlement_submit') THEN RETURN jsonb_build_object('success',false,'error','ACTION_NOT_ALLOWED'); END IF;
 v_code:=CASE WHEN p_code IN ('PERMISSION_DENIED','TARGET_OUT_OF_SCOPE','BRANCH_ACCESS_DENIED','AUTH_REQUIRED','ROLE_NOT_ASSIGNABLE','INVALID_PRODUCT_TYPE','EMAIL_REQUIRED','USERNAME_TAKEN','EMAIL_TAKEN','INSUFFICIENT_STOCK','INSUFFICIENT_RAW_MATERIAL_STOCK','INSUFFICIENT_UNIT_STOCK','INSUFFICIENT_PRODUCT_STOCK','BUSINESS_DAY_NOT_FINISHED','WAREHOUSE_REQUIRED','SUPPLIER_REQUIRED','TABLE_BUSY','ORDER_CLOSED','ORDER_NOT_FOUND','ORDER_NOT_EDITABLE','KITCHEN_STATION_NOT_CONFIGURED','TIMEOUT_ERROR','NETWORK_TIMEOUT','SQLSTATE_57014','CHUNK_LOAD_ERROR','PAYMENT_UNCONFIRMED','PRINT_API_CONTEXT_HTTP_502','ASSIGNMENT_SAVE_FAILED','CLIENT_EXCEPTION','UNKNOWN_ERROR') THEN p_code ELSE 'UNCLASSIFIED' END;
 v_kind:=CASE WHEN v_code IN ('PERMISSION_DENIED','TARGET_OUT_OF_SCOPE','BRANCH_ACCESS_DENIED','AUTH_REQUIRED','ROLE_NOT_ASSIGNABLE','INVALID_PRODUCT_TYPE','EMAIL_REQUIRED','USERNAME_TAKEN','EMAIL_TAKEN','INSUFFICIENT_STOCK','INSUFFICIENT_RAW_MATERIAL_STOCK','INSUFFICIENT_UNIT_STOCK','INSUFFICIENT_PRODUCT_STOCK','BUSINESS_DAY_NOT_FINISHED','WAREHOUSE_REQUIRED','SUPPLIER_REQUIRED','TABLE_BUSY','ORDER_CLOSED','ORDER_NOT_FOUND','ORDER_NOT_EDITABLE','KITCHEN_STATION_NOT_CONFIGURED') THEN 'expected' WHEN v_code IN ('TIMEOUT_ERROR','NETWORK_TIMEOUT','SQLSTATE_57014','CHUNK_LOAD_ERROR','PAYMENT_UNCONFIRMED','PRINT_API_CONTEXT_HTTP_502','ASSIGNMENT_SAVE_FAILED','CLIENT_EXCEPTION') THEN 'technical' ELSE 'unknown' END;
 v_message_key:=CASE WHEN p_action='toast_error' THEN private.control_center_message_key(v_code,p_message_key) ELSE 'UNAVAILABLE' END;
 -- Try-lock prevents concurrent tabs racing the per-actor limit, without
 -- holding up the UI. Never pass raw exception or message into storage.
 IF NOT pg_try_advisory_xact_lock(hashtextextended('control-center-issue:'||v_user::text,0)) THEN RETURN jsonb_build_object('success',false,'error','RATE_LIMITED'); END IF;
 SELECT coalesce(sum(occurrences),0)::int INTO v_count FROM private.control_center_issue_buckets WHERE user_id=v_user AND bucket=v_bucket;
 IF v_count>=20 THEN RETURN jsonb_build_object('success',false,'error','RATE_LIMITED'); END IF;
 INSERT INTO private.control_center_issue_buckets AS t(user_id,branch_id,page,action,code,message_key,kind,bucket,occurrences,last_seen)
 VALUES(v_user,p_branch_id,p_page,p_action,v_code,v_message_key,v_kind,v_bucket,1,v_now)
 ON CONFLICT(user_id,branch_id,page,action,code,message_key,bucket) DO UPDATE SET occurrences=t.occurrences+1,last_seen=excluded.last_seen;
 RETURN jsonb_build_object('success',true);
END $$;
REVOKE ALL ON FUNCTION public.record_control_center_issue(uuid,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_control_center_issue(uuid,text,text,text,text) TO authenticated;

-- This is a platform-owner view only; neither user IDs nor order IDs leave SQL.
CREATE FUNCTION public.get_control_center_snapshot() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_platform_admin() THEN RETURN jsonb_build_object('success',false,'error','PERMISSION_DENIED'); END IF;
 RETURN jsonb_build_object('success',true,'sampled_at',now(),'presence_window_seconds',90,'active_users',(
 SELECT count(DISTINCT p.user_id) FROM private.control_center_presence p JOIN public.users u ON u.id=p.user_id AND u.is_active JOIN public.branches b ON b.id=p.branch_id AND b.is_active WHERE p.last_seen>=now()-interval '90 seconds' AND (u.role='super_admin' OR EXISTS(SELECT 1 FROM private.assigned_user_branches(u.id) a WHERE a.branch_id=p.branch_id))
 ),'pages',coalesce((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.active_users DESC,q.page) FROM (SELECT p.page,count(DISTINCT p.user_id) active_users FROM private.control_center_presence p JOIN public.users u ON u.id=p.user_id AND u.is_active JOIN public.branches b ON b.id=p.branch_id AND b.is_active WHERE p.last_seen>=now()-interval '90 seconds' AND (u.role='super_admin' OR EXISTS(SELECT 1 FROM private.assigned_user_branches(u.id) a WHERE a.branch_id=p.branch_id)) GROUP BY p.page)q),'[]'::jsonb),'issues',coalesce((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.occurrences DESC) FROM (SELECT branch_id,page,action,code,kind,message_key,sum(occurrences)::int occurrences,count(DISTINCT user_id) affected_users,max(last_seen) latest_at FROM private.control_center_issue_buckets WHERE bucket>=date_trunc('minute',now()-interval '24 hours') GROUP BY 1,2,3,4,5,6 ORDER BY sum(occurrences) DESC LIMIT 100)q),'[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.get_control_center_snapshot() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.get_control_center_snapshot() TO authenticated;

-- Maintenance permission is service-role only. No scheduled production deletion
-- is installed by this candidate; approval and cadence are separate release gates.
CREATE FUNCTION private.prune_control_center_telemetry() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 DELETE FROM private.control_center_presence WHERE last_seen < now()-interval '48 hours';
 DELETE FROM private.control_center_issue_buckets WHERE bucket < now()-interval '7 days';
$$;
REVOKE ALL ON FUNCTION private.prune_control_center_telemetry() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.prune_control_center_telemetry() TO service_role;
