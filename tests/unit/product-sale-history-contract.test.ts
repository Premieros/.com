import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const migration = readFileSync('supabase/migrations/20261214063336_product_archive_and_sale_attempt_durability.sql', 'utf8');
const productPage = readFileSync('src/features/catalog/pages/ProductsPage.tsx', 'utf8');
const salesPage = readFileSync('src/features/trade/pages/SalesPage.tsx', 'utf8');
const shiftReport = readFileSync('src/features/trade/services/shiftClosingReport.ts', 'utf8');

describe('product deletion and immutable sale history contract', () => {
  it('checks every FK to products before physical delete and archives any referenced item', () => {
    expect(migration).toContain("c.contype = 'f' AND c.confrelid = 'public.products'::regclass");
    expect(migration).toContain("SET is_active = false, updated_at = now()");
    expect(migration).toContain('DELETE FROM public.products WHERE id = p_product_id AND branch_id = p_branch_id');
    expect(migration).toContain("'PERMISSION_DENIED'");
    expect(migration).toContain("'BRANCH_MISMATCH'");
    expect(productPage).toContain("supabase.rpc('delete_or_archive_product'");
    expect(productPage).toContain("!outcome?.success");
  });

  it('stores future sale and movement identities without backfilling legacy records', () => {
    expect(migration).toContain('ADD COLUMN IF NOT EXISTS product_name_snapshot text');
    expect(migration).toContain('CREATE TRIGGER trg_sale_item_product_snapshot');
    expect(migration).toContain('CREATE TRIGGER trg_inventory_ledger_product_snapshot');
    expect(migration).toContain('CREATE TRIGGER trg_stock_transaction_product_snapshot');
    expect(migration).toContain('Do not backfill them from today\'s product records');
    expect(salesPage).toContain('Item name was not recorded at sale time');
  });

  it('uses recorded stock movements instead of recalculating past consumption from today\'s recipe', () => {
    expect(shiftReport).toContain(".from('stock_transactions')");
    expect(shiftReport).toContain('product_name_snapshot');
    expect(shiftReport).not.toContain(".from('recipes')");
  });
});
