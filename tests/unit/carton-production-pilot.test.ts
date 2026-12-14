import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {afterAll,beforeAll,expect,it} from 'vitest';

const sql=readFileSync('supabase/migrations/20261214090000_carton_production_pilot.sql','utf8');
const ids=Array.from({length:12},(_,i)=>'00000000-0000-0000-0000-'+String(i+1).padStart(12,'0'));
const [org,branch,other,prod,warehouse,recipe,raw1,raw2,actor,ordinary]=ids;
const db=new PGlite();
beforeAll(async()=>{
 await db.exec(`
 CREATE ROLE anon; CREATE ROLE authenticated;
 CREATE SCHEMA private; CREATE SCHEMA auth;
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${actor}'::uuid $$;
 CREATE FUNCTION public.is_pos_admin() RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
 CREATE FUNCTION public.can_permission(text) RETURNS boolean LANGUAGE sql AS $$SELECT current_setting('app.manage',true)='on'$$;
 CREATE FUNCTION public.user_may_access_branch(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT $1='${branch}'::uuid$$;
 CREATE TABLE public.organizations(id uuid primary key,business_profile jsonb,business_type text,is_active boolean default true);
 CREATE TABLE public.branches(id uuid primary key,organization_id uuid,is_active boolean default true);
 CREATE TABLE public.products(id uuid primary key,branch_id uuid,name text,is_active boolean default true);
 CREATE TABLE public.warehouses(id uuid primary key,branch_id uuid,is_active boolean default true);
 CREATE TABLE public.recipes(id uuid primary key,product_id uuid,branch_id uuid,yield_quantity numeric,is_active boolean default true,updated_at timestamptz default now());
 CREATE TABLE public.recipe_items(id uuid primary key default gen_random_uuid(),recipe_id uuid,raw_material_id uuid,quantity numeric);
 CREATE TABLE public.raw_materials(id uuid primary key,branch_id uuid,is_active boolean default true);
 CREATE TABLE public.production_orders(id uuid primary key default gen_random_uuid(),order_number text default 'P-1',product_id uuid,branch_id uuid,warehouse_id uuid,quantity numeric,batch_number text default 'B',status text default 'planned',total_cost numeric default 0,created_at timestamptz default now(),completed_at timestamptz);
 CREATE TABLE public.production_waste(order_id uuid,branch_id uuid,raw_material_id uuid,quantity numeric,reason text);
 CREATE TABLE public.movements(material uuid,amount numeric,kind text);
 CREATE TABLE public.posted_journals(amount numeric);
 CREATE FUNCTION public.create_production_order(uuid,uuid,uuid,numeric) RETURNS jsonb LANGUAGE sql AS $$
   WITH row AS (INSERT INTO public.production_orders(product_id,branch_id,warehouse_id,quantity) VALUES($1,$2,$3,$4) RETURNING id)
   SELECT jsonb_build_object('success',true,'order_id',id) FROM row
 $$;
 CREATE FUNCTION private.apply_unified_raw_movement_v1(uuid,uuid,uuid,uuid,numeric,text,text,uuid,text,uuid,boolean) RETURNS jsonb LANGUAGE plpgsql AS $$
 BEGIN
  INSERT INTO public.movements VALUES ($4,$5,$6);
  -- Intentionally return a late shortage after recording a movement.
  RETURN jsonb_build_object('success',true,'shortage',CASE WHEN $4='${raw2}'::uuid AND current_setting('app.short',true)='on' THEN 1 ELSE 0 END,'total_cost',abs($5)*2);
 END $$;
 CREATE FUNCTION public._product_inv_add(uuid,uuid,uuid,numeric,numeric,text,date,date,text,text,uuid,text,uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
 BEGIN INSERT INTO public.movements VALUES ($1,$4,'output'); RETURN '{"success":true}'::jsonb; END $$;
 CREATE FUNCTION public._post_journal_entry(uuid,text,uuid,text,text,jsonb) RETURNS uuid LANGUAGE plpgsql AS $$
 BEGIN INSERT INTO public.posted_journals VALUES (($6->0->>'debit')::numeric); RETURN gen_random_uuid(); END $$;
 INSERT INTO public.organizations VALUES ('${org}','{"preset_key":"carton_manufacturing"}',null,true),('${ordinary}','{}','restaurant',true);
 INSERT INTO public.branches VALUES ('${branch}','${org}',true),('${other}','${ordinary}',true);
 INSERT INTO public.products VALUES ('${prod}','${branch}','Carton',true);
 INSERT INTO public.warehouses VALUES ('${warehouse}','${branch}',true);
 INSERT INTO public.recipes(id,product_id,branch_id,yield_quantity) VALUES ('${recipe}','${prod}','${branch}',1);
 INSERT INTO public.raw_materials VALUES ('${raw1}','${branch}',true),('${raw2}','${branch}',true);
 INSERT INTO public.recipe_items(id,recipe_id,raw_material_id,quantity) VALUES ('${org}','${recipe}','${raw1}',2),('${branch}','${recipe}','${raw2}',1);
 SELECT set_config('app.manage','on',false)
 `);
 await db.exec(sql);
},15000);
afterAll(async()=>{await db.close();});
const invoke=async(action:string,o:string|null=null,q:number|null=null,waste:unknown[]=[],scope=branch)=>{
 const x=await db.query<{r:Record<string,unknown>}>('select public.manage_carton_production($1,$2,$3,$4,$5,$6,$7) r',[scope,action,o,prod,warehouse,q,JSON.stringify(waste)]);
 return x.rows[0].r;
};
it('guards role and branch; freezes the recipe; atomically rolls back shortages and posts output once',async()=>{
 await expect(invoke('list',null,null,[],other)).rejects.toThrow('CARTON_PRODUCTION_ACCESS_DENIED');
 await db.exec("SELECT set_config('app.manage','off',false)");
 await expect(invoke('list')).rejects.toThrow('CARTON_PRODUCTION_ACCESS_DENIED');
 await db.exec("SELECT set_config('app.manage','on',false)");
 const id=(await invoke('create',null,10)).order_id as string;
 await expect(invoke('complete',id,8)).rejects.toThrow('INVALID_CARTON_PHASE');
 await expect(invoke('cut',id)).rejects.toThrow('INVALID_CARTON_PHASE');
 await invoke('print',id); await invoke('cut',id);
 await expect(db.query<{r:unknown}>('select public.complete_production_order($1) r',[id])).resolves.toMatchObject({rows:[{r:{error:'CARTON_COMPLETION_REQUIRES_WORKFLOW'}}]});

 await db.exec("UPDATE public.recipe_items SET quantity=99; SELECT set_config('app.short','on',false)");
 const waste=[{raw_material_id:raw1,quantity:2,reason:'Spoilage'}];
 await expect(invoke('complete',id,8,waste)).rejects.toThrow('CARTON_PRODUCTION_POSTING_FAILED');
 expect((await db.query('select * from public.movements')).rows).toHaveLength(0);
 expect((await db.query('select * from public.posted_journals')).rows).toHaveLength(0);

 await db.exec("SELECT set_config('app.short','off',false)");
 const replies=await Promise.all([invoke('complete',id,8,waste),invoke('complete',id,8,waste)]);
 expect(replies.filter(r=>r.already_completed)).toHaveLength(1);
 expect(replies.every(r=>r.success===true)).toBe(true);
 await expect(invoke('complete',id,7,waste)).rejects.toThrow('CARTON_COMPLETION_ALREADY_POSTED');
 const movements=(await db.query<{material:string,amount:string,kind:string}>('select material,amount::text,kind from public.movements order by public.movements.amount,kind,material')).rows;
 expect(movements.map(r=>[r.material,Number(r.amount),r.kind])).toEqual([[raw1,-20,'production'],[raw2,-10,'production'],[raw1,-2,'waste'],[product,8,'output']]);
 expect((await db.query('select amount::int from public.posted_journals')).rows).toEqual([{amount:64}]);
 expect(await invoke('list')).toMatchObject({orders:[{phase:'completed',planned_quantity:10,actual_quantity:8,total_cost:64}]});
},15000);
