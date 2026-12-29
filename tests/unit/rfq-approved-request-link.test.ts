// @vitest-environment node
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

const migration = readFileSync(new URL('../../supabase/migrations/20261229013959_premier_rfq_approved_request_branch_link.sql', import.meta.url), 'utf8');
const original = readFileSync(new URL('../../supabase/migrations/075_procurement_workflow.sql', import.meta.url), 'utf8');
const definition = original.match(/CREATE OR REPLACE FUNCTION public\.create_rfq\([\s\S]*?\$function\$;/)?.[0];
if (!definition) throw new Error('Reviewed create_rfq definition unavailable');
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const branch = id(1), other = id(2), actor = id(3), approved = id(4), stale = id(5), otherApproved = id(6), product = id(7), missing = id(8);

it('guards approved-request linkage before numbering while preserving function metadata and standalone RFQs', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE SCHEMA auth;
      GRANT USAGE ON SCHEMA auth TO authenticated;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${actor}'::uuid $$;
      CREATE FUNCTION public.is_pos_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION public.can_permission(text) RETURNS boolean LANGUAGE sql AS $$ SELECT $1 = 'purchases.manage' $$;
      CREATE FUNCTION public.user_may_access_branch(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $1 = '${branch}'::uuid $$;
      CREATE TABLE public.users (id uuid PRIMARY KEY, branch_id uuid NOT NULL);
      INSERT INTO public.users VALUES ('${actor}', '${branch}');
      CREATE TABLE public.purchase_requests (id uuid PRIMARY KEY, branch_id uuid NOT NULL, status text NOT NULL);
      INSERT INTO public.purchase_requests VALUES ('${approved}', '${branch}', 'approved'), ('${stale}', '${branch}', 'cancelled'), ('${otherApproved}', '${other}', 'approved');
      CREATE TABLE public.purchase_request_items (request_id uuid REFERENCES public.purchase_requests, product_id uuid, raw_material_id uuid, quantity numeric, unit_name text, notes text);
      INSERT INTO public.purchase_request_items VALUES ('${approved}', '${product}', NULL, 2, 'piece', 'synthetic');
      CREATE TABLE public.rfqs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rfq_number text UNIQUE, branch_id uuid, request_id uuid REFERENCES public.purchase_requests, status text, due_date date, notes text, created_by uuid);
      CREATE TABLE public.rfq_items (rfq_id uuid REFERENCES public.rfqs, product_id uuid, raw_material_id uuid, quantity numeric CHECK (quantity > 0), unit_name text, notes text);
      CREATE TABLE public.document_sequences (seq_type text PRIMARY KEY, next_value integer);
      INSERT INTO public.document_sequences VALUES ('rfq', 101);
      CREATE FUNCTION public.next_document_number(text) RETURNS jsonb LANGUAGE plpgsql AS $$
      DECLARE n integer;
      BEGIN UPDATE public.document_sequences SET next_value=next_value+1 WHERE seq_type=$1 RETURNING next_value-1 INTO n;
        RETURN jsonb_build_object('number', 'RFQ-'||n::text); END; $$;
      ${definition}
      ALTER FUNCTION public.create_rfq(uuid,uuid,date,text,jsonb) SET search_path TO public, pg_temp;
      REVOKE ALL ON FUNCTION public.create_rfq(uuid,uuid,date,text,jsonb) FROM PUBLIC, anon;
      GRANT EXECUTE ON FUNCTION public.create_rfq(uuid,uuid,date,text,jsonb) TO authenticated, service_role;
    `);
    const metadata = async () => (await db.query(`select oid::text, proowner::text, prosecdef, provolatile, proparallel, proconfig::text, proacl::text
      from pg_proc where oid='public.create_rfq(uuid,uuid,date,text,jsonb)'::regprocedure`)).rows;
    const beforeMetadata = await metadata();
    // Only the corrected routine is ever invoked. This is a local synthetic fixture.
    await db.exec(migration);
    expect(await metadata()).toEqual(beforeMetadata);
    const state = async () => (await db.query(`select (select next_value from public.document_sequences where seq_type='rfq') n,
      (select count(*)::int from public.rfqs) headers, (select count(*)::int from public.rfq_items) items`)).rows[0];
    const invoke = async (request: string | null, lines: unknown = null) => {
      await db.exec('SET ROLE authenticated');
      try {
        return (await db.query<{ result: Record<string, unknown> }>('select public.create_rfq($1,$2,null,null,$3::jsonb) result', [branch, request, lines === null ? null : JSON.stringify(lines)])).rows[0].result;
      } finally { await db.exec('RESET ROLE'); }
    };
    const before = await state();
    for (const request of [stale, otherApproved, missing]) {
      expect(await invoke(request)).toEqual({ success: false, error: 'INVALID_PURCHASE_REQUEST_LINK' });
      expect(await state()).toEqual(before);
    }
    // The moved existing validation remains a business error; no header or sequence is left behind.
    expect(await invoke(null, [{ product_id: product, quantity: 1 }, { quantity: 1 }])).toEqual({ success: false, error: 'ITEM_MISSING_TYPE' });
    expect(await state()).toEqual(before);
    const linked = await invoke(approved);
    expect(linked).toMatchObject({ success: true, items_added: 1, rfq_number: 'RFQ-101' });
    expect((await db.query('select branch_id,request_id,created_by from public.rfqs where id=$1', [linked.rfq_id])).rows).toEqual([{ branch_id: branch, request_id: approved, created_by: actor }]);
    expect((await db.query('select product_id,quantity::int,notes from public.rfq_items where rfq_id=$1', [linked.rfq_id])).rows).toEqual([{ product_id: product, quantity: 2, notes: 'synthetic' }]);
    const standalone = await invoke(null, [{ product_id: product, quantity: 1, unit_name: 'piece' }]);
    expect(standalone, JSON.stringify(standalone)).toMatchObject({ success: true, items_added: 1, rfq_number: 'RFQ-102' });
    expect((await db.query('select product_id, quantity::int, unit_name, notes from public.rfq_items where rfq_id=$1', [standalone.rfq_id])).rows).toEqual([{ product_id: product, quantity: 1, unit_name: 'piece', notes: null }]);
    expect(await state()).toEqual({ n: 103, headers: 2, items: 2 });
  } finally { await db.close(); }
}, 15_000);
