import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { expect,it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const local=!!url&&['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname);

// This proof commits fixtures across sessions. Run only after the shared baseline tests.
(local&&process.env.CARTON_NATIVE_COMMIT_FIXTURES_CI_ONLY==='true'?it:it.skip)('uses real Premier stock and journals; serializes independent carton completion sessions',async()=>{
 const [db,a,b]=[0,1,2].map(()=>new Client({connectionString:url}));
 await Promise.all([db.connect(),a.connect(),b.connect()]);
 const q=(sql:string,args:unknown[]=[])=>db.query(sql,args);
 const setUser=async(c:Client,user:string)=>{
  await c.query("select set_config('app.user_id',$1,false),set_config('app.jwt',$2,false)",[user,JSON.stringify({sub:user,role:'authenticated'})]);
 };
 const order=(c:Client,branch:string,action:string,id:string|null,product:string|null,warehouse:string|null,quantity:number|null,waste:unknown[]=[])=>c.query<{r:Record<string,unknown>}>(
   'select public.manage_carton_production($1,$2,$3,$4,$5,$6,$7) r',[branch,action,id,product,warehouse,quantity,JSON.stringify(waste)]);
 try{
  expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
  const [org,otherOrg,branch,other,warehouse,raw1,raw2,product,recipe,admin,viewer,unit,otherWarehouse]=Array.from({length:13},()=>randomUUID());
  const tag=org.slice(0,8);
  await q('BEGIN');
  try {
   await q(`insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]','global',true) on conflict(role) do nothing`);
   await q(`insert into public.organizations(id,name,slug,is_active,business_type,business_profile) values
    ($1,'CI Carton',$1::uuid::text,true,'food_manufacturing','{"preset_key":"carton_manufacturing"}'),
    ($2,'CI Restaurant',$2::uuid::text,true,'restaurant','{"preset_key":"restaurant"}')`,[org,otherOrg]);
   await q("insert into public.branches(id,name,organization_id,is_active) values($1,'CI Carton',$3,true),($2,'CI Restaurant',$4,true)",[branch,other,org,otherOrg]);
   await q("insert into public.warehouses(id,branch_id,name,warehouse_type,is_active) values($1,$3,'CI Shared','general',true),($2,$4,'CI Restaurant','general',true)",[warehouse,otherWarehouse,branch,other]);
   await q("select set_config('app.register_branch','on',true)");
   for(const [id,role] of [[admin,'super_admin'],[viewer,'cashier']]){
    await q('insert into auth.users(id,email) values($1,$2)',[id,id+'@ci.invalid']);
    await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI worker',$3,$4,true)",[id,id+'@ci.invalid',role,branch]);
   }
   await q("select set_config('app.register_branch','off',true)");
   await setUser(db,admin);
   await q("insert into public.products(id,branch_id,name,sku,product_type,is_active) values($1,$2,'CI Finished Carton',$3,'manufactured',true)",[product,branch,'CI-FG-'+tag]);
   await q("insert into public.raw_materials(id,branch_id,code,name,is_active) values($1,$3,$4,'CI board',true),($2,$3,$5,'CI ink',true)",[raw1,raw2,branch,'CI-RM1-'+tag,'CI-RM2-'+tag]);
   await q("insert into public.recipes(id,product_id,branch_id,yield_quantity,is_active) values($1,$2,$3,1,true)",[recipe,product,branch]);
   await q(`insert into public.recipe_items(id,recipe_id,raw_material_id,quantity) values
    ('00000000-0000-4000-8000-000000048501',$1,$2,2),('00000000-0000-4000-8000-000000048502',$1,$3,1)`,[recipe,raw1,raw2]);
   await q("insert into public.raw_material_price_events(raw_material_id,branch_id,unit_cost,reference_number) values($1,$3,2,$4),($2,$3,3,$4)",[raw1,raw2,branch,'CI-PRICE-'+tag]);
   await q("select public.seed_account_mappings($1)",[branch]);
   await q(`insert into public.raw_material_batches(raw_material_id,branch_id,warehouse_id,batch_number,quantity,unit_cost)
    values($1,$2,$3,$4,24,2)`,[raw1,branch,warehouse,'CI-BOARD-'+tag]);
   await q("insert into public.inventory_units(id,code,name,unit_type,branch_id,is_active) values($1,$2,'CI component','manufactured',$3,true)",[unit,'CI-COMP-'+tag,other]);
   await q('COMMIT');
  }catch(error){await q('ROLLBACK');throw error;}

  await setUser(a,admin);await setUser(b,viewer);
  await a.query('SET ROLE authenticated');await b.query('SET ROLE authenticated');
  await expect(order(b,branch,'list',null,null,null,null)).rejects.toThrow('CARTON_PRODUCTION_ACCESS_DENIED');
  await expect(order(a,other,'list',null,null,null,null)).rejects.toThrow('CARTON_PRODUCTION_ACCESS_DENIED');

  const start=(await order(a,branch,'create',null,product,warehouse,10)).rows[0].r;
  expect(start.success).toBe(true);
  const id=String(start.order_id);
  await order(a,branch,'print',id,null,null,null);
  await order(a,branch,'cut',id,null,null,null);
  await q("update public.recipe_items set quantity=99 where recipe_id=$1",[recipe]);
  const waste=[{raw_material_id:raw1,quantity:2,reason:'CI cutting trim'}];
  await expect(order(a,branch,'complete',id,null,null,8,waste)).rejects.toThrow('CARTON_PRODUCTION_POSTING_FAILED');
  expect((await q('select count(*)::int n from public.inventory_ledger where reference_id=$1',[id])).rows[0].n).toBe(0);
  expect((await q('select quantity::float8 q from public.raw_material_batches where raw_material_id=$1 and warehouse_id=$2',[raw1,warehouse])).rows).toEqual([{q:24}]);
  await q(`insert into public.raw_material_batches(raw_material_id,branch_id,warehouse_id,batch_number,quantity,unit_cost)
    values($1,$2,$3,$4,11,3)`,[raw2,branch,warehouse,'CI-INK-'+tag]);
  await setUser(b,admin);
  await b.query("SET statement_timeout='10s'");
  const aPid=(await a.query('select pg_backend_pid() pid')).rows[0].pid;
  const bPid=(await b.query('select pg_backend_pid() pid')).rows[0].pid;
  await a.query('BEGIN');
  let contender:ReturnType<typeof order>|undefined;
  try {
   expect((await order(a,branch,'complete',id,null,null,8,waste)).rows[0].r).toMatchObject({success:true,total_cost:74,unit_cost:9.25});
   contender=order(b,branch,'complete',id,null,null,8,waste);
   void contender.catch(()=>{});
   let blocked=false;
   for(let i=0;i<75&&!blocked;i++){
    blocked=(await q('select $1=any(pg_blocking_pids($2)) ok',[aPid,bPid])).rows[0].ok;
    if(!blocked)await new Promise(r=>setTimeout(r,25));
   }
   expect(blocked).toBe(true);
   await a.query('COMMIT');
  } finally {await a.query('ROLLBACK');}
  expect((await contender)?.rows[0].r).toMatchObject({success:true,already_completed:true,total_cost:74});
  expect((await q("select quantity::float8 q from public.inventory where product_id=$1 and warehouse_id=$2",[product,warehouse])).rows).toEqual([{q:8}]);
  expect((await q(`select count(distinct j.id)::int journals,sum(l.debit-l.credit)::float8 balance,
    sum(l.debit) filter(where l.account_id=public.resolve_account_key($2,'inventory_fg'))::float8 finished
    from public.journal_entries j join public.journal_entry_lines l on l.journal_entry_id=j.id
    where j.reference_id=$1 and j.reference_type='production'`,[id,branch])).rows)
    .toEqual([{journals:1,balance:0,finished:74}]);
  expect((await q("select count(*)::int n from public.production_waste where order_id=$1",[id])).rows[0].n).toBe(1);
 }finally{await Promise.all([db.end(),a.end(),b.end()]);}
},30000);
