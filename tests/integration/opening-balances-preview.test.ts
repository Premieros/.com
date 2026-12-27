import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';

const connectionString = process.env.SUPABASE_DB_URL;
const local = !!connectionString && ['localhost','127.0.0.1','[::1]'].includes(new URL(connectionString).hostname);

(local ? describe : describe.skip)('opening balances read-only preview', () => {
  const db = new Client({ connectionString });
  beforeAll(async () => { await db.connect(); expect((await db.query('SELECT auth.is_ci_stub() ok')).rows[0].ok).toBe(true); });
  afterAll(async () => { await db.end(); });

  it('shows per-branch inventory valuation without posting entries or reading another tenant', async () => {
    const [orgA,orgB,branchA,branchB,ownerA,productA,materialA,warehouseA] =
      Array.from({length:8},()=>randomUUID());
    const suffix=randomUUID().slice(0,10);
    await db.query('BEGIN');
    try {
      await db.query("SELECT set_config('app.register_branch','on',true)");
      await db.query("INSERT INTO public.organizations(id,name,slug,is_active) VALUES($1,'Opening test A',$2,true),($3,'Opening test B',$4,true)",
        [orgA,'ci-opening-a-'+suffix,orgB,'ci-opening-b-'+suffix]);
      await db.query("INSERT INTO public.branches(id,name,organization_id,is_active) VALUES($1,'Opening branch A',$2,true),($3,'Opening branch B',$4,true)",
        [branchA,orgA,branchB,orgB]);
      await db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)",
        [ownerA,'ci-opening-'+suffix+'@example.invalid']);
      await db.query("INSERT INTO public.users(id,email,full_name,username,role,branch_id,is_active) VALUES($1,$2,'CI Opening owner',$3,'owner',$4,true)",
        [ownerA,'ci-opening-'+suffix+'@example.invalid','ci-opening-'+suffix,branchA]);
      // CI's pristine role template has no accounting grants. Grant them
      // inside this rollback-only test to simulate a legitimately permitted
      // owner, without changing any production role or bypassing the RPC.
      await db.query(`UPDATE public.roles
        SET permissions='["accounts.view","accounts.manage","accounting.opening_balances.view","accounting.opening_balances.post"]'::jsonb
        WHERE role='owner'`);
      await db.query("INSERT INTO public.products(id,branch_id,name,sale_price) VALUES($1,$2,'Opening product',20)",[productA,branchA]);
      await db.query("INSERT INTO public.raw_materials(id,code,name,branch_id) VALUES($1,$2,'Opening material',$3)",
        [materialA,'CI-OPEN-'+suffix,branchA]);
      await db.query("INSERT INTO public.warehouses(id,branch_id,name) VALUES($1,$2,'Opening warehouse')",
        [warehouseA,branchA]);
      await db.query("INSERT INTO public.inventory_batches(product_id,branch_id,warehouse_id,quantity,unit_cost) VALUES($1,$2,$3,12,7)",
        [productA,branchA,warehouseA]);
      await db.query("INSERT INTO public.raw_material_batches(raw_material_id,branch_id,warehouse_id,quantity,unit_cost) VALUES($1,$2,$3,3,5)",
        [materialA,branchA,warehouseA]);
      await db.query("SELECT set_config('app.register_branch','off',true)");
      await db.query("SELECT set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[ownerA,JSON.stringify({sub:ownerA,role:'authenticated'})]);
      await db.query("SELECT set_config('request.jwt.claim.sub',$1,true)",[ownerA]);
      await db.query("SELECT set_config('request.jwt.claim.role','authenticated',true)");

      const response=await db.query<{r:{success:boolean;finished?:number;raw?:number;total?:number;has_opening?:boolean;can_post?:boolean;error?:string}}>(
        'SELECT public.preview_opening_balances($1) r',[branchA]);
      const diagnostic=await db.query<{uid:string;branch_allowed:boolean;permission:boolean;role:string}>(`
        SELECT auth.uid()::text uid,
          public.user_may_access_branch($1) branch_allowed,
          public.can_permission('accounting.opening_balances.view') permission,
          (SELECT role FROM public.users WHERE id=$2) role`,[branchA,ownerA]);
      expect(response.rows[0].r, JSON.stringify(diagnostic.rows[0])).toMatchObject({
        success:true,finished:84,raw:15,total:99,has_opening:false,can_post:true
      });

      const foreign=await db.query<{r:{success:boolean;error?:string}}>(
        'SELECT public.preview_opening_balances($1) r',[branchB]);
      expect(foreign.rows[0].r).toMatchObject({success:false,error:'NOT_ALLOWED'});

      const journal=await db.query<{n:number}>(
        "SELECT count(*)::int n FROM public.journal_entries WHERE branch_id=$1 AND reference_type='opening'",[branchA]);
      expect(journal.rows[0].n).toBe(0);
      // All writes remain in the CI-only transaction. Broad grants alone and
      // a post key without view cannot reach the opening journal action.
      const asActor = async (sql: string, params: unknown[]) => {
        await db.query("SELECT set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[ownerA,JSON.stringify({sub:ownerA,role:'authenticated'})]);
        await db.query('SET LOCAL ROLE authenticated');
        try { return (await db.query(sql,params)).rows[0].r; }
        finally { await db.query('RESET ROLE'); await db.query("SELECT set_config('app.user_id','',true),set_config('app.jwt','{}',true)"); }
      };
      const setPermissions = async (permissions: string[]) => {
        await db.query("SELECT set_config('app.user_id','',true),set_config('app.jwt','{}',true)");
        await db.query("UPDATE public.roles SET permissions=$1::jsonb WHERE role='owner'", [JSON.stringify(permissions)]);
      };
      const preview = (branch=branchA) => asActor('SELECT public.preview_opening_balances($1) r',[branch]);
      const post = (branch=branchA) => asActor('SELECT public.seed_opening_balances($1) r',[branch]);
      const countTreasury = async () => (await db.query('SELECT count(*)::int n FROM public.treasury_accounts WHERE branch_id=$1',[branchA])).rows[0].n;
      const beforeTreasury = await countTreasury();
      await setPermissions(['accounts.view','accounts.manage']);
      expect(await preview()).toMatchObject({success:false,error:'NOT_ALLOWED'});
      expect(await post()).toMatchObject({success:false,error:'NOT_ALLOWED'});
      await setPermissions(['accounting.opening_balances.post']);
      expect(await post()).toMatchObject({success:false,error:'NOT_ALLOWED'});
      await setPermissions(['accounting.opening_balances.view']);
      expect(await preview()).toMatchObject({success:true,total:99});
      expect(await post()).toMatchObject({success:false,error:'NOT_ALLOWED'});
      expect(await countTreasury()).toBe(beforeTreasury);
      expect((await db.query("SELECT count(*)::int n FROM public.journal_entries WHERE branch_id=$1 AND reference_type='opening'",[branchA])).rows[0].n).toBe(0);
      await setPermissions(['accounting.opening_balances.view','accounting.opening_balances.post']);
      expect(await post(branchB)).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
      expect(await post()).toMatchObject({success:true,finished:84,raw:15,total:99});
      expect(await post()).toMatchObject({success:false,error:'OPENING_ALREADY_EXISTS'});
      const posted = (await db.query(`SELECT je.id, sum(jl.debit)::numeric debit, sum(jl.credit)::numeric credit
        FROM public.journal_entries je JOIN public.journal_entry_lines jl ON jl.journal_entry_id=je.id
        WHERE je.branch_id=$1 AND je.reference_type='opening' GROUP BY je.id`,[branchA])).rows;
      expect(posted).toHaveLength(1);
      expect([Number(posted[0].debit),Number(posted[0].credit)]).toEqual([99,99]);
      expect(await preview()).toMatchObject({success:true,has_opening:true,can_post:false});
    } finally {
      await db.query('ROLLBACK');
    }
  });
  it('does not grant preview RPC to anonymous callers', async () => {
    const {rows}=await db.query<{allowed:boolean}>(
      "SELECT has_function_privilege('anon','public.preview_opening_balances(uuid)','EXECUTE') allowed");
    expect(rows[0].allowed).toBe(false);
  });
});
