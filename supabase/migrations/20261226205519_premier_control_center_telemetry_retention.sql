-- Dedicated, hourly telemetry-only retention; not a business data operation.
DO $control_center_retention$
BEGIN
  IF to_regprocedure('cron.schedule(text,text,text)') IS NOT NULL THEN
    PERFORM cron.schedule('premier-control-center-telemetry-retention','17 * * * *','SELECT private.prune_control_center_telemetry();');
  ELSIF to_regprocedure('auth.is_ci_stub()') IS NOT NULL THEN
    IF NOT auth.is_ci_stub() THEN
      RAISE EXCEPTION 'CONTROL_CENTER_RETENTION_REQUIRES_PG_CRON';
    END IF;
    -- The disposable CI database has no pg_cron; native tests exercise the exact prune function.
  ELSE
    RAISE EXCEPTION 'CONTROL_CENTER_RETENTION_REQUIRES_PG_CRON';
  END IF;
END
$control_center_retention$;