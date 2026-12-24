-- REVIEW CANDIDATE ONLY. Apply in isolated PostgreSQL transaction after knowledge/vault candidates.
-- The capability is unconfigured by default. A dedicated secret hash, never an
-- OAuth impersonation, is required in addition to each signed live user session.
CREATE TABLE private.premier_assistant_runtime_secret (
  id boolean PRIMARY KEY DEFAULT true CHECK(id),
  token_hash bytea NOT NULL CHECK(octet_length(token_hash)=32),
  enabled boolean NOT NULL DEFAULT false
);
ALTER TABLE private.premier_assistant_runtime_secret ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.premier_assistant_runtime_secret FROM PUBLIC,anon,authenticated,premier_mcp_agent,premier_mcp_reader;
CREATE FUNCTION private.premier_assistant_runtime_allowed(p_proof text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid:=auth.uid(); sid uuid;
BEGIN
 IF actor IS NULL OR auth.jwt()->>'role' IS DISTINCT FROM 'authenticated' OR auth.jwt()->>'client_id' IS NOT NULL OR
   p_proof IS NULL OR p_proof !~ '^[A-Za-z0-9_-]{43,128}$' THEN RETURN false; END IF;
 sid:=NULLIF(auth.jwt()->>'session_id','')::uuid;
 IF sid IS NULL OR NOT EXISTS(SELECT 1 FROM auth.sessions s WHERE s.id=sid AND s.user_id=actor AND (to_jsonb(s)->>'oauth_client_id') IS NULL)
    OR NOT EXISTS(SELECT 1 FROM public.users WHERE id=actor AND is_active) THEN RETURN false; END IF;
 PERFORM 1 FROM private.premier_assistant_runtime_secret WHERE id AND enabled AND token_hash=sha256(convert_to(p_proof,'UTF8')) FOR SHARE;
 RETURN FOUND;
EXCEPTION WHEN invalid_text_representation THEN RETURN false;
END $$;
REVOKE ALL ON FUNCTION private.premier_assistant_runtime_allowed(text) FROM PUBLIC,anon,authenticated,premier_mcp_agent,premier_mcp_reader;
ALTER TABLE private.premier_mcp_activity ADD COLUMN channel text NOT NULL DEFAULT 'mcp' CHECK(channel IN ('mcp','embedded'));
CREATE FUNCTION private.premier_assistant_business_call(p_tool text,p_branch_id uuid,p_args jsonb,p_operation_id uuid,p_web boolean,p_proof text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid := auth.uid(); client uuid; session_key uuid;
  profile public.users%ROWTYPE; branch public.branches%ROWTYPE;
  spec record; old private.premier_mcp_operations%ROWTYPE;
  result jsonb; data jsonb; h text;
  v_item jsonb; v_items jsonb := '[]'; v_product public.products%ROWTYPE;
  v_qty numeric; v_subtotal numeric := 0; v_due numeric; v_tax numeric; v_number text;
  v_shift uuid; v_warehouse uuid; v_expected_updated timestamptz; v_product_patch jsonb; v_expense_date date; v_expense_account uuid; v_treasury_account uuid; v_day jsonb; v_amount numeric; v_entity uuid; v_current numeric; v_category uuid; v_party uuid; v_customer uuid; v_customer_type text;
  v_party_field text; v_party_value jsonb; v_contact_fields constant text[] := ARRAY['name','name_en','phone','email','address','tax_number','notes'];
BEGIN
  IF p_web IS NULL THEN RETURN jsonb_build_object('success',false,'error','UNAUTHORIZED'); END IF;
  IF p_web THEN
    -- A server capability supplements, never replaces, the actual signed web session.
    IF private.premier_assistant_runtime_allowed(p_proof) IS NOT TRUE THEN
      RETURN jsonb_build_object('success',false,'error','UNAUTHORIZED');
    END IF;
    -- Reserved audit source, not a fabricated OAuth client/grant.
    client:='00000000-0000-4000-8000-000000000001'::uuid;
  ELSE
    BEGIN
      client := NULLIF(auth.jwt()->>'client_id','')::uuid;
      session_key := NULLIF(auth.jwt()->>'session_id','')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RETURN jsonb_build_object('success',false,'error','UNAUTHORIZED');
    END;
    IF actor IS NULL OR client IS NULL OR session_key IS NULL OR
      NOT EXISTS(SELECT 1 FROM auth.sessions s WHERE s.id=session_key AND s.user_id=actor AND to_jsonb(s)->>'oauth_client_id'=client::text) THEN
      RETURN jsonb_build_object('success',false,'error','UNAUTHORIZED');
    END IF;
    PERFORM 1 FROM private.premier_mcp_links WHERE actor_id=actor AND client_id=client AND enabled FOR SHARE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','UNAUTHORIZED'); END IF;
  END IF;
  SELECT * INTO profile FROM public.users WHERE id=actor AND is_active;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','UNAUTHORIZED'); END IF;
  IF jsonb_typeof(p_args) IS DISTINCT FROM 'object' OR length(p_args::text)>32000 THEN
    RETURN jsonb_build_object('success',false,'error','INVALID_REQUEST');
  END IF;
  IF p_tool='context' THEN
    RETURN jsonb_build_object('success',true,'role',profile.role,'advanced',profile.role='super_admin',
      'tools',COALESCE((SELECT jsonb_agg(m.tool ORDER BY m.tool) FROM private.premier_mcp_manifest() m
        WHERE (m.permission IS NOT NULL AND public.can_permission(m.permission))
           OR (m.tool='diagnose_branch' AND profile.role='super_admin') OR (m.tool='search_company_knowledge' AND NOT m.write_action)),'[]'::jsonb));
  END IF;
  IF p_tool='list_branches' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
      SELECT id,name FROM public.branches WHERE is_active AND public.user_may_access_branch(id)
      ORDER BY name,id LIMIT 20 OFFSET GREATEST(0,LEAST(10000,COALESCE((p_args->>'offset')::int,0)))
    ) x;
    INSERT INTO private.premier_mcp_activity(channel,actor_id,client_id,tool,outcome) VALUES(CASE WHEN p_web THEN 'embedded' ELSE 'mcp' END,actor,client,p_tool,'success');
    RETURN jsonb_build_object('success',true,'rows',data);
  END IF;
  -- Discover executable operations for the selected branch without trying
  -- writes. UI account permissions alone do not override a disabled module.
  IF p_tool='branch_capabilities' THEN
    SELECT * INTO branch FROM public.branches WHERE id=p_branch_id AND is_active;
    IF NOT FOUND OR public.user_may_access_branch(p_branch_id) IS NOT TRUE THEN
      RETURN jsonb_build_object('success',false,'error','BRANCH_NOT_ALLOWED');
    END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('tool',m.tool,'write',m.write_action) ORDER BY m.tool),'[]'::jsonb) INTO data
    FROM private.premier_mcp_manifest() m
    WHERE ((m.permission IS NOT NULL AND public.can_permission(m.permission)) OR (m.tool='diagnose_branch' AND profile.role='super_admin') OR (m.tool='search_company_knowledge' AND NOT m.write_action))
      AND (m.feature IS NULL OR EXISTS(SELECT 1 FROM public.get_organization_module_catalog(branch.organization_id) c WHERE c.feature_key=m.feature AND c.enabled));
    RETURN jsonb_build_object('success',true,'branch_id',p_branch_id,'tools',data);
  END IF;
  SELECT * INTO spec FROM private.premier_mcp_manifest() m WHERE m.tool=p_tool;
  IF NOT FOUND AND p_tool<>'operation_status' THEN RETURN jsonb_build_object('success',false,'error','UNKNOWN_TOOL'); END IF;
  SELECT * INTO branch FROM public.branches WHERE id=p_branch_id AND is_active;
  IF NOT FOUND OR public.user_may_access_branch(p_branch_id) IS NOT TRUE THEN
    RETURN jsonb_build_object('success',false,'error','BRANCH_NOT_ALLOWED');
  END IF;
  IF p_tool='operation_status' THEN
    SELECT * INTO old FROM private.premier_mcp_operations WHERE actor_id=actor AND operation_id=p_operation_id AND branch_id=p_branch_id;
    IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','OPERATION_NOT_RECORDED','instruction','Check again if the original request may still be running. Never use a fresh operation ID for the same action.'); END IF;
    SELECT * INTO spec FROM private.premier_mcp_manifest() m WHERE m.tool=old.tool;
    IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','UNKNOWN_TOOL'); END IF;
  END IF;
  IF spec.permission IS NULL THEN
    IF profile.role IS DISTINCT FROM 'super_admin' AND (p_tool='search_company_knowledge' AND spec.tool='search_company_knowledge' AND spec.write_action IS FALSE) IS NOT TRUE THEN RETURN jsonb_build_object('success',false,'error','NOT_ALLOWED'); END IF;
  ELSIF public.can_permission(spec.permission) IS NOT TRUE THEN
    RETURN jsonb_build_object('success',false,'error','NOT_ALLOWED');
  END IF;
  IF spec.feature IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.get_organization_module_catalog(branch.organization_id) c WHERE c.feature_key=spec.feature AND c.enabled
  ) THEN RETURN jsonb_build_object('success',false,'error','MODULE_UNAVAILABLE'); END IF;
  IF p_tool='operation_status' THEN RETURN old.result; END IF;
  IF spec.write_action THEN
    IF p_operation_id IS NULL THEN RETURN jsonb_build_object('success',false,'error','OPERATION_ID_REQUIRED'); END IF;
    h := md5(p_args::text);
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor::text||':'||p_operation_id::text,6194));
    SELECT * INTO old FROM private.premier_mcp_operations WHERE actor_id=actor AND operation_id=p_operation_id;
    IF FOUND THEN
      IF (old.branch_id,old.tool,old.request_hash) IS DISTINCT FROM (p_branch_id,p_tool,h) THEN
        RETURN jsonb_build_object('success',false,'error','OPERATION_MISMATCH');
      END IF;
      RETURN old.result || jsonb_build_object('replayed',true);
    END IF;
  END IF;
  -- Read only the already-recorded day and open shift. The UI's
  -- get_current_business_day can initialize state; tool discovery must not.
  IF p_tool='expense_context' THEN
    SELECT to_jsonb(d) INTO data FROM (SELECT business_date,started_at FROM public.business_day_state WHERE branch_id=p_branch_id) d;
    SELECT id INTO v_shift FROM public.shifts WHERE branch_id=p_branch_id AND status='open' ORDER BY opened_at DESC,id DESC LIMIT 1;
    INSERT INTO private.premier_mcp_activity(channel,actor_id,client_id,branch_id,tool,outcome) VALUES(CASE WHEN p_web THEN 'embedded' ELSE 'mcp' END,actor,client,p_branch_id,p_tool,'authorized');
    RETURN jsonb_build_object('success',true,'branch_id',p_branch_id,'business_day',data,'shift_id',v_shift,
      'categories',jsonb_build_array('rent','utilities','salaries','supplies','maintenance','marketing','transport','other'));
  END IF;
  IF NOT spec.write_action THEN
    INSERT INTO private.premier_mcp_activity(channel,actor_id,client_id,branch_id,tool,outcome)
      VALUES(CASE WHEN p_web THEN 'embedded' ELSE 'mcp' END,actor,client,p_branch_id,p_tool,'authorized');
    RETURN jsonb_build_object('success',true,'read_authorized',true);
  END IF;
  CASE p_tool
    WHEN 'open_shift' THEN
      IF p_args-'notes'<>'{}'::jsonb OR (p_args ? 'notes' AND
          (jsonb_typeof(p_args->'notes') IS DISTINCT FROM 'string'
           OR length(p_args->>'notes')>1000)) THEN
        RETURN jsonb_build_object('success',false,'error','INVALID_SHIFT_FIELDS');
      END IF;
      -- Same branch-shared shift RPC and advisory lock as the web UI.
      -- No caller-supplied opening balance, user, time or arbitrary state.
      result:=public.open_shift(p_branch_id,0,NULLIF(trim(p_args->>'notes'),''));
      IF result->>'success'='true' THEN
        v_shift:=(result->>'shift_id')::uuid;
        IF NOT EXISTS(SELECT 1 FROM public.shifts s WHERE s.id=v_shift AND s.branch_id=p_branch_id AND s.status='open') THEN
          RAISE EXCEPTION 'MCP_UNCONFIRMED_SHIFT';
        END IF;
        IF result->>'already_open'='false' THEN
          PERFORM public.log_audit_action(p_branch_id,'create','shifts',v_shift,jsonb_build_object('source','premier_mcp','operation_id',p_operation_id,'opening_amount',0));
        END IF;
      END IF;
    WHEN 'create_category','update_category','create_warehouse','update_warehouse' THEN
      -- These are the existing screen's editable descriptive fields only.
      -- Do not move a warehouse/category across branches, change a default,
      -- deactivate it or reassign kitchen routing through metadata updates.
      IF (p_args - (CASE WHEN p_tool LIKE '%category' THEN ARRAY['entity_id','name','name_en','description'] ELSE ARRAY['entity_id','name','address'] END)) <> '{}'::jsonb
         OR (p_tool LIKE 'create_%' AND (NOT (p_args ? 'name') OR p_args ? 'entity_id'))
         OR (p_tool LIKE 'update_%' AND (NOT (p_args ? 'entity_id') OR p_args-'entity_id'='{}'::jsonb)) THEN
        RETURN jsonb_build_object('success',false,'error','INVALID_MASTER_FIELDS');
      END IF;
      FOR v_party_field,v_party_value IN SELECT key,value FROM jsonb_each(p_args - 'entity_id') LOOP
        IF jsonb_typeof(v_party_value)<>'string' OR length(v_party_value #>> '{}')>(CASE WHEN v_party_field IN ('name','name_en') THEN 200 ELSE 500 END)
            OR (v_party_field='name' AND length(trim(v_party_value #>> '{}'))=0) THEN
          RETURN jsonb_build_object('success',false,'error','INVALID_MASTER_FIELDS');
        END IF;
      END LOOP;
      IF p_tool LIKE 'create_%' THEN
        PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_tool||':'||p_branch_id::text||':'||lower(trim(p_args->>'name')),0));
        IF p_tool='create_category' THEN
          IF EXISTS(SELECT 1 FROM public.categories c WHERE c.branch_id=p_branch_id AND lower(trim(c.name))=lower(trim(p_args->>'name'))) THEN
            RETURN jsonb_build_object('success',false,'error','CATEGORY_ALREADY_EXISTS');
          END IF;
          INSERT INTO public.categories(branch_id,name,name_en,description) VALUES(p_branch_id,trim(p_args->>'name'),NULLIF(trim(p_args->>'name_en'),''),NULLIF(trim(p_args->>'description'),''))
            RETURNING id INTO v_entity;
        ELSE
          IF EXISTS(SELECT 1 FROM public.warehouses w WHERE w.branch_id=p_branch_id AND lower(trim(w.name))=lower(trim(p_args->>'name'))) THEN
            RETURN jsonb_build_object('success',false,'error','WAREHOUSE_ALREADY_EXISTS');
          END IF;
          INSERT INTO public.warehouses(branch_id,name,address,is_active,is_default) VALUES(p_branch_id,trim(p_args->>'name'),NULLIF(trim(p_args->>'address'),''),true,false)
            RETURNING id INTO v_entity;
        END IF;
      ELSE
        v_entity:=(p_args->>'entity_id')::uuid;
        IF p_tool='update_category' THEN
          UPDATE public.categories c SET name=CASE WHEN p_args?'name' THEN trim(p_args->>'name') ELSE c.name END,
            name_en=CASE WHEN p_args?'name_en' THEN NULLIF(trim(p_args->>'name_en'),'') ELSE c.name_en END,
            description=CASE WHEN p_args?'description' THEN NULLIF(trim(p_args->>'description'),'') ELSE c.description END
            WHERE c.id=v_entity AND c.branch_id=p_branch_id RETURNING c.id INTO v_entity;
        ELSE
          UPDATE public.warehouses w SET name=CASE WHEN p_args?'name' THEN trim(p_args->>'name') ELSE w.name END,
            address=CASE WHEN p_args?'address' THEN NULLIF(trim(p_args->>'address'),'') ELSE w.address END
            WHERE w.id=v_entity AND w.branch_id=p_branch_id RETURNING w.id INTO v_entity;
        END IF;
        IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','MASTER_NOT_ALLOWED'); END IF;
      END IF;
      PERFORM public.log_audit_action(p_branch_id,CASE WHEN p_tool LIKE 'create_%' THEN 'create' ELSE 'update' END,
        CASE WHEN p_tool LIKE '%category' THEN 'categories' ELSE 'warehouses' END,v_entity,jsonb_build_object('source','premier_mcp','operation_id',p_operation_id));
      result:=jsonb_build_object('success',true,'entity_id',v_entity,CASE WHEN p_tool LIKE '%category' THEN 'category_id' ELSE 'warehouse_id' END,v_entity);
    WHEN 'post_expense' THEN
      -- Same open-shift, chart account, treasury and actual payment workflow as
      -- ExpensesPage. Do not mark guessed amounts or payment instruments paid.
      IF (p_args - ARRAY['shift_id','category','description','amount','payment_method','expense_account_id','treasury_account_id','expense_date','notes','different_date_confirmation']) <> '{}'::jsonb
        OR COALESCE(p_args->>'category','') NOT IN ('rent','utilities','salaries','supplies','maintenance','marketing','transport','other')
        OR COALESCE(p_args->>'payment_method','') NOT IN ('cash','card','transfer')
        OR jsonb_typeof(p_args->'amount') IS DISTINCT FROM 'number'
        OR (p_args->>'amount')::numeric NOT BETWEEN 0.01 AND 1000000000
        OR round((p_args->>'amount')::numeric,2) IS DISTINCT FROM (p_args->>'amount')::numeric
        OR COALESCE(p_args->>'expense_date','') !~ '^\d{4}-\d{2}-\d{2}$'
        OR length(COALESCE(p_args->>'description',''))>500 OR length(COALESCE(p_args->>'notes',''))>1000
        OR (p_args ? 'different_date_confirmation' AND p_args->>'different_date_confirmation' IS DISTINCT FROM 'confirmed') THEN
        RETURN jsonb_build_object('success',false,'error','INVALID_EXPENSE');
      END IF;
      v_shift:=(p_args->>'shift_id')::uuid; v_amount:=(p_args->>'amount')::numeric; v_expense_date:=(p_args->>'expense_date')::date;
      v_expense_account:=(p_args->>'expense_account_id')::uuid; v_treasury_account:=(p_args->>'treasury_account_id')::uuid;
      PERFORM 1 FROM public.shifts s WHERE s.id=v_shift AND s.branch_id=p_branch_id AND s.status='open';
      IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','NO_OPEN_SHIFT'); END IF;
      IF NOT EXISTS(SELECT 1 FROM public.chart_of_accounts a WHERE a.id=v_expense_account AND a.branch_id=p_branch_id AND a.account_type='expense' AND a.is_active)
        OR NOT EXISTS(SELECT 1 FROM public.treasury_accounts t WHERE t.id=v_treasury_account AND t.branch_id=p_branch_id AND t.is_active) THEN
        RETURN jsonb_build_object('success',false,'error','EXPENSE_ROUTING_NOT_ALLOWED');
      END IF;
      v_day:=public.get_current_business_day(p_branch_id);
      IF v_day->>'success' IS DISTINCT FROM 'true' OR NULLIF(v_day->>'business_date','') IS NULL THEN
        RETURN jsonb_build_object('success',false,'error','BUSINESS_DAY_UNAVAILABLE');
      END IF;
      IF NULLIF(v_day->>'shift_id','')::uuid IS DISTINCT FROM v_shift THEN RETURN jsonb_build_object('success',false,'error','SHIFT_CHANGED'); END IF;
      -- Rollover takes the business-day lock before shift rows. Preserve that
      -- ordering and recheck the open state under a row lock before posting.
      PERFORM 1 FROM public.shifts s WHERE s.id=v_shift AND s.branch_id=p_branch_id AND s.status='open' FOR UPDATE;
      IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','SHIFT_CHANGED'); END IF;
      IF v_expense_date IS DISTINCT FROM (v_day->>'business_date')::date AND p_args->>'different_date_confirmation' IS DISTINCT FROM 'confirmed' THEN
        RETURN jsonb_build_object('success',false,'error','EXPENSE_DATE_CONFIRMATION_REQUIRED','business_date',v_day->>'business_date');
      END IF;
      BEGIN
        result:=public.post_shift_expense('mcp:'||actor::text||':'||p_operation_id::text,p_branch_id,v_shift,p_args->>'category',
          NULLIF(trim(p_args->>'description'),''),v_amount,p_args->>'payment_method',v_expense_account,v_treasury_account,v_expense_date,NULLIF(trim(p_args->>'notes'),''));
        IF result->>'success' IS DISTINCT FROM 'true' OR result->>'expense_id' IS NULL OR result->>'journal_entry_id' IS NULL
          OR NOT EXISTS(SELECT 1 FROM public.expenses e WHERE e.id=(result->>'expense_id')::uuid AND e.branch_id=p_branch_id AND e.amount=v_amount AND e.status='posted'
            AND e.created_by=actor AND e.shift_id=v_shift AND e.account_id=v_expense_account AND e.treasury_account_id=v_treasury_account
            AND e.expense_date=v_expense_date AND e.category=p_args->>'category' AND e.payment_method=p_args->>'payment_method')
          OR NOT EXISTS(SELECT 1 FROM public.journal_entries j WHERE j.id=(result->>'journal_entry_id')::uuid AND j.branch_id=p_branch_id AND j.reference_id=(result->>'expense_id')::uuid) THEN
          RAISE SQLSTATE 'PZ002';
        END IF;
      EXCEPTION WHEN SQLSTATE 'PZ002' THEN
        result:=jsonb_build_object('success',false,'error',COALESCE(result->>'error','EXPENSE_NOT_POSTED'));
      END;
    WHEN 'adjust_stock' THEN
      -- Hold the exact inventory row through the canonical adjustment. A stale
      -- physical count must never overwrite a concurrent sale or transfer.
      IF (p_args - ARRAY['inventory_id','expected_quantity','new_quantity','reason']) <> '{}'::jsonb
        OR jsonb_typeof(p_args->'expected_quantity') IS DISTINCT FROM 'number'
        OR jsonb_typeof(p_args->'new_quantity') IS DISTINCT FROM 'number'
        OR (p_args->>'new_quantity')::numeric NOT BETWEEN 0 AND 1000000000
        OR round((p_args->>'new_quantity')::numeric,4) IS DISTINCT FROM (p_args->>'new_quantity')::numeric
        OR jsonb_typeof(p_args->'reason') IS DISTINCT FROM 'string'
        OR length(trim(p_args->>'reason')) NOT BETWEEN 1 AND 500 THEN
        RETURN jsonb_build_object('success',false,'error','INVALID_ADJUSTMENT');
      END IF;
      v_entity:=(p_args->>'inventory_id')::uuid;
      SELECT i.quantity INTO v_current FROM public.inventory i JOIN public.products p ON p.id=i.product_id AND p.branch_id=i.branch_id
        JOIN public.warehouses w ON w.id=i.warehouse_id AND w.branch_id=i.branch_id AND w.is_active
        WHERE i.id=v_entity AND i.branch_id=p_branch_id AND p.is_active AND p.product_type='ready' FOR UPDATE OF i;
      IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','INVENTORY_NOT_ALLOWED'); END IF;
      IF v_current IS DISTINCT FROM (p_args->>'expected_quantity')::numeric THEN
        RETURN jsonb_build_object('success',false,'error','STOCK_CHANGED','current_quantity',v_current);
      END IF;
      result:=public.adjust_stock(v_entity,(p_args->>'new_quantity')::numeric,trim(p_args->>'reason'));
      IF result->>'success'='true' THEN
        SELECT quantity INTO v_current FROM public.inventory WHERE id=v_entity AND branch_id=p_branch_id;
        IF v_current IS DISTINCT FROM (p_args->>'new_quantity')::numeric THEN RAISE EXCEPTION 'MCP_STOCK_RESULT_MISMATCH'; END IF;
        PERFORM public.log_audit_action(p_branch_id,'adjust','inventory',v_entity,jsonb_build_object('source','premier_mcp','operation_id',p_operation_id,'expected_quantity',(p_args->>'expected_quantity')::numeric,'new_quantity',v_current));
        result:=result||jsonb_build_object('quantity',v_current);
      ELSE
        result:=jsonb_build_object('success',false,'error',COALESCE(result->>'error','ADJUSTMENT_FAILED'));
      END IF;
    WHEN 'create_customer','update_customer','create_supplier','update_supplier' THEN
      -- Explicit fields only: neither balance, branch, classification, employee
      -- linkage, nor arbitrary columns can come from the assistant.
      IF (p_args - v_contact_fields - 'party_id') <> '{}'::jsonb
        OR (p_tool LIKE 'create_%' AND p_args ? 'party_id')
        OR (p_tool LIKE 'update_%' AND NOT (p_args ? 'party_id'))
        OR (p_tool LIKE 'update_%' AND (p_args - 'party_id') = '{}'::jsonb)
        OR (p_tool LIKE 'create_%' AND NOT (p_args ? 'name')) THEN
        RETURN jsonb_build_object('success',false,'error','INVALID_PARTY_FIELDS');
      END IF;
      FOR v_party_field,v_party_value IN SELECT key,value FROM jsonb_each(p_args - 'party_id') LOOP
        IF jsonb_typeof(v_party_value) <> 'string'
          OR length(v_party_value #>> '{}') > (CASE WHEN v_party_field='notes' THEN 1000 WHEN v_party_field='address' THEN 500 WHEN v_party_field='name' OR v_party_field='name_en' OR v_party_field='email' THEN 200 ELSE 100 END)
          OR (v_party_field='name' AND length(trim(v_party_value #>> '{}'))=0) THEN
          RETURN jsonb_build_object('success',false,'error','INVALID_PARTY_FIELDS');
        END IF;
      END LOOP;
      IF p_tool LIKE 'create_%' THEN
        -- Serialize matching MCP creates (the operation-id lock already
        -- guarantees repeat of one request). Do not merge customer records.
        PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_tool||':'||p_branch_id::text||':'||lower(trim(p_args->>'name')),0));
        IF p_tool='create_customer' THEN
          IF EXISTS(SELECT 1 FROM public.customers c WHERE c.branch_id=p_branch_id AND lower(trim(c.name))=lower(trim(p_args->>'name'))
              AND COALESCE(trim(c.phone),'')=COALESCE(trim(p_args->>'phone'),'')
              AND lower(COALESCE(trim(c.email),''))=lower(COALESCE(trim(p_args->>'email'),''))) THEN
            RETURN jsonb_build_object('success',false,'error','PARTY_ALREADY_EXISTS','instruction','Find the existing customer; never create a duplicate.');
          END IF;
          INSERT INTO public.customers(branch_id,name,name_en,phone,email,address,tax_number,notes,balance)
            VALUES(p_branch_id,trim(p_args->>'name'),NULLIF(trim(p_args->>'name_en'),''),NULLIF(trim(p_args->>'phone'),''),NULLIF(trim(p_args->>'email'),''),NULLIF(trim(p_args->>'address'),''),NULLIF(trim(p_args->>'tax_number'),''),NULLIF(trim(p_args->>'notes'),''),0)
            RETURNING id INTO v_party;
        ELSE
          IF EXISTS(SELECT 1 FROM public.suppliers s WHERE s.branch_id=p_branch_id AND lower(trim(s.name))=lower(trim(p_args->>'name'))
              AND COALESCE(trim(s.phone),'')=COALESCE(trim(p_args->>'phone'),'')
              AND lower(COALESCE(trim(s.email),''))=lower(COALESCE(trim(p_args->>'email'),''))) THEN
            RETURN jsonb_build_object('success',false,'error','PARTY_ALREADY_EXISTS','instruction','Find the existing supplier; never create a duplicate.');
          END IF;
          INSERT INTO public.suppliers(branch_id,name,name_en,phone,email,address,tax_number,notes,balance)
            VALUES(p_branch_id,trim(p_args->>'name'),NULLIF(trim(p_args->>'name_en'),''),NULLIF(trim(p_args->>'phone'),''),NULLIF(trim(p_args->>'email'),''),NULLIF(trim(p_args->>'address'),''),NULLIF(trim(p_args->>'tax_number'),''),NULLIF(trim(p_args->>'notes'),''),0)
            RETURNING id INTO v_party;
        END IF;
      ELSE
        v_party := (p_args->>'party_id')::uuid;
        IF p_tool='update_customer' THEN
          UPDATE public.customers c SET
            name=CASE WHEN p_args ? 'name' THEN trim(p_args->>'name') ELSE c.name END,
            name_en=CASE WHEN p_args ? 'name_en' THEN NULLIF(trim(p_args->>'name_en'),'') ELSE c.name_en END,
            phone=CASE WHEN p_args ? 'phone' THEN NULLIF(trim(p_args->>'phone'),'') ELSE c.phone END,
            email=CASE WHEN p_args ? 'email' THEN NULLIF(trim(p_args->>'email'),'') ELSE c.email END,
            address=CASE WHEN p_args ? 'address' THEN NULLIF(trim(p_args->>'address'),'') ELSE c.address END,
            tax_number=CASE WHEN p_args ? 'tax_number' THEN NULLIF(trim(p_args->>'tax_number'),'') ELSE c.tax_number END,
            notes=CASE WHEN p_args ? 'notes' THEN NULLIF(trim(p_args->>'notes'),'') ELSE c.notes END
          WHERE c.id=v_party AND c.branch_id=p_branch_id AND c.customer_type='customer'
          RETURNING c.id INTO v_party;
        ELSE
          UPDATE public.suppliers s SET
            name=CASE WHEN p_args ? 'name' THEN trim(p_args->>'name') ELSE s.name END,
            name_en=CASE WHEN p_args ? 'name_en' THEN NULLIF(trim(p_args->>'name_en'),'') ELSE s.name_en END,
            phone=CASE WHEN p_args ? 'phone' THEN NULLIF(trim(p_args->>'phone'),'') ELSE s.phone END,
            email=CASE WHEN p_args ? 'email' THEN NULLIF(trim(p_args->>'email'),'') ELSE s.email END,
            address=CASE WHEN p_args ? 'address' THEN NULLIF(trim(p_args->>'address'),'') ELSE s.address END,
            tax_number=CASE WHEN p_args ? 'tax_number' THEN NULLIF(trim(p_args->>'tax_number'),'') ELSE s.tax_number END,
            notes=CASE WHEN p_args ? 'notes' THEN NULLIF(trim(p_args->>'notes'),'') ELSE s.notes END
          WHERE s.id=v_party AND s.branch_id=p_branch_id
          RETURNING s.id INTO v_party;
        END IF;
        IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','PARTY_NOT_ALLOWED'); END IF;
      END IF;
      PERFORM public.log_audit_action(p_branch_id,CASE WHEN p_tool LIKE 'create_%' THEN 'create' ELSE 'update' END,
        CASE WHEN p_tool LIKE '%customer' THEN 'customers' ELSE 'suppliers' END,v_party,
        jsonb_build_object('source','premier_mcp','operation_id',p_operation_id));
      result := jsonb_build_object('success',true,'party_id',v_party,
        CASE WHEN p_tool LIKE '%customer' THEN 'customer_id' ELSE 'supplier_id' END,v_party);
    WHEN 'update_ready_product','remove_product' THEN
      v_entity:=(p_args->>'product_id')::uuid;
      v_expected_updated:=(p_args->>'expected_updated_at')::timestamptz;
      IF v_entity IS NULL OR v_expected_updated IS NULL THEN
        RETURN jsonb_build_object('success',false,'error','PRODUCT_REVISION_REQUIRED');
      END IF;
      SELECT * INTO v_product FROM public.products p WHERE p.id=v_entity AND p.branch_id=p_branch_id FOR UPDATE;
      IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','PRODUCT_NOT_ALLOWED'); END IF;
      IF v_product.updated_at IS DISTINCT FROM v_expected_updated THEN
        RETURN jsonb_build_object('success',false,'error','PRODUCT_CHANGED','current_updated_at',v_product.updated_at);
      END IF;
      IF p_tool='remove_product' THEN
        IF (p_args-ARRAY['product_id','expected_updated_at','removal_confirmation'])<>'{}'::jsonb
           OR p_args->>'removal_confirmation' IS DISTINCT FROM 'confirmed' THEN
          RETURN jsonb_build_object('success',false,'error','PRODUCT_REMOVAL_CONFIRMATION_REQUIRED');
        END IF;
        BEGIN
          result:=public.delete_or_archive_product(v_entity,p_branch_id);
          IF result->>'success' IS DISTINCT FROM 'true' OR (result->>'product_id')::uuid IS DISTINCT FROM v_entity
            OR COALESCE(result->>'action','') NOT IN ('archived','deleted')
            OR (result->>'action'='deleted' AND EXISTS(SELECT 1 FROM public.products WHERE id=v_entity))
            OR (result->>'action'='archived' AND NOT EXISTS(SELECT 1 FROM public.products WHERE id=v_entity AND branch_id=p_branch_id AND NOT is_active)) THEN
            RAISE SQLSTATE 'PZ002';
          END IF;
          PERFORM public.log_audit_action(p_branch_id,CASE WHEN result->>'action'='deleted' THEN 'delete' ELSE 'update' END,'products',v_entity,jsonb_build_object('source','premier_mcp','operation_id',p_operation_id,'action',result->>'action'));
        EXCEPTION WHEN SQLSTATE 'PZ002' THEN
          result:=jsonb_build_object('success',false,'error',COALESCE(result->>'error','PRODUCT_NOT_REMOVED'));
        END;
      ELSE
        -- Do not call the composition RPC for a manufactured/linked product
        -- with partial metadata; those require the full composition contract.
        IF v_product.product_type IS DISTINCT FROM 'ready' OR NOT v_product.is_active
           OR EXISTS(SELECT 1 FROM public.recipes WHERE product_id=v_entity AND is_active)
           OR EXISTS(SELECT 1 FROM public.product_components WHERE product_id=v_entity)
           OR EXISTS(SELECT 1 FROM public.product_unit_links WHERE product_id=v_entity) THEN
          RETURN jsonb_build_object('success',false,'error','PRODUCT_COMPOSITION_EDIT_REQUIRED');
        END IF;
        IF (p_args-ARRAY['product_id','expected_updated_at','name','name_en','sku','barcode','category_id','description','sale_price','wholesale_price'])<>'{}'::jsonb
          OR (p_args-ARRAY['product_id','expected_updated_at'])='{}'::jsonb THEN
          RETURN jsonb_build_object('success',false,'error','INVALID_PRODUCT_FIELDS');
        END IF;
        v_product_patch:=p_args-ARRAY['product_id','expected_updated_at'];
        FOR v_party_field,v_party_value IN SELECT key,value FROM jsonb_each(v_product_patch) LOOP
          IF v_party_field IN ('sale_price','wholesale_price') THEN
            IF jsonb_typeof(v_party_value)<>'number' OR (v_party_value #>> '{}')::numeric NOT BETWEEN 0 AND 1000000000
              OR round((v_party_value #>> '{}')::numeric,2) IS DISTINCT FROM (v_party_value #>> '{}')::numeric THEN
              RETURN jsonb_build_object('success',false,'error','INVALID_PRODUCT_PRICE');
            END IF;
          ELSIF jsonb_typeof(v_party_value)<>'string' OR length(v_party_value #>> '{}')>(CASE WHEN v_party_field='description' THEN 500 WHEN v_party_field IN ('name','name_en') THEN 200 ELSE 100 END)
            OR (v_party_field IN ('name','sku','category_id') AND length(trim(v_party_value #>> '{}'))=0) THEN
            RETURN jsonb_build_object('success',false,'error','INVALID_PRODUCT_FIELDS');
          ELSE
            v_product_patch:=jsonb_set(v_product_patch,ARRAY[v_party_field],CASE WHEN v_party_field IN ('name','sku','category_id') THEN to_jsonb(trim(v_party_value #>> '{}')) ELSE COALESCE(to_jsonb(NULLIF(trim(v_party_value #>> '{}'),'')),'null'::jsonb) END);
          END IF;
        END LOOP;
        IF v_product_patch?'category_id' AND NOT EXISTS(SELECT 1 FROM public.categories c WHERE c.id=(v_product_patch->>'category_id')::uuid AND c.branch_id=p_branch_id) THEN
          RETURN jsonb_build_object('success',false,'error','CATEGORY_NOT_ALLOWED');
        END IF;
        IF v_product_patch?'sku' THEN
          PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('mcp-sku:'||p_branch_id::text||':'||lower(v_product_patch->>'sku'),0));
          IF EXISTS(SELECT 1 FROM public.products p WHERE p.branch_id=p_branch_id AND p.id<>v_entity AND lower(p.sku)=lower(v_product_patch->>'sku')) THEN
            RETURN jsonb_build_object('success',false,'error','SKU_EXISTS');
          END IF;
        END IF;
        IF v_product_patch?'barcode' AND v_product_patch->>'barcode' IS NOT NULL THEN
          PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('mcp-barcode:'||p_branch_id::text||':'||(v_product_patch->>'barcode'),0));
          IF EXISTS(SELECT 1 FROM public.products p WHERE p.branch_id=p_branch_id AND p.id<>v_entity AND p.barcode=v_product_patch->>'barcode') THEN
            RETURN jsonb_build_object('success',false,'error','BARCODE_EXISTS');
          END IF;
        END IF;
        BEGIN
          result:=public.edit_product_operational_composition(v_entity,p_branch_id,NULL,NULL,v_product_patch,NULL,NULL,NULL,NULL,NULL);
          IF result->>'success' IS DISTINCT FROM 'true' OR (result->>'product_id')::uuid IS DISTINCT FROM v_entity THEN RAISE SQLSTATE 'PZ002'; END IF;
          SELECT * INTO v_product FROM public.products p WHERE p.id=v_entity AND p.branch_id=p_branch_id;
          IF NOT FOUND OR v_product.product_type IS DISTINCT FROM 'ready' THEN RAISE SQLSTATE 'PZ002'; END IF;
          PERFORM public.log_audit_action(p_branch_id,'update','products',v_entity,jsonb_build_object('source','premier_mcp','operation_id',p_operation_id));
          result:=result||jsonb_build_object('updated_at',v_product.updated_at);
        EXCEPTION WHEN SQLSTATE 'PZ002' THEN
          result:=jsonb_build_object('success',false,'error',COALESCE(result->>'error','PRODUCT_NOT_SAVED'));
        END;
      END IF;
    WHEN 'create_product' THEN
      IF length(COALESCE(p_args->>'name','')) NOT BETWEEN 1 AND 200 OR
        length(COALESCE(p_args->>'sku','')) NOT BETWEEN 1 AND 100 OR
        COALESCE((p_args->>'sale_price')::numeric,-1)<0 OR
        COALESCE((p_args->>'cost_price')::numeric,0)<0 THEN
        RETURN jsonb_build_object('success',false,'error','INVALID_PRODUCT');
      END IF;
      PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('mcp-sku:'||p_branch_id::text||':'||lower(trim(p_args->>'sku')),0));
      IF EXISTS(SELECT 1 FROM public.products WHERE branch_id=p_branch_id AND lower(sku)=lower(trim(p_args->>'sku'))) THEN
        RETURN jsonb_build_object('success',false,'error','SKU_EXISTS');
      END IF;
      v_category:=(p_args->>'category_id')::uuid;
      IF v_category IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.categories c WHERE c.id=v_category AND c.branch_id=p_branch_id) THEN
        RETURN jsonb_build_object('success',false,'error','CATEGORY_NOT_ALLOWED');
      END IF;
      BEGIN
        result := public.create_product(p_name=>p_args->>'name',p_branch_id=>p_branch_id,p_category_id=>v_category,
          p_sku=>trim(p_args->>'sku'),p_barcode=>p_args->>'barcode',
          p_sale_price=>(p_args->>'sale_price')::numeric,p_cost_price=>COALESCE((p_args->>'cost_price')::numeric,0));
        IF result->>'success' IS DISTINCT FROM 'true' THEN RAISE SQLSTATE 'PZ002'; END IF;
      EXCEPTION WHEN SQLSTATE 'PZ002' THEN
        result := jsonb_build_object('success',false,'error',COALESCE(result->>'error','PRODUCT_NOT_CREATED'));
      END;
    WHEN 'create_sale' THEN
      -- The same employee-only credit policy as POS; a named customer must
      -- belong to the selected branch. No arbitrary price, tax, discount or
      -- order settlement is introduced by this extension.
      -- An existing shift and canonical stock/financial logic are mandatory.
      v_shift := (p_args->>'shift_id')::uuid; v_warehouse := (p_args->>'warehouse_id')::uuid;
      IF COALESCE(p_args->>'payment_method','') NOT IN ('cash','card','credit') THEN
        RETURN jsonb_build_object('success',false,'error','PAYMENT_METHOD_NOT_SUPPORTED');
      END IF;
      v_customer := (p_args->>'customer_id')::uuid;
      IF v_customer IS NOT NULL THEN
        IF public.can_permission('customers.view') IS NOT TRUE THEN RETURN jsonb_build_object('success',false,'error','NOT_ALLOWED'); END IF;
        SELECT c.customer_type INTO v_customer_type FROM public.customers c
          WHERE c.id=v_customer AND c.branch_id=p_branch_id FOR SHARE;
        IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','CUSTOMER_NOT_ALLOWED'); END IF;
      END IF;
      IF p_args->>'payment_method'='credit' AND v_customer_type IS DISTINCT FROM 'employee' THEN
        RETURN jsonb_build_object('success',false,'error','CREDIT_EMPLOYEE_ONLY');
      END IF;
      PERFORM 1 FROM public.shifts WHERE id=v_shift AND branch_id=p_branch_id AND status='open' AND (cashier_id=actor OR profile.role='super_admin') FOR SHARE;
      IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','NO_OPEN_SHIFT'); END IF;
      IF NOT EXISTS(SELECT 1 FROM public.warehouses WHERE id=v_warehouse AND branch_id=p_branch_id AND is_active) THEN
        RETURN jsonb_build_object('success',false,'error','WAREHOUSE_NOT_ALLOWED'); END IF;
      IF jsonb_typeof(p_args->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(p_args->'items') NOT BETWEEN 1 AND 50 THEN
        RETURN jsonb_build_object('success',false,'error','INVALID_ITEMS'); END IF;
      FOR v_item IN SELECT value FROM jsonb_array_elements(p_args->'items') LOOP
        v_qty := (v_item->>'quantity')::numeric;
        SELECT * INTO v_product FROM public.products WHERE id=(v_item->>'product_id')::uuid AND branch_id=p_branch_id AND is_active AND product_type='ready' FOR SHARE;
        IF NOT FOUND OR v_qty IS NULL OR v_qty<=0 OR v_qty>100000 THEN
          RETURN jsonb_build_object('success',false,'error','INVALID_PRODUCT_OR_QUANTITY'); END IF;
        IF EXISTS(SELECT 1 FROM public.categories c WHERE c.id=v_product.category_id AND c.kitchen_station_id IS NOT NULL) THEN
          RETURN jsonb_build_object('success',false,'error','KITCHEN_ORDER_REQUIRED');
        END IF;
        v_subtotal := v_subtotal+round(v_qty*v_product.sale_price,2);
        v_items := v_items||jsonb_build_array(jsonb_build_object('product_id',v_product.id,'unit_name','piece',
          'quantity',v_qty,'unit_price',v_product.sale_price,'total',round(v_qty*v_product.sale_price,2),
          'discount_amount',0,'bonus_quantity',0));
      END LOOP;
      SELECT CASE WHEN tax_enabled THEN round(v_subtotal*tax_rate/100,2) ELSE 0 END INTO v_tax FROM public._effective_branch_tax(p_branch_id);
      v_tax := COALESCE(v_tax,0); v_due := v_subtotal+v_tax;
      IF (p_args->>'expected_total')::numeric IS DISTINCT FROM v_due OR v_due<=0 THEN
        RETURN jsonb_build_object('success',false,'error','TOTAL_MISMATCH','current_total',v_due);
      END IF;
      BEGIN
        data := public.next_sale_document_number('sale'); v_number := data->>'number';
        IF v_number IS NULL THEN RAISE SQLSTATE 'PZ002'; END IF;
        result := public.process_sale_idempotent(p_client_operation_key=>'mcp:'||p_operation_id::text,
          p_invoice_number=>v_number,p_branch_id=>p_branch_id,p_shift_id=>v_shift,p_warehouse_id=>v_warehouse,
          p_customer_id=>v_customer,p_salesperson_id=>actor,p_subtotal=>v_subtotal,p_discount_amount=>0,
          p_discount_type=>'amount',p_tax_amount=>v_tax,p_bonus_amount=>0,p_total=>v_due,
          p_paid_amount=>CASE WHEN p_args->>'payment_method'='credit' THEN 0 ELSE v_due END,p_payment_method=>p_args->>'payment_method',p_status=>'completed',
          p_items=>v_items,p_order_type=>'takeaway',p_table_id=>NULL,p_order_id=>NULL,p_guest_count=>NULL);
        IF result->>'success' IS DISTINCT FROM 'true' OR result->>'sale_id' IS NULL THEN RAISE SQLSTATE 'PZ002'; END IF;
      EXCEPTION WHEN SQLSTATE 'PZ002' THEN
        result := jsonb_build_object('success',false,'error',COALESCE(result->>'error','SALE_NOT_POSTED'));
      END;
    WHEN 'create_purchase' THEN
      v_warehouse := (p_args->>'warehouse_id')::uuid;
      IF NOT EXISTS(SELECT 1 FROM public.warehouses WHERE id=v_warehouse AND branch_id=p_branch_id AND is_active)
        OR NOT EXISTS(SELECT 1 FROM public.suppliers WHERE id=(p_args->>'supplier_id')::uuid AND branch_id=p_branch_id) THEN
        RETURN jsonb_build_object('success',false,'error','PURCHASE_SCOPE_INVALID');
      END IF;
      IF jsonb_typeof(p_args->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(p_args->'items') NOT BETWEEN 1 AND 50
        OR COALESCE(p_args->>'payment_method','') NOT IN ('cash','credit') THEN
        RETURN jsonb_build_object('success',false,'error','INVALID_PURCHASE_ITEMS_OR_METHOD'); END IF;
      FOR v_item IN SELECT value FROM jsonb_array_elements(p_args->'items') LOOP
        v_qty := (v_item->>'quantity')::numeric;
        SELECT * INTO v_product FROM public.products WHERE id=(v_item->>'product_id')::uuid AND branch_id=p_branch_id AND is_active AND product_type='ready' FOR SHARE;
        IF NOT FOUND OR v_qty IS NULL OR v_qty<=0 OR v_qty>100000 OR
            COALESCE((v_item->>'unit_cost')::numeric,-1)<0 THEN
          RETURN jsonb_build_object('success',false,'error','INVALID_PRODUCT_OR_QUANTITY'); END IF;
        v_subtotal := v_subtotal+round(v_qty*(v_item->>'unit_cost')::numeric,2);
        v_items := v_items||jsonb_build_array(jsonb_build_object('product_id',v_product.id,'unit_name','piece',
          'quantity',v_qty,'unit_cost',(v_item->>'unit_cost')::numeric));
      END LOOP;
      v_tax := COALESCE((p_args->>'tax_amount')::numeric,0);
      v_due := v_subtotal+v_tax;
      IF v_tax<0 OR (p_args->>'expected_total')::numeric IS DISTINCT FROM v_due OR v_due<=0 THEN
        RETURN jsonb_build_object('success',false,'error','TOTAL_MISMATCH','current_total',v_due); END IF;
      data := public.next_purchase_document_number('purchase'); v_number := data->>'number';
      IF v_number IS NULL THEN RETURN jsonb_build_object('success',false,'error','NUMBER_UNAVAILABLE'); END IF;
      result := public.guard_purchase_save(p_operation_id,actor,p_branch_id,v_number,'submit',
        jsonb_build_object('supplier_id',p_args->>'supplier_id','warehouse_id',v_warehouse,
          'subtotal',v_subtotal,'discount_amount',0,'tax_amount',v_tax,'total',v_due,
          'paid_amount',CASE WHEN p_args->>'payment_method'='cash' THEN v_due ELSE 0 END,
          'payment_method',p_args->>'payment_method','items',v_items,'notes',NULL));
      result := result||jsonb_build_object('success',result->>'status'='posted');
    WHEN 'receive_customer_payment','pay_supplier' THEN
      result := public.guard_accounting_payment(p_operation_id,actor,p_branch_id,
        CASE WHEN p_tool='receive_customer_payment' THEN 'ar' ELSE 'ap' END,
        (p_args->>'party_id')::uuid,'submit',jsonb_build_object('amount',(p_args->>'amount')::numeric,
          'method',p_args->>'method','account_id',p_args->>'account_id','invoice_id',p_args->>'invoice_id','notes',NULL));
      result := result||jsonb_build_object('success',result->>'status'='posted');
  END CASE;
  IF result IS NULL THEN RAISE EXCEPTION 'MCP_UNCONFIRMED_RESULT'; END IF;
  IF spec.write_action THEN
    INSERT INTO private.premier_mcp_operations(actor_id,operation_id,branch_id,tool,request_hash,result)
      VALUES(actor,p_operation_id,p_branch_id,p_tool,h,result);
  END IF;
  INSERT INTO private.premier_mcp_activity(channel,actor_id,client_id,branch_id,tool,operation_id,outcome)
    VALUES(CASE WHEN p_web THEN 'embedded' ELSE 'mcp' END,actor,client,p_branch_id,p_tool,p_operation_id,CASE WHEN result->>'success'='true' THEN 'success' ELSE 'rejected' END);
  RETURN result;
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR datetime_field_overflow OR invalid_datetime_format THEN
  RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS');
END $$;




REVOKE ALL ON FUNCTION private.premier_assistant_business_call(text,uuid,jsonb,uuid,boolean,text) FROM PUBLIC,anon,authenticated,premier_mcp_agent,premier_mcp_reader;
CREATE OR REPLACE FUNCTION public.premier_mcp_call(p_tool text,p_branch_id uuid DEFAULT NULL,p_args jsonb DEFAULT '{}'::jsonb,p_operation_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT private.premier_assistant_business_call(p_tool,p_branch_id,p_args,p_operation_id,false,NULL)
$$;
CREATE FUNCTION public.premier_web_assistant_call(p_tool text,p_branch_id uuid,p_args jsonb,p_operation_id uuid,p_proof text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT private.premier_assistant_business_call(p_tool,p_branch_id,p_args,p_operation_id,true,p_proof)
$$;
REVOKE ALL ON FUNCTION public.premier_web_assistant_call(text,uuid,jsonb,uuid,text) FROM PUBLIC,anon,authenticated,premier_mcp_agent;
GRANT EXECUTE ON FUNCTION public.premier_web_assistant_call(text,uuid,jsonb,uuid,text) TO authenticated,premier_mcp_reader;
CREATE FUNCTION private.premier_assistant_business_query(p_tool text,p_branch_id uuid,p_args jsonb,p_web boolean,p_proof text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET row_security=on AS $$
DECLARE gate jsonb; data jsonb; skip_rows integer; v_search text;
BEGIN
  IF p_tool NOT IN ('list_categories','get_sale','list_products','get_product','list_stock','list_warehouses','list_sales','list_purchases','list_customers',
      'list_suppliers','list_shifts','list_expenses','list_expense_accounts','list_expense_treasuries','list_expense_routes','financial_report','diagnose_branch','search_company_knowledge') THEN
    RETURN jsonb_build_object('success',false,'error','UNKNOWN_TOOL');
  END IF;
  IF p_web IS TRUE THEN
    gate:=public.premier_web_assistant_call(p_tool,p_branch_id,p_args,NULL,p_proof);
  ELSIF p_web IS FALSE THEN
    gate:=public.premier_mcp_call(p_tool,p_branch_id,p_args,NULL);
  ELSE RETURN jsonb_build_object('success',false,'error','UNAUTHORIZED'); END IF;
  IF gate->>'read_authorized' IS DISTINCT FROM 'true' THEN RETURN gate; END IF;
  skip_rows := GREATEST(0,LEAST(10000,COALESCE((p_args->>'offset')::int,0)));
  v_search := LEFT(COALESCE(p_args->>'search',''),100);
  -- Explicit branch predicates and projected fields. Never enumerate sensitive
  -- account metadata or credentials. Bound each list to 20 rows.
  CASE p_tool
    WHEN 'search_company_knowledge' THEN
      RETURN private.premier_company_knowledge_search(p_branch_id,p_args);
    WHEN 'list_categories' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT id,name,name_en,description FROM public.categories WHERE branch_id=p_branch_id
        AND (v_search='' OR strpos(lower(name),lower(v_search))>0)
        ORDER BY name,id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'get_sale' THEN
      SELECT to_jsonb(s) INTO data FROM (SELECT id,invoice_number,customer_id,subtotal,tax_amount,discount_amount,total,paid_amount,payment_method,status,created_at
        FROM public.sales WHERE id=(p_args->>'sale_id')::uuid AND branch_id=p_branch_id AND NOT is_archived) s;
      IF data IS NULL THEN RETURN jsonb_build_object('success',false,'error','SALE_NOT_FOUND'); END IF;
      data:=jsonb_build_object('invoice',data,'items',COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM (
        SELECT l.id,l.product_id,l.product_name_snapshot,l.quantity,l.unit_name,l.unit_price,l.discount_amount,l.total FROM public.sale_items l JOIN public.sales s ON s.id=l.sale_id
        WHERE l.sale_id=(p_args->>'sale_id')::uuid AND s.branch_id=p_branch_id AND NOT s.is_archived ORDER BY l.id LIMIT 20 OFFSET skip_rows
      ) x),'[]'::jsonb),'offset',skip_rows);
    WHEN 'get_product' THEN
      SELECT to_jsonb(x) INTO data FROM (SELECT id,name,name_en,sku,barcode,category_id,description,sale_price,wholesale_price,product_type,is_active,updated_at
        FROM public.products WHERE id=(p_args->>'product_id')::uuid AND branch_id=p_branch_id) x;
      IF data IS NULL THEN RETURN jsonb_build_object('success',false,'error','PRODUCT_NOT_FOUND'); END IF;
    WHEN 'list_products' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT id,name,sku,barcode,sale_price,product_type,updated_at FROM public.products
        WHERE branch_id=p_branch_id AND is_active AND
          (v_search='' OR strpos(lower(name),lower(v_search))>0 OR sku=v_search OR barcode=v_search)
        ORDER BY name,id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_stock' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT i.id inventory_id,i.product_id,p.name,i.warehouse_id,w.name warehouse,i.quantity
        FROM public.inventory i JOIN public.products p ON p.id=i.product_id
        JOIN public.warehouses w ON w.id=i.warehouse_id
        WHERE w.branch_id=p_branch_id AND p.branch_id=p_branch_id
        ORDER BY p.name,i.id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_warehouses' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT id,name,is_active FROM public.warehouses WHERE branch_id=p_branch_id ORDER BY name,id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_sales' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT id,invoice_number,customer_id,total,paid_amount,payment_method,status,created_at FROM public.sales
        WHERE branch_id=p_branch_id AND NOT is_archived ORDER BY created_at DESC,id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_purchases' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT id,invoice_number,total,paid_amount,payment_method,status,created_at FROM public.purchases
        WHERE branch_id=p_branch_id ORDER BY created_at DESC,id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_customers' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT id,name,customer_type FROM public.customers WHERE branch_id=p_branch_id AND (v_search='' OR strpos(lower(name),lower(v_search))>0) ORDER BY name,id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_suppliers' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT id,name FROM public.suppliers WHERE branch_id=p_branch_id AND (v_search='' OR strpos(lower(name),lower(v_search))>0) ORDER BY name,id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_shifts' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT id,status,opened_at FROM public.shifts WHERE branch_id=p_branch_id ORDER BY opened_at DESC,id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_expense_accounts' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT id,code,name,name_en FROM public.chart_of_accounts WHERE branch_id=p_branch_id AND account_type='expense' AND is_active
        ORDER BY code,id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_expense_treasuries' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT id,account_name,account_type FROM public.treasury_accounts WHERE branch_id=p_branch_id AND is_active
        ORDER BY account_type,id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_expense_routes' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT category,expense_account_id,treasury_account_id,payment_method FROM public.get_expense_routing_rules(p_branch_id)
        WHERE is_active ORDER BY category LIMIT 20 OFFSET skip_rows) x;
    WHEN 'list_expenses' THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]') INTO data FROM (
        SELECT id,amount,category,description,expense_date,payment_method,status,created_at,created_by,shift_id,account_id,treasury_account_id FROM public.expenses WHERE branch_id=p_branch_id ORDER BY created_at DESC,id LIMIT 20 OFFSET skip_rows) x;
    WHEN 'financial_report' THEN
      IF (p_args->>'from') IS NULL OR (p_args->>'to') IS NULL OR
         (p_args->>'to')::timestamptz < (p_args->>'from')::timestamptz OR
         (p_args->>'to')::timestamptz-(p_args->>'from')::timestamptz > interval '31 days' THEN
        RETURN jsonb_build_object('success',false,'error','INVALID_REPORT_PERIOD');
      END IF;
      data := public.get_financial_reconciliation_report(p_branch_id,(p_args->>'from')::timestamptz,(p_args->>'to')::timestamptz);
    WHEN 'diagnose_branch' THEN
      data := jsonb_build_object('ok',true,
        'open_shifts',(SELECT count(*) FROM public.shifts WHERE branch_id=p_branch_id AND status='open'),
        'negative_stock_rows',(SELECT count(*) FROM public.inventory i JOIN public.warehouses w ON w.id=i.warehouse_id WHERE w.branch_id=p_branch_id AND i.quantity<0),
        'active_products',(SELECT count(*) FROM public.products WHERE branch_id=p_branch_id AND is_active),
        'recent_sales',(SELECT count(*) FROM public.sales WHERE branch_id=p_branch_id AND created_at>=now()-interval '1 day'));
    ELSE RETURN jsonb_build_object('success',false,'error','UNKNOWN_TOOL');
  END CASE;
  RETURN jsonb_build_object('success',true,'data',data);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR datetime_field_overflow OR invalid_datetime_format THEN
  RETURN jsonb_build_object('success',false,'error','INVALID_ARGUMENTS');
END $$;






REVOKE ALL ON FUNCTION private.premier_assistant_business_query(text,uuid,jsonb,boolean,text) FROM PUBLIC,anon,authenticated,premier_mcp_agent;
GRANT CREATE ON SCHEMA private TO premier_mcp_reader;
ALTER FUNCTION private.premier_assistant_business_query(text,uuid,jsonb,boolean,text) OWNER TO premier_mcp_reader;
REVOKE CREATE ON SCHEMA private FROM premier_mcp_reader;
CREATE OR REPLACE FUNCTION public.premier_mcp_query(p_tool text,p_branch_id uuid,p_args jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' SET row_security=on AS $$
 SELECT private.premier_assistant_business_query(p_tool,p_branch_id,p_args,false,NULL)
$$;
CREATE FUNCTION public.premier_web_assistant_query(p_tool text,p_branch_id uuid,p_args jsonb,p_proof text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' SET row_security=on AS $$
 SELECT private.premier_assistant_business_query(p_tool,p_branch_id,p_args,true,p_proof)
$$;
GRANT CREATE ON SCHEMA public TO premier_mcp_reader;
ALTER FUNCTION public.premier_web_assistant_query(text,uuid,jsonb,text) OWNER TO premier_mcp_reader;
REVOKE CREATE ON SCHEMA public FROM premier_mcp_reader;
REVOKE ALL ON FUNCTION public.premier_web_assistant_query(text,uuid,jsonb,text) FROM PUBLIC,anon,authenticated,premier_mcp_agent;
GRANT EXECUTE ON FUNCTION public.premier_web_assistant_query(text,uuid,jsonb,text) TO authenticated;
DO $$ BEGIN
 IF has_function_privilege('premier_mcp_agent','public.premier_web_assistant_call(text,uuid,jsonb,uuid,text)','EXECUTE')
 OR has_function_privilege('premier_mcp_agent','public.premier_web_assistant_query(text,uuid,jsonb,text)','EXECUTE')
 OR has_function_privilege('authenticated','private.premier_assistant_business_call(text,uuid,jsonb,uuid,boolean,text)','EXECUTE')
 OR has_function_privilege('authenticated','private.premier_assistant_business_query(text,uuid,jsonb,boolean,text)','EXECUTE')
 OR has_table_privilege('authenticated','private.premier_assistant_runtime_secret','SELECT,INSERT,UPDATE,DELETE')
 THEN RAISE EXCEPTION 'EMBEDDED_GATEWAY_BOUNDARY_CHANGED'; END IF;
END $$;
