import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';

const migration=readFileSync('supabase/migrations/20261213114600_recorded_consumption_breakdown.sql','utf8');
const branch='00000000-0000-0000-0000-000000000001', other='00000000-0000-0000-0000-000000000002';
const actor='00000000-0000-0000-0000-000000000003';
const raw='00000000-0000-0000-0000-000000000011', unit='00000000-0000-0000-0000-000000000012', ready='00000000-0000-0000-0000-000000000013';
const event='00000000-0000-0000-0000-000000000021', order='00000000-0000-0000-0000-000000000022';
const orderItem='00000000-0000-0000-0000-000000000023', product='00000000-0000-0000-0000-000000000024';

describe('isolated PostgreSQL recorded consumption breakdown',()=>{
 const db=new PGlite();
 beforeAll(async()=>{
  await db.exec(`
   CREATE ROLE anon; CREATE ROLE authenticated;
   CREATE SCHEMA auth;
   CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE SQL STABLE AS
    $$ SELECT nullif(current_setting('app.uid',true),'')::uuid $$;
   CREATE FUNCTION public.can_permission(text) RETURNS boolean LANGUAGE SQL STABLE AS
    $$ SELECT CASE WHEN $1='reports.costing' THEN nullif(current_setting('app.costing',true),'')::boolean WHEN $1='history.unlimited' THEN false ELSE true END $$;
   CREATE FUNCTION public.user_may_access_branch(uuid) RETURNS boolean LANGUAGE SQL STABLE AS
    $$ SELECT $1='${branch}'::uuid $$;
   CREATE FUNCTION public.history_clamp_from(date) RETURNS date LANGUAGE SQL STABLE AS $$ SELECT greatest($1,'2026-11-01'::date) $$;
   CREATE FUNCTION public.history_clamp_to(date) RETURNS date LANGUAGE SQL STABLE AS $$ SELECT $1 $$;
   CREATE TABLE public.inventory_ledger (branch_id uuid,raw_material_id uuid,quantity numeric,total_cost numeric,entry_type text,reference_type text,reference_id uuid,created_at timestamptz);
   CREATE TABLE public.inventory_unit_entries (branch_id uuid,unit_id uuid,quantity numeric,unit_cost numeric,entry_type text,reference_type text,created_at timestamptz);
   CREATE TABLE public.order_kitchen_inventory_events (id uuid,branch_id uuid,order_id uuid,order_item_id uuid);
   CREATE TABLE public.order_items (id uuid,order_id uuid,product_id uuid);
   CREATE TABLE public.products (id uuid,branch_id uuid,name text);
   CREATE TABLE public.raw_materials (id uuid,branch_id uuid,name text,code text,unit_id uuid);
   CREATE TABLE public.units (id uuid,name text);
   CREATE TABLE public.inventory_units (id uuid,branch_id uuid,name text,code text,unit_type text);
   ALTER TABLE public.inventory_ledger ENABLE ROW LEVEL SECURITY;
   ALTER TABLE public.inventory_unit_entries ENABLE ROW LEVEL SECURITY;
   CREATE POLICY raw_scope ON public.inventory_ledger TO authenticated USING (public.user_may_access_branch(branch_id));
   CREATE POLICY unit_scope ON public.inventory_unit_entries TO authenticated USING (public.user_may_access_branch(branch_id));
   GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;
   GRANT USAGE ON SCHEMA auth TO authenticated;
   INSERT INTO public.raw_materials VALUES ('${raw}','${branch}','Flour','F',null);
   INSERT INTO public.inventory_units VALUES ('${unit}','${branch}','Sauce','S','manufactured'),('${ready}','${branch}','Water','W','ready');
   INSERT INTO public.products VALUES ('${product}','${branch}','Sandwich');
   INSERT INTO public.order_items VALUES ('${orderItem}','${order}','${product}');
   INSERT INTO public.order_kitchen_inventory_events VALUES ('${event}','${branch}','${order}','${orderItem}');
   INSERT INTO public.inventory_ledger VALUES
    ('${branch}','${raw}',-4,20,'kitchen_send','kitchen_send','${event}','2026-10-31 22:00:00+00'),
    ('${branch}','${raw}',1,5,'kitchen_void','kitchen_send','${event}','2026-11-30 21:59:59+00'),
    ('${branch}','${raw}',-3,0,'sale','sale',null,'2026-11-01 12:00:00+00'),
    ('${branch}','${raw}',-9,50,'waste','waste',null,'2026-11-01 12:00:00+00'),
    ('${branch}','${raw}',-9,50,'sale','sale',null,'2026-10-31 21:59:59+00'),
    ('${branch}','${raw}',-9,50,'sale','sale',null,'2026-11-30 22:00:00+00'),
    ('${other}','${raw}',-9,50,'sale','sale',null,'2026-11-01 12:00:00+00');
   INSERT INTO public.inventory_unit_entries VALUES
    ('${branch}','${unit}',-4,7,'sale','sale','2026-11-01 08:00:00+00'),
    ('${branch}','${unit}',2,7,'refund','sale_refund','2026-11-01 09:00:00+00'),
    ('${branch}','${ready}',-1,100,'sale','sale','2026-11-01 09:00:00+00');
  `);
  await db.exec(migration);
  await db.exec(`SELECT set_config('app.uid','${actor}',false),set_config('app.costing','true',false); SET ROLE authenticated`);
 },15000);
 afterAll(async()=>{await db.close();});

 const run=async (mode:string,p=0,size=100,scope=branch)=>{
  const q=await db.query<{report:unknown}>(`SELECT public.get_recorded_consumption_breakdown($1,'2026-10-31','2026-11-30',$2,$3,$4) report`,[scope,mode,p,size]);
  return q.rows[0].report;
 };
 it('keeps only signed posted raw movements across Cairo boundaries and does not allocate a sale-level reference',async()=>{
  const a=await run('product',0,1),b=await run('product',1,1);
  expect(a).toMatchObject({from:'2026-11-01',to:'2026-11-30',history_unlimited:false,
   summary:{count:2,total:15,unattributed_count:1,zero_cost_movements:1},
   rows:[{item_id:raw,product_id:null,net_quantity:3,consumption_value:0}]});
  expect(b).toMatchObject({summary:{count:2,total:15},
   rows:[{item_id:raw,product_id:product,consumed_quantity:4,returned_quantity:1,net_quantity:3,consumption_value:15}]});
  expect(b).toMatchObject({summary:(a as {summary:unknown}).summary});
 });
 it('computes signed costs from posted manufactured-unit quantities and row costs only',async()=>{
  await expect(run('unit')).resolves.toMatchObject({summary:{count:1,total:14,unattributed_count:0},
   rows:[{item_id:unit,consumed_quantity:4,returned_quantity:2,net_quantity:2,consumption_value:14}]});
 });
 it('fails closed for another branch, invalid mode, absent costing permission and anon',async()=>{
  await expect(run('product',0,100,other)).rejects.toThrow('BRANCH_ACCESS_DENIED');
  await expect(run('invalid')).rejects.toThrow('INVALID_REPORT_OPTIONS');
  await db.exec(`SELECT set_config('app.costing','',false)`);
  await expect(run('product')).rejects.toThrow('PERMISSION_DENIED:reports.costing');
  await db.exec('RESET ROLE; SET ROLE anon');
  await expect(run('product')).rejects.toThrow('permission denied for function');
 });
});
