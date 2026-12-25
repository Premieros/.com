-- CI-ONLY: employee delegation preview proof. Not a canonical migration.
-- No employee credentials, auth session, JWT or arbitrary RPC passthrough.
-- Do not apply to production; the full account-switch gateway is not built.
DO $$
BEGIN
  IF to_regprocedure('auth.is_ci_stub()') IS NULL THEN
    RAISE EXCEPTION 'EMPLOYEE_PREVIEW_LAB_REQUIRES_DISPOSABLE_CI_AUTH';
  END IF;
  IF auth.is_ci_stub() IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'EMPLOYEE_PREVIEW_LAB_REQUIRES_DISPOSABLE_CI_AUTH';
  END IF;
END $$;

CREATE TABLE private.employee_preview_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL,
  actor_session_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  request_id uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  ended_at timestamptz,
  end_reason text CHECK(end_reason IN ('returned','expired','authorization_changed')),
  UNIQUE(actor_id,actor_session_id,request_id),
  CHECK(expires_at > started_at),
  CHECK((ended_at IS NULL) = (end_reason IS NULL))
);
CREATE UNIQUE INDEX employee_preview_one_active_per_browser_session
  ON private.employee_preview_sessions(actor_id,actor_session_id)
  WHERE ended_at IS NULL;
CREATE TABLE private.employee_preview_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  preview_id uuid NOT NULL REFERENCES private.employee_preview_sessions(id),
  actor_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  event_kind text NOT NULL CHECK(event_kind IN ('began','returned','expired','authorization_changed','catalog_read','stock_read')),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  row_count integer CHECK(row_count >= 0)
);
CREATE UNIQUE INDEX employee_preview_lifecycle_event_once
  ON private.employee_preview_events(preview_id,event_kind)
  WHERE event_kind NOT IN ('catalog_read','stock_read');
ALTER TABLE private.employee_preview_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.employee_preview_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.employee_preview_sessions,private.employee_preview_events FROM PUBLIC,anon,authenticated,service_role;

-- Limit target to active branch-scoped roles with an active home branch in
-- the active selected organization. Explicit cross-tenant grants do not count.
CREATE FUNCTION private.employee_preview_candidates(p_branch_id uuid)
RETURNS TABLE(employee_id uuid,full_name text,role_name text,permissions jsonb)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT u.id,u.full_name,u.role,r.permissions
  FROM public.users u
  JOIN public.roles r ON r.role=u.role AND r.is_active AND r.scope='branch'
  JOIN public.branches home ON home.id=u.branch_id AND home.is_active
  JOIN public.branches b ON b.id=p_branch_id AND b.is_active AND b.organization_id=home.organization_id
  JOIN public.organizations org ON org.id=b.organization_id AND org.is_active
  WHERE u.is_active AND u.role NOT IN ('super_admin','owner')
    AND (u.branch_id=b.id OR EXISTS(SELECT 1 FROM public.user_branch_access a
      WHERE a.user_id=u.id AND a.branch_id=b.id));
$$;
REVOKE ALL ON FUNCTION private.employee_preview_candidates(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.employee_preview_log(p_preview private.employee_preview_sessions,p_kind text,p_row_count integer DEFAULT NULL)
RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
  INSERT INTO private.employee_preview_events(preview_id,actor_id,employee_id,branch_id,event_kind,row_count)
  VALUES(p_preview.id,p_preview.actor_id,p_preview.employee_id,p_preview.branch_id,p_kind,p_row_count)
  ON CONFLICT DO NOTHING;
$$;
REVOKE ALL ON FUNCTION private.employee_preview_log(private.employee_preview_sessions,text,integer) FROM PUBLIC,anon,authenticated,service_role;

-- Separate, non-assumable, non-owner reader inherits the ordinary employee
-- table policies. It cannot bypass RLS and has no direct browser/API grant.
-- Function-local modern and legacy PostgREST claim settings and CI-only
-- app.* settings are scoped for this one operation; no token is issued.
-- Never change auth.uid(), JWT signing, global RLS or hosted Auth.
CREATE ROLE premier_employee_preview_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOBYPASSRLS;
GRANT premier_employee_preview_reader TO postgres;
GRANT authenticated TO premier_employee_preview_reader;
GRANT USAGE ON SCHEMA auth,public,private TO premier_employee_preview_reader;

CREATE FUNCTION private.employee_preview_read_catalog(p_employee_id uuid,p_branch_id uuid,p_offset integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path='' SET row_security=on
SET "request.jwt.claims"='{}' SET "request.jwt.claim"='{}'
SET "request.jwt.claim.sub"='' SET "request.jwt.claim.role"=''
SET "app.user_id"='' SET "app.jwt"='{}' AS $$
DECLARE v_claims text:=jsonb_build_object('sub',p_employee_id,'role','authenticated')::text;
  rows jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims',v_claims,true);
  PERFORM set_config('request.jwt.claim',v_claims,true);
  PERFORM set_config('request.jwt.claim.sub',p_employee_id::text,true);
  PERFORM set_config('request.jwt.claim.role','authenticated',true);
  PERFORM set_config('app.user_id',p_employee_id::text,true);
  PERFORM set_config('app.jwt',v_claims,true);
  IF auth.uid() IS DISTINCT FROM p_employee_id OR public.is_pos_admin() OR
     public.can_permission('products.view') IS DISTINCT FROM true OR
     public.user_may_access_branch(p_branch_id) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'DELEGATED_READ_BOUNDARY_REJECTED';
  END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(t)),'[]') INTO rows FROM (
    SELECT id,name,sku,barcode,sale_price,image_position_x,image_position_y,image_zoom,(image_url IS NOT NULL) AS has_image FROM public.products
    WHERE branch_id=p_branch_id AND is_active ORDER BY name,id LIMIT 20 OFFSET p_offset
  ) t;
  RETURN rows;
END $$;
REVOKE ALL ON FUNCTION private.employee_preview_read_catalog(uuid,uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT CREATE ON SCHEMA private TO premier_employee_preview_reader;
ALTER FUNCTION private.employee_preview_read_catalog(uuid,uuid,integer) OWNER TO premier_employee_preview_reader;
REVOKE CREATE ON SCHEMA private FROM premier_employee_preview_reader;
GRANT EXECUTE ON FUNCTION private.employee_preview_read_catalog(uuid,uuid,integer) TO postgres;

CREATE FUNCTION private.employee_preview_read_stock(p_employee_id uuid,p_branch_id uuid,p_offset integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path='' SET row_security=on
SET "request.jwt.claims"='{}' SET "request.jwt.claim"='{}'
SET "request.jwt.claim.sub"='' SET "request.jwt.claim.role"=''
SET "app.user_id"='' SET "app.jwt"='{}' AS $$
DECLARE v_claims text:=jsonb_build_object('sub',p_employee_id,'role','authenticated')::text;
  rows jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims',v_claims,true);
  PERFORM set_config('request.jwt.claim',v_claims,true);
  PERFORM set_config('request.jwt.claim.sub',p_employee_id::text,true);
  PERFORM set_config('request.jwt.claim.role','authenticated',true);
  PERFORM set_config('app.user_id',p_employee_id::text,true);
  PERFORM set_config('app.jwt',v_claims,true);
  IF auth.uid() IS DISTINCT FROM p_employee_id OR public.is_pos_admin() OR
     public.can_permission('inventory.view') IS DISTINCT FROM true OR
     public.user_may_access_branch(p_branch_id) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'DELEGATED_READ_BOUNDARY_REJECTED';
  END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(t)),'[]') INTO rows FROM (
    SELECT v.item_type,v.item_id,v.item_name,v.branch_id,v.warehouse_id,w.name AS warehouse_name,
           v.quantity,v.unit_cost,v.sale_price,v.cost_source,v.current_stock_value
    FROM public.v_current_stock_position v
    JOIN public.warehouses w ON w.id=v.warehouse_id AND w.branch_id=v.branch_id
    WHERE v.branch_id=p_branch_id ORDER BY v.item_type,v.item_id,v.warehouse_id LIMIT 20 OFFSET p_offset
  ) t;
  RETURN rows;
END $$;
REVOKE ALL ON FUNCTION private.employee_preview_read_stock(uuid,uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT CREATE ON SCHEMA private TO premier_employee_preview_reader;
ALTER FUNCTION private.employee_preview_read_stock(uuid,uuid,integer) OWNER TO premier_employee_preview_reader;
REVOKE CREATE ON SCHEMA private FROM premier_employee_preview_reader;
GRANT EXECUTE ON FUNCTION private.employee_preview_read_stock(uuid,uuid,integer) TO postgres;

-- Fixed read-only operations. The browser remains authenticated as the actual
-- super admin; ordinary application APIs are NOT delegated. No token issued.
CREATE FUNCTION public.premier_employee_preview(
  p_action text,p_branch_id uuid DEFAULT NULL,p_employee_id uuid DEFAULT NULL,
  p_preview_id uuid DEFAULT NULL,p_request_id uuid DEFAULT NULL,
  p_offset integer DEFAULT 0
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_session uuid;
  v_jwt jsonb := auth.jwt();
  v_preview private.employee_preview_sessions%ROWTYPE;
  v_target record;
  v_rows jsonb;
  v_org uuid;
BEGIN
  BEGIN
    v_session := NULLIF(v_jwt->>'session_id','')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN jsonb_build_object('success',false,'error','AUTH_SESSION_INVALID');
  END;
  IF v_actor IS NULL OR v_session IS NULL OR
     v_jwt->>'role' IS DISTINCT FROM 'authenticated' OR
     v_jwt->>'sub' IS DISTINCT FROM v_actor::text OR
     NULLIF(v_jwt->>'client_id','') IS NOT NULL THEN
    RETURN jsonb_build_object('success',false,'error','AUTH_SESSION_INVALID');
  END IF;
  PERFORM 1 FROM auth.sessions s WHERE s.id=v_session AND s.user_id=v_actor
    AND NULLIF(to_jsonb(s)->>'oauth_client_id','') IS NULL FOR SHARE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success',false,'error','AUTH_SESSION_INVALID');
  END IF;
  PERFORM 1 FROM public.users u WHERE u.id=v_actor AND u.is_active AND u.role='super_admin' FOR SHARE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success',false,'error','SUPER_ADMIN_ONLY');
  END IF;
  IF p_action NOT IN ('list','begin','context','catalog','stock','end') OR p_action IS NULL OR
     p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 10000 THEN
    RETURN jsonb_build_object('success',false,'error','INVALID_REQUEST');
  END IF;
  IF p_action='list' THEN
    IF NOT EXISTS(SELECT 1 FROM public.branches b JOIN public.organizations org ON org.id=b.organization_id
      WHERE b.id=p_branch_id AND b.is_active AND org.is_active) THEN
      RETURN jsonb_build_object('success',false,'error','BRANCH_NOT_ALLOWED');
    END IF;
    SELECT COALESCE(jsonb_agg(to_jsonb(t)),'[]') INTO v_rows FROM (
      SELECT c.employee_id,c.full_name,c.role_name FROM private.employee_preview_candidates(p_branch_id) c
      ORDER BY c.full_name NULLS LAST,c.employee_id LIMIT 20 OFFSET p_offset
    ) t;
    RETURN jsonb_build_object('success',true,'mode','read_only_permission_preview','branch_id',p_branch_id,'rows',v_rows);
  END IF;

  -- Lock the actor/browser session: begin, revoke and reads cannot race each
  -- other. No duplicate active preview or nested switch.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('employee-preview:'||v_actor::text||':'||v_session::text,0));
  IF p_action='begin' THEN
    IF p_branch_id IS NULL OR p_employee_id IS NULL OR p_request_id IS NULL OR p_preview_id IS NOT NULL THEN
      RETURN jsonb_build_object('success',false,'error','INVALID_REQUEST');
    END IF;
    SELECT * INTO v_preview FROM private.employee_preview_sessions WHERE actor_id=v_actor
      AND actor_session_id=v_session AND request_id=p_request_id FOR UPDATE;
    IF FOUND THEN
      IF (v_preview.employee_id,v_preview.branch_id) IS DISTINCT FROM (p_employee_id,p_branch_id) THEN
        RETURN jsonb_build_object('success',false,'error','REQUEST_MISMATCH');
      END IF;
      IF v_preview.ended_at IS NOT NULL OR v_preview.expires_at<=clock_timestamp() THEN
        RETURN jsonb_build_object('success',false,'error','PREVIEW_CLOSED');
      END IF;
      IF NOT EXISTS(SELECT 1 FROM private.employee_preview_candidates(p_branch_id) c WHERE c.employee_id=p_employee_id) THEN
        UPDATE private.employee_preview_sessions SET ended_at=clock_timestamp(),end_reason='authorization_changed'
        WHERE id=v_preview.id RETURNING * INTO v_preview;
        PERFORM private.employee_preview_log(v_preview,'authorization_changed');
        RETURN jsonb_build_object('success',false,'error','EMPLOYEE_NOT_ALLOWED');
      END IF;
      RETURN jsonb_build_object('success',true,'mode','read_only_permission_preview','preview_id',v_preview.id,
        'branch_id',v_preview.branch_id,'employee_id',v_preview.employee_id,'actor_id',v_actor,'expires_at',v_preview.expires_at,'replayed',true);
    END IF;
    FOR v_preview IN UPDATE private.employee_preview_sessions SET ended_at=clock_timestamp(),end_reason='expired'
      WHERE actor_id=v_actor AND actor_session_id=v_session AND ended_at IS NULL AND expires_at<=clock_timestamp()
      RETURNING * LOOP
      PERFORM private.employee_preview_log(v_preview,'expired');
    END LOOP;
    IF EXISTS(SELECT 1 FROM private.employee_preview_sessions WHERE actor_id=v_actor
        AND actor_session_id=v_session AND ended_at IS NULL) THEN
      RETURN jsonb_build_object('success',false,'error','RETURN_FROM_ACTIVE_PREVIEW_FIRST');
    END IF;
    IF NOT EXISTS(SELECT 1 FROM private.employee_preview_candidates(p_branch_id) c WHERE c.employee_id=p_employee_id) THEN
      RETURN jsonb_build_object('success',false,'error','EMPLOYEE_NOT_ALLOWED');
    END IF;
    INSERT INTO private.employee_preview_sessions(actor_id,actor_session_id,employee_id,branch_id,request_id,expires_at)
    VALUES(v_actor,v_session,p_employee_id,p_branch_id,p_request_id,clock_timestamp()+interval '10 minutes')
    RETURNING * INTO v_preview;
    PERFORM private.employee_preview_log(v_preview,'began');
    RETURN jsonb_build_object('success',true,'mode','read_only_permission_preview','preview_id',v_preview.id,
      'branch_id',v_preview.branch_id,'employee_id',v_preview.employee_id,'actor_id',v_actor,'expires_at',v_preview.expires_at,'replayed',false);
  END IF;

  -- If begin committed but its response was lost, return can close it by
  -- the stable begin request id, never issuing a replacement preview.
  IF p_action='end' AND p_preview_id IS NULL AND p_request_id IS NOT NULL THEN
    SELECT * INTO v_preview FROM private.employee_preview_sessions
    WHERE request_id=p_request_id AND actor_id=v_actor AND actor_session_id=v_session FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('success',true,'mode','read_only_permission_preview','not_started',true);
    END IF;
  ELSE
    SELECT * INTO v_preview FROM private.employee_preview_sessions
    WHERE id=p_preview_id AND actor_id=v_actor AND actor_session_id=v_session FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('success',false,'error','PREVIEW_NOT_FOUND');
    END IF;
  END IF;
  IF p_branch_id IS DISTINCT FROM v_preview.branch_id OR
     (p_employee_id IS NOT NULL AND p_employee_id IS DISTINCT FROM v_preview.employee_id) THEN
    RETURN jsonb_build_object('success',false,'error','PREVIEW_SCOPE_MISMATCH');
  END IF;
  IF p_action='end' THEN
    IF v_preview.ended_at IS NOT NULL THEN
      RETURN jsonb_build_object('success',true,'replayed',true,'mode','read_only_permission_preview');
    END IF;
    UPDATE private.employee_preview_sessions SET ended_at=clock_timestamp(),end_reason='returned'
    WHERE id=v_preview.id RETURNING * INTO v_preview;
    PERFORM private.employee_preview_log(v_preview,'returned');
    RETURN jsonb_build_object('success',true,'replayed',false,'mode','read_only_permission_preview');
  END IF;
  IF v_preview.ended_at IS NOT NULL THEN
    RETURN jsonb_build_object('success',false,'error','PREVIEW_CLOSED');
  END IF;
  IF v_preview.expires_at<=clock_timestamp() THEN
    UPDATE private.employee_preview_sessions SET ended_at=clock_timestamp(),end_reason='expired'
    WHERE id=v_preview.id RETURNING * INTO v_preview;
    PERFORM private.employee_preview_log(v_preview,'expired');
    RETURN jsonb_build_object('success',false,'error','PREVIEW_EXPIRED');
  END IF;
  SELECT c.* INTO v_target FROM private.employee_preview_candidates(v_preview.branch_id) c
    WHERE c.employee_id=v_preview.employee_id;
  IF NOT FOUND THEN
    UPDATE private.employee_preview_sessions SET ended_at=clock_timestamp(),end_reason='authorization_changed'
    WHERE id=v_preview.id RETURNING * INTO v_preview;
    PERFORM private.employee_preview_log(v_preview,'authorization_changed');
    RETURN jsonb_build_object('success',false,'error','EMPLOYEE_NOT_ALLOWED');
  END IF;
  IF p_action='context' THEN
    SELECT organization_id INTO v_org FROM public.branches WHERE id=v_preview.branch_id AND is_active;
    RETURN jsonb_build_object('success',true,'mode','read_only_permission_preview','preview_id',v_preview.id,
      'actor_id',v_actor,'employee_id',v_preview.employee_id,'branch_id',v_preview.branch_id,
      'full_name',v_target.full_name,'role',v_target.role_name,'permissions',v_target.permissions,'expires_at',v_preview.expires_at,
      'catalog_allowed',COALESCE(v_target.permissions,'[]'::jsonb) ? 'products.view'
        AND v_org IS NOT NULL AND EXISTS(SELECT 1 FROM public.get_organization_module_catalog(v_org) c
          WHERE c.feature_key='catalog' AND c.enabled),
      'stock_allowed',COALESCE(v_target.permissions,'[]'::jsonb) ? 'inventory.view'
        AND v_org IS NOT NULL AND EXISTS(SELECT 1 FROM public.get_organization_module_catalog(v_org) c WHERE c.feature_key='inventory' AND c.enabled));
  END IF;

  IF p_action='stock' THEN
    IF NOT COALESCE(v_target.permissions,'[]'::jsonb) ? 'inventory.view' THEN
      RETURN jsonb_build_object('success',false,'error','EMPLOYEE_PERMISSION_REQUIRED');
    END IF;
    SELECT organization_id INTO v_org FROM public.branches WHERE id=v_preview.branch_id AND is_active;
    IF v_org IS NULL OR NOT EXISTS(SELECT 1 FROM public.get_organization_module_catalog(v_org) c WHERE c.feature_key='inventory' AND c.enabled) THEN
      RETURN jsonb_build_object('success',false,'error','MODULE_UNAVAILABLE');
    END IF;
    v_rows:=private.employee_preview_read_stock(v_preview.employee_id,v_preview.branch_id,p_offset);
    IF auth.uid() IS DISTINCT FROM v_actor OR auth.jwt() IS DISTINCT FROM v_jwt THEN
      RAISE EXCEPTION 'DELEGATED_READ_ACTOR_NOT_RESTORED';
    END IF;
    PERFORM private.employee_preview_log(v_preview,'stock_read',jsonb_array_length(v_rows));
    RETURN jsonb_build_object('success',true,'mode','read_only_permission_preview','branch_id',v_preview.branch_id,'rows',v_rows);
  END IF;

  -- One intentionally narrow operational read. No SQL/RPC supplied by caller;
  -- actor's admin bypass is not used for employee permission evaluation.
  -- The reader has ordinary employee RLS and the explicit immutable branch predicate.
  IF NOT COALESCE(v_target.permissions,'[]'::jsonb) ? 'products.view' THEN
    RETURN jsonb_build_object('success',false,'error','EMPLOYEE_PERMISSION_REQUIRED');
  END IF;
  SELECT organization_id INTO v_org FROM public.branches WHERE id=v_preview.branch_id AND is_active;
  IF v_org IS NULL OR NOT EXISTS(SELECT 1 FROM public.get_organization_module_catalog(v_org) c
      WHERE c.feature_key='catalog' AND c.enabled) THEN
    RETURN jsonb_build_object('success',false,'error','MODULE_UNAVAILABLE');
  END IF;
  v_rows:=private.employee_preview_read_catalog(v_preview.employee_id,v_preview.branch_id,p_offset);
  IF auth.uid() IS DISTINCT FROM v_actor OR auth.jwt() IS DISTINCT FROM v_jwt THEN
    RAISE EXCEPTION 'DELEGATED_READ_ACTOR_NOT_RESTORED';
  END IF;
  PERFORM private.employee_preview_log(v_preview,'catalog_read',jsonb_array_length(v_rows));
  RETURN jsonb_build_object('success',true,'mode','read_only_permission_preview','branch_id',v_preview.branch_id,'rows',v_rows);
END;
$$;
REVOKE ALL ON FUNCTION public.premier_employee_preview(text,uuid,uuid,uuid,uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.premier_employee_preview(text,uuid,uuid,uuid,uuid,integer) TO authenticated;
