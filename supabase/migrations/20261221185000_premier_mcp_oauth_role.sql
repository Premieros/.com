-- Keep native OAuth tokens out of browser database roles. Realtime DELETE
-- events cannot be filtered by RLS; a separate role with no table SELECT
-- privileges cannot subscribe to those tables, even if a row is deleted.
CREATE ROLE premier_mcp_agent NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
CREATE ROLE premier_mcp_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOBYPASSRLS;
GRANT premier_mcp_agent,premier_mcp_reader TO postgres;
GRANT authenticated TO premier_mcp_reader;
GRANT USAGE ON SCHEMA public,auth TO premier_mcp_agent;
DO $mcp_authenticator$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticator') THEN
    GRANT premier_mcp_agent TO authenticator;
  END IF;
END
$mcp_authenticator$;

-- Install the function, not the global Auth hook setting. The release gate
-- must inspect any existing hook and then configure/verify this in Auth
-- before enabling OAuth. Normal user tokens are returned byte-for-byte as
-- the input JSON claims; only native OAuth client_id claims are changed.
CREATE FUNCTION public.premier_mcp_access_token_hook(event jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $hook$
DECLARE claims jsonb := event->'claims';
BEGIN
  IF jsonb_typeof(claims) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'MCP_AUTH_HOOK_INVALID_CLAIMS';
  END IF;
  IF NULLIF(claims->>'client_id','') IS NOT NULL THEN
    -- Auth signed the identity and native client_id. Never derive a role
    -- from caller-supplied user_metadata or grant an application admin role.
    claims := jsonb_set(claims,'{role}',to_jsonb('premier_mcp_agent'::text),true);
  END IF;
  RETURN jsonb_build_object('claims',claims);
END
$hook$;
REVOKE ALL ON FUNCTION public.premier_mcp_access_token_hook(jsonb) FROM PUBLIC,anon,authenticated,premier_mcp_agent;
DO $hook_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='supabase_auth_admin') THEN
    GRANT USAGE ON SCHEMA public TO supabase_auth_admin;
    GRANT EXECUTE ON FUNCTION public.premier_mcp_access_token_hook(jsonb) TO supabase_auth_admin;
  END IF;
END
$hook_grants$;

-- Fail closed if a future OAuth token is issued without the dedicated role.
CREATE OR REPLACE FUNCTION public.premier_mcp_request_guard()
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $guard$
BEGIN
  IF auth.jwt()->>'client_id' IS NOT NULL AND
     (auth.jwt()->>'role' IS DISTINCT FROM 'premier_mcp_agent' OR
       COALESCE(current_setting('request.path',true),'') NOT IN ('/rpc/premier_mcp_call','/rpc/premier_mcp_query')) THEN
    RAISE EXCEPTION 'MCP_TOKEN_RESTRICTED_TO_PREMIER_GATEWAY' USING ERRCODE='42501';
  END IF;
END
$guard$;
GRANT EXECUTE ON FUNCTION public.premier_mcp_request_guard() TO premier_mcp_agent;
REVOKE EXECUTE ON FUNCTION public.premier_mcp_call(text,uuid,jsonb,uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.premier_mcp_call(text,uuid,jsonb,uuid) TO premier_mcp_agent,premier_mcp_reader;

-- The only read entry remains fixed, permission checked and subject to the
-- existing source-table RLS. The definer is NOT a table owner or API role;
-- it inherits browser RLS rules but cannot be assumed by OAuth.
ALTER FUNCTION public.premier_mcp_query(text,uuid,jsonb) SECURITY DEFINER;
ALTER FUNCTION public.premier_mcp_query(text,uuid,jsonb) SET row_security=on;
GRANT CREATE ON SCHEMA public TO premier_mcp_reader;
ALTER FUNCTION public.premier_mcp_query(text,uuid,jsonb) OWNER TO premier_mcp_reader;
REVOKE CREATE ON SCHEMA public FROM premier_mcp_reader;
REVOKE EXECUTE ON FUNCTION public.premier_mcp_query(text,uuid,jsonb) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.premier_mcp_query(text,uuid,jsonb) TO premier_mcp_agent;

-- No OAuth role can read a published table or hosted storage object even
-- through an RLS DELETE exception. Refuse the migration if a legacy PUBLIC
-- grant or role inheritance defeats this boundary. No existing permission
-- is silently revoked from ordinary users.
DO $assert_gateway_only$
DECLARE target record;
BEGIN
  IF pg_has_role('premier_mcp_agent','authenticated','MEMBER')
    OR pg_has_role('premier_mcp_agent','premier_mcp_reader','MEMBER') THEN
    RAISE EXCEPTION 'MCP_AGENT_ROLE_INHERITANCE_NOT_ALLOWED';
  END IF;
  FOR target IN
    SELECT DISTINCT n.nspname AS schema_name,c.relname AS table_name,c.oid
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind IN ('r','p','v','m','f')
      AND (n.nspname IN ('public','storage','realtime','private'))
  LOOP
    IF has_table_privilege('premier_mcp_agent',target.oid,'SELECT,INSERT,UPDATE,DELETE')
      OR has_any_column_privilege('premier_mcp_agent',target.oid,'SELECT,INSERT,UPDATE') THEN
      RAISE EXCEPTION 'MCP_AGENT_UNEXPECTED_TABLE_GRANT: %.%',target.schema_name,target.table_name;
    END IF;
  END LOOP;
END
$assert_gateway_only$;
NOTIFY pgrst, 'reload schema';
