-- CI-only second experiment. Never install in production.
-- One real, nonfinancial action using the existing product image presentation
-- fields and canonical RLS. No prices, stock, identities or orders are writable.
DO $$ BEGIN
  IF to_regprocedure('auth.is_ci_stub()') IS NULL THEN
    RAISE EXCEPTION 'EMPLOYEE_ACTION_REQUIRES_DISPOSABLE_CI_AUTH';
  END IF;
  IF auth.is_ci_stub() IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'EMPLOYEE_ACTION_REQUIRES_DISPOSABLE_CI_AUTH';
  END IF;
END $$;

CREATE TABLE private.employee_preview_image_actions(
  preview_id uuid NOT NULL REFERENCES private.employee_preview_sessions(id),
  request_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  product_id uuid NOT NULL,
  before_view jsonb NOT NULL,
  after_view jsonb NOT NULL,
  executed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(preview_id,request_id)
);
ALTER TABLE private.employee_preview_image_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.employee_preview_image_actions FROM PUBLIC,anon,authenticated,service_role;

-- Function-local GUC SET clauses restore original request settings automatically
-- when this executor exits or throws. The modern PostgREST claim object and
-- historical singular claim settings are both scoped; app.* is CI fixture only.
-- An effective employee identity is never issued as a JWT or bearer token.
CREATE FUNCTION private.employee_preview_adjust_image(
 p_employee uuid,p_branch uuid,p_product uuid,
 p_before_x smallint,p_before_y smallint,p_before_zoom numeric,
 p_after_x smallint,p_after_y smallint,p_after_zoom numeric
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path='' SET row_security=on
SET "request.jwt.claims"='{}' SET "request.jwt.claim"='{}'
SET "request.jwt.claim.sub"='' SET "request.jwt.claim.role"=''
SET "app.user_id"='' SET "app.jwt"='{}'
AS $$
DECLARE v_claims text:=jsonb_build_object('sub',p_employee,'role','authenticated')::text;
  v_count integer;
BEGIN
  PERFORM set_config('request.jwt.claims',v_claims,true);
  PERFORM set_config('request.jwt.claim',v_claims,true);
  PERFORM set_config('request.jwt.claim.sub',p_employee::text,true);
  PERFORM set_config('request.jwt.claim.role','authenticated',true);
  PERFORM set_config('app.user_id',p_employee::text,true);
  PERFORM set_config('app.jwt',v_claims,true);
  IF auth.uid() IS DISTINCT FROM p_employee OR public.is_pos_admin() OR
      public.can_permission('products.view') IS DISTINCT FROM true OR
      public.can_permission('products.edit') IS DISTINCT FROM true OR
      public.user_may_access_branch(p_branch) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'DELEGATED_IMAGE_BOUNDARY_REJECTED';
  END IF;
  UPDATE public.products SET image_position_x=p_after_x,image_position_y=p_after_y,image_zoom=p_after_zoom
  WHERE id=p_product AND branch_id=p_branch AND is_active AND image_url IS NOT NULL
    AND image_position_x=p_before_x AND image_position_y=p_before_y AND image_zoom=p_before_zoom;
  GET DIAGNOSTICS v_count=ROW_COUNT;
  RETURN v_count=1;
END $$;
REVOKE ALL ON FUNCTION private.employee_preview_adjust_image(uuid,uuid,uuid,smallint,smallint,numeric,smallint,smallint,numeric) FROM PUBLIC,anon,authenticated,service_role;
GRANT CREATE ON SCHEMA private TO premier_employee_preview_reader;
ALTER FUNCTION private.employee_preview_adjust_image(uuid,uuid,uuid,smallint,smallint,numeric,smallint,smallint,numeric) OWNER TO premier_employee_preview_reader;
REVOKE CREATE ON SCHEMA private FROM premier_employee_preview_reader;
GRANT EXECUTE ON FUNCTION private.employee_preview_adjust_image(uuid,uuid,uuid,smallint,smallint,numeric,smallint,smallint,numeric) TO postgres;

-- Dedicated action, not a generic command gateway. Same immutable branch
-- and actual administrator session as the preview. Replays return the original
-- receipt; no new update, and no stale-version overwrite.
CREATE FUNCTION public.premier_employee_preview_adjust_image(
 p_preview_id uuid,p_branch_id uuid,p_request_id uuid,p_product_id uuid,
 p_before_x smallint,p_before_y smallint,p_before_zoom numeric,
 p_after_x smallint,p_after_y smallint,p_after_zoom numeric
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_actor uuid:=auth.uid(); v_jwt jsonb:=auth.jwt();
  v_context jsonb; v_preview private.employee_preview_sessions%ROWTYPE;
  v_before jsonb; v_after jsonb; v_prior private.employee_preview_image_actions%ROWTYPE;
  v_ok boolean;
BEGIN
  IF v_jwt->>'aud' IS DISTINCT FROM 'authenticated' OR
     COALESCE(v_jwt->>'exp','') !~ '^[0-9]{1,12}$' OR
     (CASE WHEN COALESCE(v_jwt->>'exp','') ~ '^[0-9]{1,12}$' THEN (v_jwt->>'exp')::numeric<=extract(epoch from clock_timestamp()) ELSE true END) THEN
    RETURN jsonb_build_object('success',false,'error','AUTH_SESSION_INVALID');
  END IF;
  IF p_preview_id IS NULL OR p_branch_id IS NULL OR p_request_id IS NULL OR p_product_id IS NULL OR
     p_before_x IS NULL OR p_before_y IS NULL OR p_before_zoom IS NULL OR
     p_after_x IS NULL OR p_after_y IS NULL OR p_after_zoom IS NULL OR
     p_before_x NOT BETWEEN -50 AND 50 OR p_before_y NOT BETWEEN -50 AND 50 OR p_before_zoom NOT BETWEEN 0.5 AND 2.5 OR
     p_after_x NOT BETWEEN -50 AND 50 OR p_after_y NOT BETWEEN -50 AND 50 OR p_after_zoom NOT BETWEEN 0.5 AND 2.5 OR
     p_before_zoom<>round(p_before_zoom,2) OR p_after_zoom<>round(p_after_zoom,2) THEN
    RETURN jsonb_build_object('success',false,'error','INVALID_REQUEST');
  END IF;
  -- Existing context verifies current actor session, employee and selected
  -- branch, locks preview, and handles expiry/revocation in the transaction.
  v_context:=public.premier_employee_preview('context',p_branch_id,NULL,p_preview_id,NULL,0);
  IF v_context->>'success' IS DISTINCT FROM 'true' THEN RETURN v_context; END IF;
  IF COALESCE((v_context->>'catalog_allowed')::boolean,false) IS NOT TRUE OR
      NOT COALESCE(v_context->'permissions','[]'::jsonb) ? 'products.edit' THEN
    RETURN jsonb_build_object('success',false,'error','EMPLOYEE_PERMISSION_REQUIRED');
  END IF;
  SELECT * INTO STRICT v_preview FROM private.employee_preview_sessions WHERE id=p_preview_id AND actor_id=v_actor FOR UPDATE;
  v_before:=jsonb_build_object('x',p_before_x,'y',p_before_y,'zoom',p_before_zoom);
  v_after:=jsonb_build_object('x',p_after_x,'y',p_after_y,'zoom',p_after_zoom);
  SELECT * INTO v_prior FROM private.employee_preview_image_actions WHERE preview_id=p_preview_id AND request_id=p_request_id;
  IF FOUND THEN
    IF v_prior.product_id<>p_product_id OR v_prior.before_view<>v_before OR v_prior.after_view<>v_after THEN
      RETURN jsonb_build_object('success',false,'error','REQUEST_MISMATCH');
    END IF;
    RETURN jsonb_build_object('success',true,'replayed',true,'product_id',p_product_id,'request_id',p_request_id,'image_view',v_prior.after_view);
  END IF;
  v_ok:=private.employee_preview_adjust_image(v_preview.employee_id,v_preview.branch_id,p_product_id,
    p_before_x,p_before_y,p_before_zoom,p_after_x,p_after_y,p_after_zoom);
  IF auth.uid() IS DISTINCT FROM v_actor OR auth.jwt() IS DISTINCT FROM v_jwt THEN
    RAISE EXCEPTION 'DELEGATED_ACTION_ACTOR_NOT_RESTORED';
  END IF;
  IF NOT v_ok THEN RETURN jsonb_build_object('success',false,'error','PRODUCT_ACCESS_OR_VERSION_CHANGED'); END IF;
  INSERT INTO private.employee_preview_image_actions(preview_id,request_id,actor_id,employee_id,branch_id,product_id,before_view,after_view)
  VALUES(p_preview_id,p_request_id,v_actor,v_preview.employee_id,v_preview.branch_id,p_product_id,v_before,v_after);
  RETURN jsonb_build_object('success',true,'replayed',false,'product_id',p_product_id,'request_id',p_request_id,'image_view',v_after);
END $$;
REVOKE ALL ON FUNCTION public.premier_employee_preview_adjust_image(uuid,uuid,uuid,uuid,smallint,smallint,numeric,smallint,smallint,numeric) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.premier_employee_preview_adjust_image(uuid,uuid,uuid,uuid,smallint,smallint,numeric,smallint,smallint,numeric) TO authenticated;
