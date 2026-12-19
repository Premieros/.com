import {randomUUID} from 'node:crypto';
import {Client,Pool} from 'pg';
import {afterAll,beforeAll,describe,expect,it} from 'vitest';

// A disposable CI PostgreSQL transaction only, never the customer production DB.
const url=process.env.SUPABASE_DB_URL;
const optIn = process.env.PREMIER_ISOLATED_CAPACITY === '1';
const parsed = optIn && url ? new URL(url) : undefined;
const isLocal = optIn &&
  parsed?.protocol === 'postgresql:' && parsed.hostname === '127.0.0.1' &&
  parsed.port === '56478' && !parsed.search && !parsed.hash;
const count=1000;
const nKitchen=Math.floor(count/3);
const cohorts=[30,120,300,550];
const cases=[
 {branches:1,poolSize:12,paceCheckout:false},
 {branches:4,poolSize:12,paceCheckout:false},
 {branches:4,poolSize:24,paceCheckout:false},
 {branches:1,poolSize:24,paceCheckout:false},
 {branches:1,poolSize:12,paceCheckout:true},
];
if(process.env.PREMIER_CAPACITY_REVERSE==='1') cases.reverse();
type Sample={kind:string,admission:number,queued:number,ms:number,service:number,error?:string};
function p95(a:number[]){return Math.round(a.sort((x,y)=>x-y)[Math.ceil(a.length*.95)-1]);}
(isLocal?describe:describe.skip)('Premier disposable mixed capacity comparison',()=>{
 const db=new Client({connectionString:url,connectionTimeoutMillis:5000,statement_timeout:10000});
 beforeAll(async()=>{await db.connect();});
 afterAll(async()=>{await db.end();});
 it.each(cases)('mixed transactions: branches=$branches pool=$poolSize paced=$paceCheckout',async({branches,poolSize,paceCheckout})=>{
  expect(await db.query('select auth.is_ci_stub() ok').then(r=>r.rows[0].ok)).toBe(true);
  async function seed(slot:number) {
  const org=randomUUID(),branch=randomUUID(),warehouse=randomUUID(),user=randomUUID(),product=randomUUID();
  const tag=randomUUID().replace(/-/g,'').slice(0,12);
  const email=`ci-split-${tag}@ci.invalid`;
  await db.query('BEGIN');
  try{
   await db.query("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]'::jsonb,'global',true) on conflict(role) do nothing");
   await db.query("insert into public.organizations(id,name,slug) values($1,'CI Split Payment',$2)",[org,`ci-split-${tag}`]);
   await db.query("insert into public.branches(id,name,is_active,organization_id) values($1,'CI Split Branch',true,$2)",[branch,org]);
   await db.query("insert into auth.users(id,email,created_at,updated_at) values($1,$2,now(),now())",[user,email]);
   await db.query("select set_config('app.register_branch','on',true)");
   await db.query("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI Split Owner','super_admin',$3,true)",[user,email,branch]);
   await db.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true),set_config('app.register_branch','off',true)",[user,JSON.stringify({sub:user,role:'authenticated'})]);
   await db.query("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'CI Split WH',$2,true,true)",[warehouse,branch]);
   await db.query("insert into public.branch_settings(branch_id,tax_enabled,tax_rate,allow_negative_stock) values($1,false,0,false) on conflict(branch_id) do update set tax_enabled=false,tax_rate=0,allow_negative_stock=false,updated_at=now()",[branch]);
   await db.query("select public.seed_account_mappings($1)",[branch]);
   await db.query("insert into public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id) values($1,'CI Split Product',$2,5,20,20,true,'ready',$3)",[product,`CISP-${tag}`,branch]);
   const purchase=await db.query<{result:{success:boolean,error?:string}}>(
     "select public.process_purchase($1,null,$2,$3,5000,0,0,5000,5000,'cash','completed','CI split seed',jsonb_build_array(jsonb_build_object('product_id',$4::text,'quantity',1000,'unit_cost',5,'unit_name','piece','batch_number',$5::text))) result",
     [`PUR-SPLIT-${tag}`,branch,warehouse,product,`B-${tag}`]);
   expect(purchase.rows[0].result?.success,JSON.stringify(purchase.rows[0].result)).toBe(true);

   const kitchenCount=Array.from({length:nKitchen},(_,i)=>i).filter(i=>i%branches===slot).length;
   const category = randomUUID();
   await db.query("update public.branch_settings set remote_kitchen_print_enabled=true where branch_id=$1",[branch]);
   await db.query("insert into public.categories(id,name,branch_id,kitchen_station_id) select $1,'CI Food',$2,id from public.kitchen_stations where branch_id=$2 and code='main'",[category,branch]);
   await db.query("update public.products set category_id=$1 where id=$2",[category,product]);
   const orders=(await db.query("insert into public.orders(order_number,branch_id,order_type,status,cashier_id,subtotal,total) select $1||i,$2,'takeaway','open',$3,20,20 from generate_series(1,$4::int) i returning id",['CAP-'+tag+'-',branch,user,kitchenCount])).rows;
   await db.query("insert into public.order_items(order_id,product_id,quantity,unit_price,total) select unnest($1::uuid[]),$2,1,20,20",[orders.map(o=>o.id),product]);
   const day='2026-11-12';
   const expected={success:true,branch_id:branch,business_date:day,window_start:'2026-11-12T08:00:00Z',window_end:'2026-11-13T00:00:00Z',invoice_count:5,gross_sales:120,cash_sales:70,cash_expenses:8,cash_after_outflows:62,payment_methods:[]};
   await db.query("insert into public.daily_closes(branch_id,business_date,closed_by,report_snapshot) values($1,$2,$3,$4::jsonb)",[branch,day,user,JSON.stringify(expected)]);
   await db.query('COMMIT');
   return {branch,warehouse,user,product,orders,day,expected,tag,kitchenCount};
  } catch(error) {await db.query('ROLLBACK'); throw error;}
  }
  process.stderr.write(`capacity: seeding ${branches} branch(es), pool ${poolSize}, paced=${paceCheckout}\n`);
  const fixtures=[];
  for(let slot=0;slot<branches;slot++) fixtures.push(await seed(slot));
  const pool=new Pool({connectionString:url,max:poolSize,statement_timeout:10000,connectionTimeoutMillis:60000,application_name:'premier_capacity_worker'});
  const sampler=new Client({connectionString:url,application_name:'premier_capacity_sampler',connectionTimeoutMillis:5000,statement_timeout:5000});
  await sampler.connect();
  try {
  process.stderr.write('capacity: warming pool\n');
  const warm=await Promise.all(Array.from({length:poolSize},()=>pool.connect()));
  warm.forEach(c=>c.release());
  const checkoutTotals=Array<number>(branches).fill(0);
  // Diagnostic counterfactual only: one hot-SKU checkout per synthetic branch
  // ahead of the pool. No production queue, database, or transaction changes.
  const lanes=fixtures.map(()=>Promise.resolve());
  let offset=0;
  for(const concurrency of cohorts){
   process.stderr.write(`capacity: burst ${concurrency}\n`);
   const before=performance.now();
   const waits:Record<string,number>={};
   let pending:Promise<unknown>|undefined;
   let sampleFailure:unknown;
   const timer=setInterval(()=>{
     if(pending) return;
     pending=sampler.query("select coalesce(wait_event_type||':'||wait_event,'running') event,count(*)::int n from pg_stat_activity where application_name='premier_capacity_worker' and state='active' group by 1")
      .then(r=>{for(const {event,n} of r.rows) waits[event]=(waits[event]||0)+n;})
      .catch(e=>{sampleFailure=e;}).finally(()=>{pending=undefined;});
   },25);
   const results=await Promise.all(Array.from({length:concurrency},(_,j)=>async function():Promise<Sample>{
      const i=offset+j, group=Math.floor(i/3), slot=group%branches;
      const {branch,warehouse,user,product,orders,day,expected,tag}=fixtures[slot];
   const items=JSON.stringify([{product_id:product,quantity:1,unit_name:'piece',discount_amount:0,modifier_option_ids:[]}]);
   const payments=JSON.stringify([{payment_method:'cash',amount:8},{payment_method:'card',amount:12}]);
   const sql="select public.process_sale_split_idempotent($1,$2,$3,$4,null,$5,20,0,'amount',0,0,20,$6::jsonb,'completed',$7::jsonb,null,'takeaway',null,null,1) result";
      const start=performance.now(), kind=i===999?'report':['checkout','kitchen','report'][i%3];
      let c, queued=0, acquired=0, releaseLane:(()=>void)|undefined;
      let admission=0;
      try{
       if(paceCheckout&&kind==='checkout'){
        const previous=lanes[slot];
        lanes[slot]=new Promise<void>(resolve=>{releaseLane=resolve;});
        await previous;
        admission=performance.now()-start;
       }
       const beforePool=performance.now();
       c=await pool.connect();
       acquired=performance.now();
       queued=acquired-beforePool;
       await c.query('begin');
       await c.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[user,JSON.stringify({sub:user,role:'authenticated'})]);
       await c.query('set local role authenticated');
       if(kind==='checkout'){
        const key='sale:'+randomUUID(),args=[key,'CAP-SALE-'+tag+'-'+i,branch,warehouse,user,payments,items];
        const a=(await c.query(sql,args)).rows[0].result;
        checkoutTotals[slot]++;
        expect(a.success,JSON.stringify(a)).toBe(true);
        if(i%30===0) expect((await c.query(sql,args)).rows[0].result).toMatchObject({success:true,idempotent_replay:true,sale_id:a.sale_id});
       }else if(kind==='kitchen'){
        const args=[orders[Math.floor(group/branches)].id];
        const a=(await c.query("select public.send_to_kitchen_with_branch_print($1,null,true) result",args)).rows[0].result;
        expect(a,JSON.stringify(a)).toMatchObject({success:true,items_sent_count:1,branch_print_handled:true});
        if(i%30===1) expect((await c.query("select public.send_to_kitchen_with_branch_print($1,null,true) result",args)).rows[0].result).toMatchObject({success:true,branch_print_stations:[]});
       }else{
        const a=(await c.query("select public.get_day_closing_report($1,$2::date) result",[branch,day])).rows[0].result;
        expect(a,JSON.stringify(a)).toMatchObject({...expected,snapshot:true});
       }
       await c.query('commit');
       const end=performance.now();
       return {kind,admission,queued,ms:end-start,service:end-acquired};
      }catch(e){await c?.query('rollback').catch(()=>{});return {kind,admission,queued,ms:performance.now()-start,service:0,error:e instanceof Error?e.message:String(e)};}
      finally{c?.release();releaseLane?.();}
    }()));
   clearInterval(timer);
   await pending;
   expect(sampleFailure).toBeUndefined();
   const elapsed=performance.now()-before;
   const observations=Object.fromEntries(['checkout','kitchen','report'].map(kind=>{
    const rows=results.filter(r=>r.kind===kind);
    return [kind,{count:rows.length,p95AdmissionMs:p95(rows.map(r=>r.admission)),p95QueueMs:p95(rows.map(r=>r.queued)),p95InConnectionMs:p95(rows.map(r=>r.service)),p95EndToEndMs:p95(rows.map(r=>r.ms))}];
   }));
   const errors=results.flatMap(r=>r.error?[r.error]:[]);
   process.stdout.write('MIXED_CAPACITY '+JSON.stringify({branches,poolSize,paceCheckout,concurrency,elapsedMs:Math.round(elapsed),opsPerSec:Math.round(concurrency*1000/elapsed),errors:errors.length,waitSamples:waits,observations})+'\n');
   expect(errors.slice(0,3)).toEqual([]);
   offset+=concurrency;
  }
  for(const [slot,{branch,warehouse,product,orders,kitchenCount}] of fixtures.entries()){
   const check=(await db.query("select (select count(*)::int from public.sales where branch_id=$1) sales,(select count(*)::int from public.order_kitchen_inventory_events where order_id=any($4::uuid[])) kitchenEvents,(select count(*)::int from public.cloud_print_jobs where branch_id=$1) prints,(select quantity from public.inventory where warehouse_id=$2 and product_id=$3) stock",[branch,warehouse,product,orders.map(o=>o.id)])).rows[0];
   expect(check).toMatchObject({sales:checkoutTotals[slot],prints:kitchenCount,kitchenevents:kitchenCount});
   expect(Number(check.stock)).toBe(1000-checkoutTotals[slot]);
  }
  process.stdout.write('MIXED_INVARIANTS '+JSON.stringify({branches,poolSize,paceCheckout,completed:offset,checkout:checkoutTotals.reduce((a,b)=>a+b,0),kitchen:nKitchen,reports:offset-nKitchen-checkoutTotals.reduce((a,b)=>a+b,0)})+'\n');
  } finally {await Promise.all([pool.end(),sampler.end()]);}
 },120_000);
});
