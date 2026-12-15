import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {afterAll,beforeAll,describe,expect,it} from 'vitest';

// This rehearsal commits generated fixtures across transaction boundaries.
// Only the exact disposable loopback instance created by the rehearsal may run it.
const url=process.env.SUPABASE_DB_URL;
const expected='postgresql://postgres@127.0.0.1:55479/postgres';
const enabled=url===expected && process.env.PREMIER_LATE_REHEARSAL==='disposable';
(enabled?describe:describe.skip)('historical dashboard receives late finance effects',()=>{
 const db=new Client({connectionString:expected});
 beforeAll(async()=>{await db.connect();});
 afterAll(async()=>{await db.end();});
 it('keeps a saved cutoff observation separate from live sale mutations',async()=>{
  const org=randomUUID(),branch=randomUUID(),warehouse=randomUUID(),user=randomUUID(),product=randomUUID();
  const tag=randomUUID().replace(/-/g,'').slice(0,12),key='sale:'+randomUUID();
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
     "select public.process_purchase($1,null,$2,$3,25,0,0,25,25,'cash','completed','CI split seed',jsonb_build_array(jsonb_build_object('product_id',$4::text,'quantity',5,'unit_cost',5,'unit_name','piece','batch_number',$5::text))) result",
     [`PUR-SPLIT-${tag}`,branch,warehouse,product,`B-${tag}`]);
   expect(purchase.rows[0].result?.success,JSON.stringify(purchase.rows[0].result)).toBe(true);
   const invoice=`SPLIT-${tag}`;
   // Existing branches have no enrollment row; emulate a branch predating the migration.
   const issuedInvoice='#101';
   const items=JSON.stringify([{product_id:product,quantity:1,unit_name:'piece',discount_amount:0,modifier_option_ids:[]}]);
   const payments=JSON.stringify([{payment_method:'cash',amount:8},{payment_method:'card',amount:12}]);
   const sql=`select public.process_sale_split_idempotent(
     $1,$2,$3,$4,null,$5,20,0,'amount',0,0,20,$6::jsonb,'completed',$7::jsonb,
     null,'takeaway',null,null,1) result`;
   const params=[key,invoice,branch,warehouse,user,payments,items];
   // No sale and no inventory deduction when split collections do not match.
   const invalid=await db.query<{result:{success?:boolean,error?:string}}>(sql,
    ['sale:'+randomUUID(),`BAD-${tag}`,branch,warehouse,user,
     JSON.stringify([{payment_method:'cash',amount:8},{payment_method:'card',amount:11}]),items]);
   expect(invalid.rows[0].result?.success).not.toBe(true);
   expect(invalid.rows[0].result?.error).toBe('SPLIT_PAYMENT_TOTAL_MISMATCH');
   const initial=await db.query<{result:{success?:boolean,error?:string,sale_id?:string,invoice_number?:string}}>(sql,params);
   expect(initial.rows[0].result?.success,JSON.stringify(initial.rows[0].result)).toBe(true);
   const saleId=initial.rows[0].result.sale_id;
   expect(saleId).toBeTruthy();
   expect(initial.rows[0].result.invoice_number).toBe(issuedInvoice);

   const employee=randomUUID(), creditSale=randomUUID();
   await db.query("insert into public.customers(id,branch_id,name,customer_type) values($1,$2,'CI late credit employee','employee')",[employee,branch]);
   await db.query("insert into public.sales(id,branch_id,invoice_number,customer_id,payment_method,total,paid_amount,status) values($1,$2,$3,$4,'credit',40,0,'completed')",[creditSale,branch,'CREDIT-'+tag,employee]);
   const start=(await db.query("select (min(created_at)-interval '1 second')::text start from public.sales where branch_id=$1",[branch])).rows[0].start;
   const cutoff=(await db.query("select clock_timestamp()::text cutoff")).rows[0].cutoff;
   // Store exact microsecond boundaries as text, not JS Date.
   const previous=async () => (await db.query(`select public.get_dashboard_sales_snapshot(
      $1, $3::timestamptz + interval '1 microsecond', clock_timestamp(),
      $2::timestamptz, $3::timestamptz, 'hour', 'Africa/Cairo') snapshot`,[branch,start,cutoff])).rows[0].snapshot;
   const readAs=async (actor:string)=>{
    await db.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[actor,JSON.stringify({sub:actor,role:'authenticated'})]);
    await db.query('SET LOCAL ROLE authenticated');
    const result=await previous();
    await db.query('RESET ROLE');
    return result;
   };
   const outsider=randomUUID(), outsideBranch=randomUUID(), outsideOrg=randomUUID();
   await db.query("insert into public.organizations(id,name,slug) values($1,'CI Other Org',$2)",[outsideOrg,'ci-late-outsider-'+tag]);
   await db.query("insert into public.branches(id,name,is_active,organization_id) values($1,'CI Other Branch',true,$2)",[outsideBranch,outsideOrg]);
   await db.query("insert into auth.users(id,email) values($1,$2)",[outsider,'outside-'+email]);
   await db.query("select set_config('app.register_branch','on',true)");
   await db.query("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI Other Manager','branch_manager',$3,true)",[outsider,'outside-'+email,outsideBranch]);
   await db.query("select set_config('app.register_branch','off',true)");
   expect((await readAs(outsider)).previous).toEqual({orders:0,sales:0,payments:0,returns:0,discounts:0});
   const capture=await readAs(user);
   expect(capture.previous).toEqual({orders:2,sales:60,payments:20,returns:0,discounts:0});
   await db.query("create temp table immutable_cutoff_observation(value jsonb not null) on commit preserve rows");
   await db.query("insert into immutable_cutoff_observation values($1::jsonb)",[JSON.stringify(capture.previous)]);
   await db.query('COMMIT');
   await db.query('BEGIN');
   await db.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[user,JSON.stringify({sub:user,role:'authenticated'})]);
   const payment=(await db.query("select public.receive_payment($1,$2,15,'cash',$3,'CI late selected collection') result",[employee,branch,creditSale])).rows[0].result;
   expect(payment?.success,JSON.stringify(payment)).toBe(true);
   const recognized=(await db.query("select amount::int amount,created_at > $2::timestamptz after_cutoff from public.customer_payments where sale_id=$1",[creditSale,cutoff])).rows;
   expect(recognized).toEqual([{amount:15,after_cutoff:true}]);
   const afterCollection=await readAs(user);
   expect(afterCollection.previous).toEqual({orders:2,sales:60,payments:35,returns:0,discounts:0});
   const item=(await db.query("select id from public.sale_items where sale_id=$1",[saleId])).rows[0].id;
   const refund=(await db.query("select public.process_refund($1,$2::jsonb,'CI late split refund') result",[saleId,JSON.stringify([{sale_item_id:item,quantity:1}])])).rows[0].result;
   expect(refund?.success,JSON.stringify(refund)).toBe(true);
   expect(refund.split_refund).toBe(true);
   const afterRefund=await readAs(user);
   expect(afterRefund.previous).toEqual({orders:2,sales:40,payments:15,returns:20,discounts:0});
   expect((await readAs(outsider)).previous).toEqual({orders:0,sales:0,payments:0,returns:0,discounts:0});
   const refundBooked=(await db.query("select count(*)::int booked from public.journal_entries where branch_id=$1 and reference_type='refund_split_tender_reclass' and created_at > $2::timestamptz",[branch,cutoff])).rows[0].booked;
   expect(refundBooked).toBe(1);
   expect(afterRefund.current).toMatchObject({orders:0,sales:0,payments:0,returns:0});
   expect((await db.query('select value from immutable_cutoff_observation')).rows[0].value).toEqual(capture.previous);
   console.log('PASS: late collection and split refund mutate the exact previous window, but not the stored cutoff observation');
  }finally{await db.query('ROLLBACK');}
 },30000);
});
