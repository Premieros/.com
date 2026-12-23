-- Match the branch-scoped ordering used by the POS catalog and sales ledger.
-- No new access grants or policies. Never trade away write throughput by
-- indexing every field independently.
SET LOCAL lock_timeout = '4s';

CREATE INDEX idx_products_active_branch_name_id
  ON public.products (branch_id, name, id) WHERE is_active;

CREATE INDEX idx_sales_visible_branch_created_id
  ON public.sales (branch_id, created_at DESC, id DESC) WHERE NOT is_archived;
