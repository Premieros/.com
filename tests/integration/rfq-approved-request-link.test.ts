import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const connectionString = process.env.SUPABASE_DB_URL;
const local = !!connectionString && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(connectionString).hostname);
type Result = { success: boolean; error?: string; detail?: string; rfq_id?: string; items_added?: number; rfq_number?: string };

(local ? describe : describe.skip)('RFQ linked request business invariant (disposable PostgreSQL only)', () => {
  const db = new Client({ connectionString });
  beforeAll(async () => { await db.connect(); });
  afterAll(async () => { await db.end(); });

  it('keeps native metadata and rejects invalid links or missing item types before creating records', async () => {
    const q = (sql: string, args: unknown[] = []) => db.query(sql, args);
    expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
    const [org, branch, sibling, user, approved, stale, otherApproved, missing, product, unit, raw] = Array.from({ length: 11 }, () => randomUUID());
    const token = randomUUID().replace(/-/g, '').slice(0, 12);
    await q('begin');
    try {
      const meta = (await q(`select pg_get_userbyid(proowner) owner, prosecdef, provolatile, proparallel, proconfig,
        md5(btrim(replace(prosrc,E'\\r\\n',E'\\n'),E' \\t\\r\\n')) hash,
        (select array_agg(acl::text order by acl::text) from unnest(proacl) acl) acl
        from pg_proc where oid='public.create_rfq(uuid,uuid,date,text,jsonb)'::regprocedure`)).rows[0];
      expect(meta).toMatchObject({ owner: 'postgres', prosecdef: true, provolatile: 'v', proparallel: 'u', proconfig: ['search_path=public, pg_temp'], hash: '249e049d52d9b46147fb7129db910a74', acl: ['authenticated=X/postgres', 'postgres=X/postgres', 'service_role=X/postgres'] });
      await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]'::jsonb,'global',true) on conflict(role) do nothing");
      await q("insert into public.organizations(id,name,slug) values($1,'CI RFQ organization',$2)", [org, `ci-rfq-${token}`]);
      await q("insert into public.branches(id,name,organization_id,is_active) values($1,'CI RFQ Branch A',$3,true),($2,'CI RFQ Branch B',$3,true)", [branch, sibling, org]);
      const email = `ci-rfq-${token}@example.invalid`;
      await q('insert into auth.users(id,email) values($1,$2)', [user, email]);
      await q("select set_config('app.register_branch','on',true)");
      await q("insert into public.users(id,email,username,full_name,role,branch_id,is_active) values($1,$2,$3,'CI RFQ Actor','super_admin',$4,true)", [user, email, `ci-rfq-${token}`, branch]);
      await q("select set_config('app.register_branch','off',true)");
      await q("insert into public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id) values($1,'CI RFQ Product',$2,10,20,20,true,'ready',$3)", [product, `CIRFQ-${token}`, branch]);
      await q("insert into public.measurement_units(id,code,name,symbol,is_active) values($1,$2,'CI RFQ Unit','u',true)", [unit, `CIRFQU-${token}`]);
      await q("insert into public.raw_materials(id,code,name,unit_id,branch_id,default_cost,is_active) values($1,$2,'CI RFQ Raw',$3,$4,5,true)", [raw, `CIRFQR-${token}`, unit, branch]);
      await q("insert into public.purchase_requests(id,request_number,branch_id,status) values($1,$4,$5,'approved'),($2,$6,$5,'cancelled'),($3,$7,$8,'approved')", [approved, stale, otherApproved, `CI-RQA-${token}`, branch, `CI-RQS-${token}`, `CI-RQB-${token}`, sibling]);
      await q("insert into public.purchase_request_items(request_id,product_id,raw_material_id,quantity,unit_name,notes) values($1,$2,null,2,'piece','CI linked product'),($1,null,$3,3,'u','CI linked raw')", [approved, product, raw]);
      await q("select set_config('app.user_id',$1,true),set_config('request.jwt.claim.sub',$1,true),set_config('app.jwt',$2,true)", [user, JSON.stringify({ sub: user, role: 'authenticated' })]);
      const state = async () => (await q(`select (select next_value::text from public.document_sequences where seq_type='rfq') n,
        (select count(*)::int from public.rfqs where branch_id=$1) headers,
        (select count(*)::int from public.rfq_items i join public.rfqs r on r.id=i.rfq_id where r.branch_id=$1) items`, [branch])).rows[0];
      const invoke = async (request: string | null, lines: unknown = null): Promise<Result> => {
        await q('set local role authenticated');
        try {
          return (await q('select public.create_rfq($1,$2,null,null,$3::jsonb) result', [branch, request, lines === null ? null : JSON.stringify(lines)])).rows[0].result;
        } finally { await q('reset role'); }
      };
      const before = await state();
      expect(before.n).not.toBeNull();
      // Test only the corrected RPC within the rolled-back, synthetic database.
      for (const request of [stale, otherApproved, missing]) {
        expect(await invoke(request)).toEqual({ success: false, error: 'INVALID_PURCHASE_REQUEST_LINK' });
        expect(await state()).toEqual(before);
      }
      expect(await invoke(null, [{ product_id: product, quantity: 1 }, { quantity: 1 }])).toEqual({ success: false, error: 'ITEM_MISSING_TYPE' });
      expect(await state()).toEqual(before);
      const linked = await invoke(approved);
      expect(linked, JSON.stringify(linked)).toMatchObject({ success: true, items_added: 2 });
      expect((await q('select branch_id,request_id,status,created_by from public.rfqs where id=$1', [linked.rfq_id])).rows).toEqual([{ branch_id: branch, request_id: approved, status: 'draft', created_by: user }]);
      expect((await q('select product_id,raw_material_id,quantity::int,unit_name,notes from public.rfq_items where rfq_id=$1 order by notes', [linked.rfq_id])).rows).toEqual([
        { product_id: product, raw_material_id: null, quantity: 2, unit_name: 'piece', notes: 'CI linked product' },
        { product_id: null, raw_material_id: raw, quantity: 3, unit_name: 'u', notes: 'CI linked raw' },
      ]);
      const standalone = await invoke(null, [{ product_id: product, quantity: 1, unit_name: '', notes: '' }, { raw_material_id: raw, quantity: 4, unit_name: 'u', notes: 'CI standalone raw' }]);
      expect(standalone, JSON.stringify(standalone)).toMatchObject({ success: true, items_added: 2 });
      expect((await q('select request_id from public.rfqs where id=$1', [standalone.rfq_id])).rows).toEqual([{ request_id: null }]);
      expect((await q('select product_id,raw_material_id,quantity::int,unit_name,notes from public.rfq_items where rfq_id=$1 order by product_id nulls last', [standalone.rfq_id])).rows).toEqual([
        { product_id: product, raw_material_id: null, quantity: 1, unit_name: 'piece', notes: null },
        { product_id: null, raw_material_id: raw, quantity: 4, unit_name: 'u', notes: 'CI standalone raw' },
      ]);
      expect(await state()).toEqual({ n: String(Number(before.n) + 2), headers: before.headers + 2, items: before.items + 4 });
    } finally { await q('rollback'); }
  });
});
