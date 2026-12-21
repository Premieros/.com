-- Supabase Realtime DELETE events bypass row-level visibility checks.
-- Even an opaque event can expose activity timing. Reject native OAuth
-- subscriptions at registration, rather than relying only on row filters.
CREATE FUNCTION public.premier_mcp_realtime_subscription_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $guard$
BEGIN
  IF NULLIF(NEW.claims->>'client_id','') IS NOT NULL
    OR NEW.claims->>'role' = 'premier_mcp_agent' THEN
    RAISE EXCEPTION 'MCP_REALTIME_SUBSCRIPTION_NOT_ALLOWED' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END
$guard$;
REVOKE ALL ON FUNCTION public.premier_mcp_realtime_subscription_guard() FROM PUBLIC,anon,authenticated,premier_mcp_agent;
DO $realtime_guard$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='supabase_realtime_admin') THEN
    GRANT EXECUTE ON FUNCTION public.premier_mcp_realtime_subscription_guard() TO supabase_realtime_admin;
  END IF;
  IF to_regclass('realtime.subscription') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_attribute
      WHERE attrelid='realtime.subscription'::regclass AND attname='claims'
        AND atttypid='jsonb'::regtype AND NOT attisdropped) THEN
      RAISE EXCEPTION 'MCP_REALTIME_SUBSCRIPTION_SCHEMA_REQUIRES_REVIEW';
    END IF;
    DROP TRIGGER IF EXISTS premier_mcp_realtime_subscription_guard ON realtime.subscription;
    CREATE TRIGGER premier_mcp_realtime_subscription_guard
      BEFORE INSERT OR UPDATE ON realtime.subscription
      FOR EACH ROW EXECUTE FUNCTION public.premier_mcp_realtime_subscription_guard();
  END IF;
END
$realtime_guard$;
