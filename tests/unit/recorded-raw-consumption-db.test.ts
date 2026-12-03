import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';

const db=new PGlite();
const u=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const expand=(sql:string)=>sql.replace(/@([0-9]+)/g,(_,n)=>`'${u(Number(n))}'`);
type Payload = {rows:Array<Record<string,unknown>>;summary:{count:number;total:number;zero_cost_movements:number;fingerprint:string}};

beforeAll(async()=>{
 await db.exec(expand(`
  CREATE SCHEMA auth;
  CREATE ROLE anon;
  CREATE ROLE authenticated;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT @1::uuid $$;
  CREATE FUNCTION public.history_clamp_from(date) RETURNS date LANGUAGE sql AS $$ SELECT $1 $$;
  CREATE FUNCTION public.history_clamp_to(date) RETURNS date LANGUAGE sql AS $$ SELECT $1 $$;
  CREATE FUNCTION public.user_may_access_branch(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $1=@10::uuid $$;
  CREATE FUNCTION public.can_permission(text) RETURNS boolean LANGUAGE sql AS $$ SELECT $1!='reports.costing' OR current_setting('app.costing',true)='on' $$;
  CREATE TABLE public.inventory_ledger (id bigint GENERATED ALWAYS AS IDENTITY,branch_id uuid,raw_material_id uuid,quantity numeric,total_cost numeric,
    reference_type text,entry_type text,created_at timestamptz);
  CREATE TABLE public.raw_materials(id uuid,branch_id uuid,name text,code text,unit_id uuid);
  CREATE TABLE public.units(id uuid,name text);
  ALTER TABLE public.inventory_ledger ENABLE ROW LEVEL SECURITY;
  CREATE POLICY branch_scope ON public.inventory_ledger FOR SELECT TO authenticated USING (public.user_may_access_branch(branch_id));
  CREATE POLICY history_fence ON public.inventory_ledger AS RESTRICTIVE FOR SELECT TO authenticated USING (quantity<>-777);
  GRANT USAGE ON SCHEMA auth TO authenticated;
  GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;
  INSERT INTO public.raw_materials VALUES (@20,@10,'Flour','FL',@30),(@21,@10,'Zero Cost','Z',@30),(@22,@11,'Other Branch','O',@30);
  INSERT INTO public.units VALUES (@30,'kg');
  INSERT INTO public.inventory_ledger(branch_id,raw_material_id,quantity,total_cost,reference_type,entry_type,created_at) VALUES
   (@10,@20,-99,-999,'sale','sale','2026-09-30 20:59:59Z'),
   (@10,@20,-4,-40.01,'kitchen_send','kitchen_send','2026-09-30 21:00Z'),
   (@10,@20,1,7.31,'kitchen_send','kitchen_void','2026-10-07 12:00Z'),
   (@10,@20,2,10.70,'sale','refund','2026-10-08 12:00Z'),
   (@10,@20,-777,-999,'sale','sale','2026-10-08 12:00Z'),
   (@10,@20,-6,-60,'waste','waste','2026-10-08 12:00Z'),
   (@10,@20,5,17,'purchase','purchase','2026-10-08 12:00Z'),
   (@10,@21,-1,0,'sale','sale','2026-10-08 12:00Z'),
   (@11,@22,-1,-999,'sale','sale','2026-10-08 12:00Z');
 `));
 await db.exec(readFileSync('supabase/migrations/20261203090000_recorded_raw_consumption_report.sql','utf8'));
 await db.exec("SET ROLE authenticated; SET app.costing='on'");
},20000);
afterAll(async()=>{await db.close();});

async function report(from='2026-10-01',to='2026-10-31',size=100,page=0,branch=u(10)){
 return (await db.query<{r:Payload}>('SELECT public.get_recorded_raw_consumption_report($1,$2,$3,$4,$5) r',[branch,from,to,page,size])).rows[0].r;
}

describe('Premier recorded raw consumption contract',()=>{
 it('uses actual recorded signed cost with Cairo boundary, returns and voids, approved zero, and existing RLS',async()=>{
  const m=await report();
  expect(m.rows.find(r=>r.raw_material_id===u(20))).toMatchObject({consumed_quantity:4,returned_quantity:3,net_quantity:1,consumption_value:22});
  expect(m.rows.find(r=>r.raw_material_id===u(21))).toMatchObject({net_quantity:1,consumption_value:0});
  expect(m.summary).toEqual({count:2,total:22,zero_cost_movements:1,fingerprint:expect.stringMatching(/^[a-f0-9]{32}$/)});
 });
 it('supports bounded year extraction and stable pagination, and keeps a return-only period negative',async()=>{
  const y=await report('2026-01-01','2026-12-31',5000);
  const p0=await report('2026-01-01','2026-12-31',1,0);
  const p1=await report('2026-01-01','2026-12-31',1,1);
  expect([...p0.rows,...p1.rows]).toEqual(y.rows);
  expect(p1.summary).toEqual(y.summary);
  await db.exec("RESET ROLE; UPDATE raw_materials SET name='Flour Updated' WHERE name='Flour'; SET ROLE authenticated");
  const changed=await report('2026-01-01','2026-12-31',5000);
  expect(changed.summary.total).toBe(y.summary.total);
  expect(changed.summary.fingerprint).not.toBe(y.summary.fingerprint);
  const returned=await report('2026-10-07','2026-10-08');
  expect(returned.rows.find(r=>r.raw_material_id===u(20))).toMatchObject({net_quantity:-3,consumption_value:-18.01});
 });
 it('denies another branch, missing permission, invalid limit and anonymous execution',async()=>{
  await expect(report(undefined,undefined,100,0,u(11))).rejects.toThrow('BRANCH_ACCESS_DENIED');
  await expect(report(undefined,undefined,5001)).rejects.toThrow('INVALID_REPORT_OPTIONS');
  await db.exec("SET app.costing='off'");
  await expect(report()).rejects.toThrow('PERMISSION_DENIED');
  await db.exec('RESET ROLE; SET ROLE anon');
  await expect(report()).rejects.toThrow('permission denied for function');
 });
});
