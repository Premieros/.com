// @vitest-environment node
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

it('scopes the batch, reuses product creation and treats retry and SKU collisions as existing', async () => {
  const db = new PGlite();
  const branch = '10000000-0000-0000-0000-000000000001';
  const other = '10000000-0000-0000-0000-000000000002';
  const category = '10000000-0000-0000-0000-000000000003';
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE SCHEMA auth;
      GRANT USAGE ON SCHEMA auth TO authenticated;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS
        $$ SELECT '10000000-0000-0000-0000-000000000099'::uuid $$;
      CREATE FUNCTION public.can_permission(text) RETURNS boolean LANGUAGE sql AS
        $$ SELECT current_setting('test.import_allowed', true) = 'yes' $$;
      CREATE FUNCTION public.user_may_access_branch(uuid) RETURNS boolean LANGUAGE sql AS
        $$ SELECT $1 = '${branch}'::uuid $$;
      CREATE TABLE public.categories(id uuid, branch_id uuid);
      CREATE TABLE public.products(branch_id uuid, barcode text, sku text);
      GRANT SELECT ON public.categories, public.products TO authenticated;
      INSERT INTO public.categories VALUES ('${category}', '${branch}');
      INSERT INTO public.products VALUES ('${branch}', NULL, '000002'), ('${other}', '000001', NULL);
      CREATE FUNCTION public.create_product(
        p_name text, p_branch_id uuid, p_barcode text, p_category_id uuid,
        p_sale_price numeric, p_cost_price numeric, p_wholesale_price numeric, p_units jsonb
      ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
      BEGIN
        IF p_name = 'Rejected' THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
        INSERT INTO public.products VALUES (p_branch_id, p_barcode, NULL);
        RETURN '{"success":true,"product_id":"new"}'::jsonb;
      END;
      $$;
    `);
    await db.exec(readFileSync(new URL('../../supabase/migrations/20261209103100_create_barcode_product_batch.sql', import.meta.url), 'utf8'));
    const items = [
      { name: 'Water', barcode: '000001', price: 9, cost: 3 },
      { name: 'With an existing SKU', barcode: '000002', price: 7, cost: 2 },
      { name: 'Rejected', barcode: '000003', price: 6, cost: 2 },
    ];
    const run = async (target: string, rows = items) => (await db.query<{ result: string[] }>(
      'SELECT public.create_barcode_product_batch($1, $2, $3) AS result',
      [target, category, JSON.stringify(rows)],
    )).rows[0].result;
    await db.exec('SET ROLE anon');
    await expect(run(branch)).rejects.toThrow(/permission denied/);
    await db.exec('SET ROLE authenticated');
    await expect(run(branch)).rejects.toThrow('BARCODE_IMPORT_NOT_AUTHORIZED');
    await db.exec("SET test.import_allowed = 'yes'");
    await expect(run(other)).rejects.toThrow('BARCODE_IMPORT_NOT_AUTHORIZED');
    await expect(run(branch, Array(201).fill(items[0]))).rejects.toThrow('BARCODE_IMPORT_INVALID_BATCH_OR_CATEGORY');
    expect(await run(branch)).toEqual(['added', 'existing', 'save']);
    expect(await run(branch)).toEqual(['existing', 'existing', 'save']);
  } finally {
    await db.close();
  }
}, 15_000);
