import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { expect, it } from 'vitest';

const url = process.env.SUPABASE_DB_URL;
const local = Boolean(url && ['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname));
// Commits synthetic fixtures only on the disposable CI database, after baseline.
(local && process.env.POS_BARCODE_NATIVE_COMMIT_FIXTURES_CI_ONLY === 'true' ? it : it.skip)('serializes native direct product creation and manual batch in both directions while independent branches remain available', async () => {
 const [db,a,b]=[0,1,2].map(()=>new Client({connectionString:url}));
 await Promise.all([db.connect(),a.connect(),b.connect()]);
 const q=(sql:string,args:unknown[]=[])=>db.query(sql,args);
 const user=async(c:Client,actor:string)=>{
  await c.query("select set_config('app.user_id',$1,false),set_config('app.jwt',$2,false)",[actor,JSON.stringify({sub:actor,role:'authenticated'})]);
 };
 const [org,branch,other,cat,cat2,admin]=Array.from({length:6},()=>randomUUID());
 const code1='00071',code2='00072';
 const batch=(c:Client,target:string,category:string,code:string,request=randomUUID())=>c.query('select public.create_manual_product_batch($1,$2,$3::jsonb) result',[target,request,JSON.stringify([{name:'CI native batch',price:3.25,category_id:category,barcode:code}])]);
 const direct=(c:Client,target:string,category:string,code:string)=>c.query("select public.create_product(p_name=>'CI native direct',p_branch_id=>$1,p_category_id=>$2,p_barcode=>$3,p_sale_price=>4) result",[target,category,code]);
 try{
  expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
  await q('BEGIN');
  try{
   await q("INSERT INTO public.organizations(id,name,slug,is_active) VALUES($1,'CI native barcode',$2,true)",[org,'ci-native-barcode-'+org]);
   await q("INSERT INTO public.branches(id,name,organization_id,is_active) VALUES($1,'CI native barcode A',$3,true),($2,'CI native barcode B',$3,true)",[branch,other,org]);
   await q("SELECT set_config('app.register_branch','on',true)");
   await q("INSERT INTO auth.users(id,email) VALUES($1,$2)",[admin,admin+'@ci.invalid']);
   await q("INSERT INTO public.users(id,email,full_name,username,role,is_active) VALUES($1,$2,'CI barcode administrator',$3,'super_admin',true)",[admin,admin+'@ci.invalid','ci-'+admin.slice(0,10)]);
   await q("SELECT set_config('app.register_branch','off',true)");
   await q("INSERT INTO public.categories(id,branch_id,name) VALUES($1,$3,'CI category A'),($2,$4,'CI category B')",[cat,cat2,branch,other]);
   await q('COMMIT');
  }catch(error){await q('ROLLBACK');throw error;}
  await Promise.all([user(a,admin),user(b,admin)]);
  await a.query('SET ROLE authenticated');await b.query('SET ROLE authenticated');
  await a.query("SET statement_timeout='10s'");await b.query("SET statement_timeout='10s'");
  for(const target of [branch,other]) expect((await a.query("select public.enable_pos_barcode_guard($1,$1,'ENABLE_POS_BARCODE_GUARD') result",[target])).rows[0].result).toMatchObject({success:true,enabled:true});
  const aPid=(await a.query('select pg_backend_pid() pid')).rows[0].pid,bPid=(await b.query('select pg_backend_pid() pid')).rows[0].pid;
  const awaitBlocked=async()=>{
   let blocked=false;
   for(let n=0;n<100&&!blocked;n++){
    blocked=(await q('select $1=any(pg_blocking_pids($2)) ok',[aPid,bPid])).rows[0].ok;
    if(!blocked)await new Promise(resolve=>setTimeout(resolve,25));
   }
   expect(blocked).toBe(true);
  };
  // Direct create acquires the same branch guard; a concurrent batch waits,
  // then returns a structured duplicate refusal and writes no receipt/product.
  const rejectedRequest=randomUUID();
  await a.query('BEGIN');
  let waiter:ReturnType<typeof batch>|undefined;
  try{
   expect((await direct(a,branch,cat,code1)).rows[0].result).toMatchObject({success:true});
   waiter=batch(b,branch,cat,code1,rejectedRequest);void waiter.catch(()=>{});
   await awaitBlocked();
   await a.query('COMMIT');
  }finally{await a.query('ROLLBACK');}
  expect((await waiter)?.rows[0].result).toMatchObject({success:false,error:'DUPLICATE_BARCODE'});
  expect((await q('select count(*)::int n from private.manual_product_batch_receipts where branch_id=$1 and request_id=$2',[branch,rejectedRequest])).rows[0].n).toBe(0);
  // Batch acquires the same guard before canonical create. The direct contender
  // must not create a second owner; the original saved batch receipt remains.
  const successfulRequest=randomUUID();
  await a.query('BEGIN');
  let contender:Promise<{success:boolean;error?:unknown}>|undefined;
  try{
   expect((await batch(a,branch,cat,code2,successfulRequest)).rows[0].result).toMatchObject({success:true});
   contender=direct(b,branch,cat,code2).then(result=>result.rows[0].result, error=>({success:false,error}));
   await awaitBlocked();
   await a.query('COMMIT');
  }finally{await a.query('ROLLBACK');}
  expect(await contender).toMatchObject({success:false});
  expect((await q("select code,count(*)::int n from private.pos_barcode_registry where branch_id=$1 and code=ANY($2::text[]) group by code order by code",[branch,[code1,code2]])).rows).toEqual([{code:code1,n:1},{code:code2,n:1}]);
  expect((await q("select barcode,count(*)::int n from public.products where branch_id=$1 and barcode=ANY($2::text[]) group by barcode order by barcode",[branch,[code1,code2]])).rows).toEqual([{barcode:code1,n:1},{barcode:code2,n:1}]);
  expect((await q('select count(*)::int n from private.manual_product_batch_receipts where branch_id=$1 and request_id=$2',[branch,successfulRequest])).rows[0].n).toBe(1);
  expect((await batch(b,other,cat2,code1)).rows[0].result).toMatchObject({success:true});
  expect((await q("select count(*)::int n from public.inventory_ledger where branch_id IN ($1,$2)",[branch,other])).rows[0].n).toBe(0);
 }finally{
  await Promise.allSettled([a.query('ROLLBACK'),b.query('ROLLBACK'),db.query('ROLLBACK')]);
  await Promise.all([db.end(),a.end(),b.end()]);
 }
},45000);
