-- Supabase's managed Auth schema can remove USAGE for a custom database role.
-- The pre-request guard is SECURITY INVOKER, so auth.jwt() otherwise fails
-- before the MCP gateway can run, even for a correctly signed OAuth token.
-- Read the same JWT claims PostgREST has already verified and set for this
-- transaction. Do not grant schema access, change the OAuth hook, or bypass
-- the canonical gateway's live session/client/branch/permission checks.
CREATE OR REPLACE FUNCTION public.premier_mcp_request_guard()
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $guard$
DECLARE
  claims jsonb := COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claims',true),''),'{}')::jsonb;
  token_role text := claims->>'role';
  client_id text := claims->>'client_id';
  request_path text := COALESCE(pg_catalog.current_setting('request.path',true),'');
BEGIN
  IF client_id IS NOT NULL OR token_role = 'premier_mcp_agent' OR current_user = 'premier_mcp_agent' THEN
    IF NULLIF(client_id,'') IS NULL OR token_role IS DISTINCT FROM 'premier_mcp_agent'
      OR current_user IS DISTINCT FROM 'premier_mcp_agent'
      OR request_path NOT IN ('/rpc/premier_mcp_call','/rpc/premier_mcp_query') THEN
      RAISE EXCEPTION 'MCP_TOKEN_RESTRICTED_TO_PREMIER_GATEWAY' USING ERRCODE='42501';
    END IF;
  END IF;
END
$guard$;

-- Retain the existing owner, EXECUTE grants, SECURITY INVOKER and gateway
-- table isolation. PostgREST reads the new function body on subsequent requests.
NOTIFY pgrst, 'reload schema';
