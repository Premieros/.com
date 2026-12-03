-- Targeted indexes for real operational relationships, not a blanket advisor cleanup.
-- Warehouse-first keys cover both the single-column and composite branch FKs.
-- These tables currently have small heaps; keep lock waits bounded.
SET lock_timeout = '3s';

CREATE INDEX IF NOT EXISTS idx_orders_inventory_warehouse_branch
  ON public.orders (inventory_warehouse_id, branch_id);

CREATE INDEX IF NOT EXISTS idx_raw_batches_warehouse_branch
  ON public.raw_material_batches (warehouse_id, branch_id);

-- Published menu products are scoped by branch for catalog and branch maintenance.
CREATE INDEX IF NOT EXISTS idx_qr_menu_products_branch_product
  ON qr_private.menu_products (branch_id, product_id);

RESET lock_timeout;
