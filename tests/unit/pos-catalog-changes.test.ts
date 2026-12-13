// @vitest-environment node
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import { applyPosCatalogChanges, getPosCatalogSnapshot, savePosCatalogSnapshot, type PosCatalogChanges } from '@/features/pos/services/posCatalogChanges';
import type { Category, Product } from '@/lib/types';

it('tracks updates, deletes, deactivation and branch changes without transferring the other branch', async () => {
  const db = new PGlite();
  const branch = '40000000-0000-0000-0000-000000000001';
  const other = '40000000-0000-0000-0000-000000000002';
  const product = '40000000-0000-0000-0000-000000000003';
  const moved = '40000000-0000-0000-0000-000000000004';
  const category = '40000000-0000-0000-0000-000000000005';
  const read = async (scope: string, revision: string | null) => (await db.query<{ result: PosCatalogChanges | null }>(
    'SELECT public.get_pos_catalog_changes($1, $2) AS result', [scope, revision],
  )).rows[0].result;
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS
        $$ SELECT '40000000-0000-0000-0000-000000000099'::uuid $$;
      CREATE FUNCTION public.user_may_access_branch(uuid) RETURNS boolean LANGUAGE sql AS
        $$ SELECT $1 = '${branch}'::uuid $$;
      CREATE FUNCTION public.can_permission(text) RETURNS boolean LANGUAGE sql AS
        $$ SELECT current_setting('fixture.pos',true) = 'allowed' $$;
      CREATE TABLE public.products(id uuid PRIMARY KEY, branch_id uuid, name text, is_active boolean, sale_price numeric, barcode text);
      CREATE TABLE public.categories(id uuid PRIMARY KEY, branch_id uuid, name text);
      INSERT INTO public.products VALUES ('${product}','${branch}','Water',true,10,'OLD1'), ('${moved}','${branch}','Soda',true,15,'MOVE2');
      INSERT INTO public.categories VALUES ('${category}','${branch}','Market');
    `);
    await db.exec(readFileSync(new URL('../../supabase/migrations/20261209103500_pos_catalog_changes.sql', import.meta.url), 'utf8'));
    await db.exec('SET ROLE anon');
    await expect(read(branch, '0')).rejects.toThrow(/permission denied/);
    await db.exec('SET ROLE authenticated');
    expect(await read(branch, '0')).toBeNull();
    await db.exec("SET fixture.pos = 'allowed'");
    expect(await read(other, '0')).toBeNull();
    expect(await read(branch, null)).toEqual({ revision: '0', full_snapshot: true, changes: [] });
    expect(await read(branch, '0')).toEqual({ revision: '0', full_snapshot: false, changes: [] });

    await db.exec(`
      RESET ROLE;
      UPDATE public.products SET sale_price = 14, barcode = 'NEW3' WHERE id = '${product}';
      UPDATE public.products SET branch_id = '${other}' WHERE id = '${moved}';
      DELETE FROM public.categories WHERE id = '${category}';
      SET ROLE authenticated;
    `);
    const delta = await read(branch, '0');
    expect(delta?.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: product, record: expect.objectContaining({ sale_price: 14, barcode: 'NEW3' }) }),
      { id: moved, entity: 'products', record: null },
      { id: category, entity: 'categories', record: null },
    ]));
    expect(delta?.changes).toHaveLength(3);
    const original = {
      revision: '0',
      products: [{ id: product, name: 'Water', barcode: 'OLD1', sale_price: 10 }, { id: moved, name: 'Soda' }] as Product[],
      categories: [{ id: category, name: 'Market' }] as Category[],
    };
    const updated = applyPosCatalogChanges(original, delta!);
    expect(updated.products).toEqual([expect.objectContaining({ id: product, sale_price: 14, barcode: 'NEW3' })]);
    expect(updated.categories).toEqual([]);
    expect(await read(branch, updated.revision)).toEqual({ revision: updated.revision, full_snapshot: false, changes: [] });
    savePosCatalogSnapshot('cashier-1', branch, updated);
    expect(getPosCatalogSnapshot('cashier-1', branch)).toBe(updated);
    expect(getPosCatalogSnapshot('cashier-2', branch)).toBeNull();

    await db.exec(`RESET ROLE; UPDATE public.products SET is_active = false WHERE id = '${product}'; SET ROLE authenticated;`);
    expect((await read(branch, updated.revision))?.changes).toEqual([{ id: product, entity: 'products', record: null }]);
  } finally {
    await db.close();
  }
}, 15_000);
