-- OAuth access tokens are restricted to the audited Premier MCP gateway.
-- PostgREST pre-request hooks do not run for Storage or Realtime.
-- Add restrictive policies, preserving every existing browser policy.
DO $mcp_service_boundaries$
DECLARE target record;
BEGIN
  FOR target IN
    SELECT n.nspname AS schema_name,c.relname AS table_name,c.relrowsecurity AS rls_enabled
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE (n.nspname,c.relname) IN (('storage','objects'),('realtime','messages'))
  LOOP
    IF NOT target.rls_enabled THEN
      RAISE EXCEPTION 'MCP_SERVICE_RLS_REQUIRED: %.%',target.schema_name,target.table_name;
    END IF;
    EXECUTE format('DROP POLICY IF EXISTS premier_mcp_browser_only ON %I.%I',target.schema_name,target.table_name);
    EXECUTE format(
      'CREATE POLICY premier_mcp_browser_only ON %I.%I AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT auth.jwt()->>''client_id'') IS NULL) WITH CHECK ((SELECT auth.jwt()->>''client_id'') IS NULL)',
      target.schema_name,target.table_name);
  END LOOP;

  -- Realtime Postgres Changes uses RLS directly, not the HTTP pre-request hook.
  -- The MCP manifest does not read these live subscription tables; it uses
  -- the audited gateway and business RPCs. Stop rather than silently enable
  -- RLS on a previously unprotected table.
  FOR target IN
    SELECT DISTINCT p.schemaname AS schema_name,p.tablename AS table_name,c.relrowsecurity AS rls_enabled
    FROM pg_publication_tables p
    JOIN pg_namespace n ON n.nspname=p.schemaname
    JOIN pg_class c ON c.relnamespace=n.oid AND c.relname=p.tablename
    WHERE p.pubname='supabase_realtime'
  LOOP
    IF NOT target.rls_enabled THEN
      RAISE EXCEPTION 'MCP_REALTIME_RLS_REQUIRED: %.%',target.schema_name,target.table_name;
    END IF;
    EXECUTE format('DROP POLICY IF EXISTS premier_mcp_realtime_browser_only ON %I.%I',target.schema_name,target.table_name);
    EXECUTE format(
      'CREATE POLICY premier_mcp_realtime_browser_only ON %I.%I AS RESTRICTIVE FOR SELECT TO authenticated USING ((SELECT auth.jwt()->>''client_id'') IS NULL)',
      target.schema_name,target.table_name);
  END LOOP;
END
$mcp_service_boundaries$;
