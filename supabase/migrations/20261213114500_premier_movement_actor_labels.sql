-- Project a recorded actor's display name only from a row the caller can read.
-- Keep real source-table RLS active: the owner is a no-login, non-bypass member
-- of authenticated, not the table owner or the migration role.
CREATE ROLE premier_movement_actor_projector NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOBYPASSRLS;
GRANT authenticated TO premier_movement_actor_projector;
GRANT premier_movement_actor_projector TO postgres;

-- The projector is not an application role; no API role may assume it. This
-- policy only lets the fixed projection below resolve a name (not email or
-- username) when normal directory policy would hide the actor's record.
GRANT SELECT (id, full_name, is_active) ON public.users TO premier_movement_actor_projector;
CREATE POLICY premier_movement_actor_projector_read ON public.users
  AS PERMISSIVE FOR SELECT TO premier_movement_actor_projector
  USING (current_user = 'premier_movement_actor_projector');

CREATE FUNCTION public.get_movement_actor_labels(p_source text, p_ids text[])
RETURNS TABLE(row_id text, actors jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ''
SET row_security = on
AS $fn$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.is_active
  ) THEN RETURN; END IF;
  IF p_ids IS NULL OR pg_catalog.cardinality(p_ids) NOT BETWEEN 1 AND 100 THEN RETURN; END IF;
  IF p_source = 'inventory_ledger' THEN
    IF EXISTS (SELECT 1 FROM pg_catalog.unnest(p_ids) AS v(id)
      WHERE id IS NULL OR id !~ '^[0-9]{1,18}$') THEN RETURN; END IF;
  ELSE
    IF EXISTS (SELECT 1 FROM pg_catalog.unnest(p_ids) AS v(id)
      WHERE id IS NULL OR id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN RETURN; END IF;
  END IF;

  CASE p_source
    WHEN 'expenses' THEN
      IF NOT pg_catalog.row_security_active('public.expenses'::pg_catalog.regclass)
        OR public.can_permission('expenses.view') IS NOT TRUE THEN RETURN; END IF;
      RETURN QUERY
      SELECT r.id::text, pg_catalog.jsonb_build_object('created_by', NULLIF(pg_catalog.btrim(a0.full_name), ''), 'voided_by', NULLIF(pg_catalog.btrim(a1.full_name), ''))
      FROM public.expenses r
      LEFT JOIN public.users a0 ON a0.id = r.created_by
      LEFT JOIN public.users a1 ON a1.id = r.voided_by
      WHERE r.id = ANY(p_ids::uuid[])
        AND (public.user_may_access_branch(r.branch_id));
    WHEN 'sales' THEN
      IF NOT pg_catalog.row_security_active('public.sales'::pg_catalog.regclass)
        OR public.can_permission('sales.view') IS NOT TRUE THEN RETURN; END IF;
      RETURN QUERY
      SELECT r.id::text, pg_catalog.jsonb_build_object('cashier_id', NULLIF(pg_catalog.btrim(a0.full_name), ''), 'salesperson_id', NULLIF(pg_catalog.btrim(a1.full_name), ''), 'archived_by', NULLIF(pg_catalog.btrim(a2.full_name), ''))
      FROM public.sales r
      LEFT JOIN public.users a0 ON a0.id = r.cashier_id
      LEFT JOIN public.users a1 ON a1.id = r.salesperson_id
      LEFT JOIN public.users a2 ON a2.id = r.archived_by
      WHERE r.id = ANY(p_ids::uuid[])
        AND (public.user_may_access_branch(r.branch_id));
    WHEN 'purchases' THEN
      IF NOT pg_catalog.row_security_active('public.purchases'::pg_catalog.regclass)
        OR public.can_permission('purchases.view') IS NOT TRUE THEN RETURN; END IF;
      RETURN QUERY
      SELECT r.id::text, pg_catalog.jsonb_build_object('buyer_id', NULLIF(pg_catalog.btrim(a0.full_name), ''), 'approved_by', NULLIF(pg_catalog.btrim(a1.full_name), ''))
      FROM public.purchases r
      LEFT JOIN public.users a0 ON a0.id = r.buyer_id
      LEFT JOIN public.users a1 ON a1.id = r.approved_by
      WHERE r.id = ANY(p_ids::uuid[])
        AND (public.user_may_access_branch(r.branch_id));
    WHEN 'treasury_transactions' THEN
      IF NOT pg_catalog.row_security_active('public.treasury_transactions'::pg_catalog.regclass)
        OR public.can_permission('accounts.view') IS NOT TRUE THEN RETURN; END IF;
      RETURN QUERY
      SELECT r.id::text, pg_catalog.jsonb_build_object('created_by', NULLIF(pg_catalog.btrim(a0.full_name), ''))
      FROM public.treasury_transactions r
      LEFT JOIN public.users a0 ON a0.id = r.created_by
      WHERE r.id = ANY(p_ids::uuid[])
        AND (public.user_may_access_branch(r.branch_id));
    WHEN 'customer_payments' THEN
      IF NOT pg_catalog.row_security_active('public.customer_payments'::pg_catalog.regclass)
        OR public.can_permission('accounts.view') IS NOT TRUE THEN RETURN; END IF;
      RETURN QUERY
      SELECT r.id::text, pg_catalog.jsonb_build_object('created_by', NULLIF(pg_catalog.btrim(a0.full_name), ''))
      FROM public.customer_payments r
      LEFT JOIN public.users a0 ON a0.id = r.created_by
      WHERE r.id = ANY(p_ids::uuid[])
        AND (public.user_may_access_branch(r.branch_id));
    WHEN 'supplier_payments' THEN
      IF NOT pg_catalog.row_security_active('public.supplier_payments'::pg_catalog.regclass)
        OR public.can_permission('accounts.view') IS NOT TRUE THEN RETURN; END IF;
      RETURN QUERY
      SELECT r.id::text, pg_catalog.jsonb_build_object('created_by', NULLIF(pg_catalog.btrim(a0.full_name), ''))
      FROM public.supplier_payments r
      LEFT JOIN public.users a0 ON a0.id = r.created_by
      WHERE r.id = ANY(p_ids::uuid[])
        AND (public.user_may_access_branch(r.branch_id));
    WHEN 'warehouse_transfers' THEN
      IF NOT pg_catalog.row_security_active('public.warehouse_transfers'::pg_catalog.regclass)
        OR public.can_permission('inventory.view') IS NOT TRUE THEN RETURN; END IF;
      RETURN QUERY
      SELECT r.id::text, pg_catalog.jsonb_build_object('requested_by', NULLIF(pg_catalog.btrim(a0.full_name), ''), 'approved_by', NULLIF(pg_catalog.btrim(a1.full_name), ''))
      FROM public.warehouse_transfers r
      LEFT JOIN public.users a0 ON a0.id = r.requested_by
      LEFT JOIN public.users a1 ON a1.id = r.approved_by
      WHERE r.id = ANY(p_ids::uuid[])
        AND (public.user_may_access_branch(r.branch_id) OR (r.to_branch_id IS NOT NULL AND public.user_may_access_branch(r.to_branch_id)));
    WHEN 'stock_counts' THEN
      IF NOT pg_catalog.row_security_active('public.stock_counts'::pg_catalog.regclass)
        OR public.can_permission('inventory.view') IS NOT TRUE THEN RETURN; END IF;
      RETURN QUERY
      SELECT r.id::text, pg_catalog.jsonb_build_object('created_by', NULLIF(pg_catalog.btrim(a0.full_name), ''), 'submitted_by', NULLIF(pg_catalog.btrim(a1.full_name), ''), 'approved_by', NULLIF(pg_catalog.btrim(a2.full_name), ''))
      FROM public.stock_counts r
      LEFT JOIN public.users a0 ON a0.id = r.created_by
      LEFT JOIN public.users a1 ON a1.id = r.submitted_by
      LEFT JOIN public.users a2 ON a2.id = r.approved_by
      WHERE r.id = ANY(p_ids::uuid[])
        AND (public.user_may_access_branch(r.branch_id));
    WHEN 'purchase_requests' THEN
      IF NOT pg_catalog.row_security_active('public.purchase_requests'::pg_catalog.regclass)
        OR public.can_permission('purchases.requests') IS NOT TRUE THEN RETURN; END IF;
      RETURN QUERY
      SELECT r.id::text, pg_catalog.jsonb_build_object('created_by', NULLIF(pg_catalog.btrim(a0.full_name), ''), 'requested_by', NULLIF(pg_catalog.btrim(a1.full_name), ''), 'approved_by', NULLIF(pg_catalog.btrim(a2.full_name), ''))
      FROM public.purchase_requests r
      LEFT JOIN public.users a0 ON a0.id = r.created_by
      LEFT JOIN public.users a1 ON a1.id = r.requested_by
      LEFT JOIN public.users a2 ON a2.id = r.approved_by
      WHERE r.id = ANY(p_ids::uuid[])
        AND (public.user_may_access_branch(r.branch_id));
    WHEN 'rfqs' THEN
      IF NOT pg_catalog.row_security_active('public.rfqs'::pg_catalog.regclass)
        OR public.can_permission('purchases.rfq') IS NOT TRUE THEN RETURN; END IF;
      RETURN QUERY
      SELECT r.id::text, pg_catalog.jsonb_build_object('created_by', NULLIF(pg_catalog.btrim(a0.full_name), ''))
      FROM public.rfqs r
      LEFT JOIN public.users a0 ON a0.id = r.created_by
      WHERE r.id = ANY(p_ids::uuid[])
        AND (public.user_may_access_branch(r.branch_id));
    WHEN 'waste_entries' THEN
      IF NOT pg_catalog.row_security_active('public.waste_entries'::pg_catalog.regclass)
        OR public.can_permission('waste.view') IS NOT TRUE THEN RETURN; END IF;
      RETURN QUERY
      SELECT r.id::text, pg_catalog.jsonb_build_object('created_by', NULLIF(pg_catalog.btrim(a0.full_name), ''), 'approved_by', NULLIF(pg_catalog.btrim(a1.full_name), ''))
      FROM public.waste_entries r
      LEFT JOIN public.users a0 ON a0.id = r.created_by
      LEFT JOIN public.users a1 ON a1.id = r.approved_by
      WHERE r.id = ANY(p_ids::uuid[])
        AND (public.user_may_access_branch(r.branch_id));
    WHEN 'journal_entries' THEN
      IF NOT pg_catalog.row_security_active('public.journal_entries'::pg_catalog.regclass)
        OR public.can_permission('accounts.view') IS NOT TRUE THEN RETURN; END IF;
      RETURN QUERY
      SELECT r.id::text, pg_catalog.jsonb_build_object('created_by', NULLIF(pg_catalog.btrim(a0.full_name), ''))
      FROM public.journal_entries r
      LEFT JOIN public.users a0 ON a0.id = r.created_by
      WHERE r.id = ANY(p_ids::uuid[])
        AND (public.user_may_access_branch(r.branch_id));
    WHEN 'inventory_ledger' THEN
      IF NOT pg_catalog.row_security_active('public.inventory_ledger'::pg_catalog.regclass)
        OR public.can_permission('inventory.ledger.view') IS NOT TRUE THEN RETURN; END IF;
      RETURN QUERY
      SELECT r.id::text, pg_catalog.jsonb_build_object('created_by', NULLIF(pg_catalog.btrim(a0.full_name), ''))
      FROM public.inventory_ledger r
      LEFT JOIN public.users a0 ON a0.id = r.created_by
      WHERE r.id = ANY(p_ids::bigint[])
        AND (public.user_may_access_branch(r.branch_id));
    WHEN 'purchase_receipts' THEN
      IF NOT pg_catalog.row_security_active('public.purchase_receipts'::pg_catalog.regclass)
        OR public.can_permission('purchases.receiving') IS NOT TRUE THEN RETURN; END IF;
      RETURN QUERY
      SELECT r.id::text, pg_catalog.jsonb_build_object('received_by', NULLIF(pg_catalog.btrim(a0.full_name), ''))
      FROM public.purchase_receipts r
      LEFT JOIN public.users a0 ON a0.id = r.received_by
      WHERE r.id = ANY(p_ids::uuid[])
        AND (public.user_may_access_branch(r.branch_id));
    WHEN 'audit_log' THEN
      IF NOT pg_catalog.row_security_active('public.audit_log'::pg_catalog.regclass)
        OR public.can_permission('audit.view') IS NOT TRUE THEN RETURN; END IF;
      RETURN QUERY
      SELECT r.id::text, pg_catalog.jsonb_build_object('user_id', NULLIF(pg_catalog.btrim(a0.full_name), ''))
      FROM public.audit_log r
      LEFT JOIN public.users a0 ON a0.id = r.user_id
      WHERE r.id = ANY(p_ids::uuid[])
        AND (public.user_may_access_branch(r.branch_id));
    WHEN 'shifts' THEN
      IF NOT pg_catalog.row_security_active('public.shifts'::pg_catalog.regclass)
        OR public.can_permission('shifts.view') IS NOT TRUE THEN RETURN; END IF;
      RETURN QUERY
      SELECT r.id::text, pg_catalog.jsonb_build_object('cashier_id', NULLIF(pg_catalog.btrim(a0.full_name), ''))
      FROM public.shifts r
      LEFT JOIN public.users a0 ON a0.id = r.cashier_id
      WHERE r.id = ANY(p_ids::uuid[])
        AND (public.user_may_access_branch(r.branch_id));
    ELSE RETURN;
  END CASE;
END;
$fn$;
REVOKE ALL ON FUNCTION public.get_movement_actor_labels(text,text[]) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_movement_actor_labels(text,text[]) TO authenticated;
-- The ALTER OWNER target must be eligible to create objects in the schema;
-- remove this transient privilege in the same migration transaction.
GRANT CREATE ON SCHEMA public TO premier_movement_actor_projector;
ALTER FUNCTION public.get_movement_actor_labels(text,text[]) OWNER TO premier_movement_actor_projector;
REVOKE CREATE ON SCHEMA public FROM premier_movement_actor_projector;
COMMENT ON FUNCTION public.get_movement_actor_labels(text,text[]) IS
  'Display-only names for bound actor fields of up to 100 caller-visible movement rows; no user-directory or arbitrary lookup.';
