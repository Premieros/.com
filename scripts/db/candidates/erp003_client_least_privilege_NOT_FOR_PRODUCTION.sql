-- ERP-003 least-privilege candidate: NOT FOR PRODUCTION.
-- Apply to disposable migrated CI only, inside the enclosing rollback transaction.
-- Revoke SQL capabilities not needed by application clients; RLS does not govern
-- TRUNCATE or REFERENCES. Preserve existing SELECT/INSERT/UPDATE/DELETE grants.
-- No changes to default privileges or server/service-role grants in this candidate.
REVOKE TRUNCATE, TRIGGER, REFERENCES ON ALL TABLES IN SCHEMA public FROM anon, authenticated;

-- These three internal tables have no application table/column privileges in
-- the inspected production catalog. Add defense in depth; do not FORCE RLS,
-- so existing owner/SECURITY DEFINER workflows retain their current semantics.
ALTER TABLE private.financial_visibility_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.pos_partial_transfer_context ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.pos_partial_transfer_control ENABLE ROW LEVEL SECURITY;
