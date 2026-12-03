import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { expect,it } from 'vitest';
const url=process.env.SUPABASE_DB_URL;
const local=!!url&&['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname);

(local?it:it.skip)('reclassifies a paid single tender only on an explicitly granted same-organization branch',async()=>{
 const db=new Client({connectionString:url});
 await db.connect();
 const q=(sql:string,args:unknown[]=[])=>db.query(sql,args);
 const rpc=async(sql:string,args:unknown[]=[]) => (await q(sql,args)).rows[0].result;
 try {
  expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
  await q('BEGIN');
  const org=randomUUID(),foreignOrg=randomUUID(),home=randomUUID(),granted=randomUUID(),foreign=randomUUID(),inactive=randomUUID();
  const admin=randomUUID(),actor=randomUUID();
  await q("insert into public.organizations(id,name,slug) values($1,'Correction Org',$1::uuid::text),($2,'Foreign Org',$2::uuid::text)",[org,foreignOrg]);
  await q("insert into public.branches(id,name,organization_id,is_active) values($1,'Home',$5,true),($2,'Granted',$5,true),($3,'Foreign',$6,true),($4,'Inactive',$5,true)",[home,granted,foreign,inactive,org,foreignOrg]);
  await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]','global',true) on conflict(role) do nothing");
  await q("select set_config('app.register_branch','on',true)");
  for (const [id,role] of [[admin,'super_admin'],[actor,'cashier']] as const) {
   const mail=id+'@ci.invalid';
   await q('insert into auth.users(id,email) values($1,$2)',[id,mail]);
   await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI operator',$3,$4,true)",[id,mail,role,home]);
  }
  await q("update public.roles set permissions=(coalesce(permissions,'[]'::jsonb)-'approvals.override')||$1::jsonb where role='cashier'",[JSON.stringify(['sales.payment.receive','sales.view'])]);
  await q("select set_config('app.register_branch','off',true)");
  const claimant=(id:string)=>q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[id,JSON.stringify({sub:id,role:'authenticated'})]);
  const asUser=async(id:string,sql:string,args:unknown[])=>{
   await claimant(id); await q('SET LOCAL ROLE authenticated');
   try{return await rpc(sql,args);} finally{await q('RESET ROLE');}
  };
  await claimant(admin);
  const makeSale=async(branch:string,method='cash')=>{
   const id=randomUUID();
   await q("insert into public.sales(id,branch_id,cashier_id,invoice_number,subtotal,total,paid_amount,payment_method,status) values($1,$2,$3,$4,20,20,20,$5,'completed')",[id,branch,admin,'CI-'+id,method]);
   return id;
  };
  const primarySale=await makeSale(home),sale=await makeSale(granted),foreignSale=await makeSale(foreign),inactiveSale=await makeSale(inactive),splitSale=await makeSale(granted,'split'),ambiguousSale=await makeSale(granted);
  await q('update public.branches set is_active=false where id=$1',[inactive]);
  await q("insert into public.sale_payments(sale_id,branch_id,payment_method,amount,created_by) values($1,$2,'cash',10,$3),($1,$2,'card',10,$3)",[ambiguousSale,granted,admin]);

  const change=(who:string,id:string,payment='card')=>asUser(who,"select public.change_sale_payment_method($1,$2,null) result",[id,payment]);
  const grant=(branches:string[])=>asUser(admin,'select public.set_user_branch_access($1,$2::uuid[]) result',[actor,branches]);
  const beforeNoGrant=await change(actor,sale);
  expect(beforeNoGrant).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
  expect(await change(actor,primarySale,'cash')).toMatchObject({success:true,unchanged:true});
  expect(await change(admin,foreignSale,'cash')).toMatchObject({success:true,unchanged:true});

  expect(await grant([home,granted,foreign,inactive])).toMatchObject({success:true});
  expect(await change(actor,foreignSale)).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
  expect(await change(actor,inactiveSale)).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
  expect(await change(actor,sale,'credit')).toMatchObject({success:false,error:'UNSUPPORTED_PAYMENT_METHOD'});
  expect(await change(actor,splitSale)).toMatchObject({success:false,error:'CURRENT_PAYMENT_METHOD_NOT_RECLASSIFIABLE'});
  expect(await change(actor,ambiguousSale)).toMatchObject({success:false,error:'CURRENT_PAYMENT_METHOD_NOT_RECLASSIFIABLE'});
  expect(await change(actor,sale)).toMatchObject({success:false,error:'APPROVAL_REQUIRED'});
  const requested=await asUser(actor,"select public.request_manager_approval('change_payment_method','sale',$1,jsonb_build_object('new_method','card'),'Synthetic correction approval') result",[sale]);
  expect(requested).toMatchObject({success:true,status:'pending'});
  expect((await q('select branch_id from public.approval_requests where id=$1',[requested.request_id])).rows[0].branch_id).toBe(granted);
  expect(await asUser(admin,"select public.decide_manager_approval($1,true,'Synthetic authorized approval') result",[requested.request_id])).toMatchObject({success:true,status:'approved'});
  expect(await change(actor,sale,'transfer')).toMatchObject({success:false,error:'APPROVAL_REQUIRED'});

  await claimant(admin);
  await q('select public.seed_account_mappings($1)',[granted]);
  const shift=randomUUID();
  await q("insert into public.shifts(id,branch_id,cashier_id,opening_amount,status) values($1,$2,$3,0,'open')",[shift,granted,actor]);
  await q("insert into public.shift_operations(shift_id,operation_type,amount,payment_method,reference_type,reference_id,created_by) values($1,'sale',20,'cash','sale',$2,$3)",[shift,sale,actor]);
  const originalJournal=await rpc(`select public._post_journal_entry($1,'sale',$2,'Synthetic receipt','Synthetic original collection',
   '[{"account_key":"cash","debit":20,"credit":0},{"account_key":"revenue","debit":0,"credit":20}]'::jsonb) result`,[granted,sale]);
  expect(originalJournal).toBeTruthy();
  const originalRows=async()=>(await q('select to_jsonb(l) snapshot from public.journal_entry_lines l where l.journal_entry_id=$1 order by id',[originalJournal])).rows;
  const frozenRows=await originalRows();
  expect(frozenRows).toHaveLength(2);
  const snapshot=async()=>(await q("select id,invoice_number,branch_id,subtotal,total,paid_amount,refunded_amount from public.sales where id=$1",[sale])).rows[0];
  const before=await snapshot();

  await q("update public.roles set permissions=permissions-'sales.payment.receive' where role='cashier'");
  expect(await change(actor,sale)).toMatchObject({success:false,error:'PERMISSION_DENIED'});
  await claimant(admin);
  await q("update public.roles set permissions=permissions||$1::jsonb where role='cashier'",[JSON.stringify(['sales.payment.receive'])]);
  expect(await grant([home])).toMatchObject({success:true});
  expect(await change(actor,sale)).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
  expect((await q('select status from public.approval_requests where id=$1',[requested.request_id])).rows[0].status).toBe('approved');
  expect(await grant([home,granted])).toMatchObject({success:true});
  const result=await change(actor,sale);
  expect(result).toMatchObject({success:true,append_only_accounting:true,payment_method:'card',reclassification_journal_id:expect.any(String)});
  expect(await snapshot()).toEqual(before);
  expect(await originalRows()).toEqual(frozenRows);
  expect((await q("select amount::float8,payment_method from public.shift_operations where shift_id=$1 and reference_id=$2",[shift,sale])).rows).toEqual([{amount:20,payment_method:'card'}]);
  expect((await q('select status from public.approval_requests where id=$1',[requested.request_id])).rows[0].status).toBe('consumed');
  expect(await change(actor,sale)).toMatchObject({success:true,unchanged:true});
  const totals=(await q(`select count(distinct j.id)::int journals,
   sum(l.debit-l.credit)::float8 balance,
   coalesce(sum(l.debit-l.credit) filter(where l.account_id=public.resolve_account_key($3,'cash')),0)::float8 cash,
   coalesce(sum(l.debit-l.credit) filter(where l.account_id=public.resolve_account_key($3,'bank')),0)::float8 bank
   from public.journal_entries j join public.journal_entry_lines l on l.journal_entry_id=j.id
   where j.id in ($1,$2)`,[originalJournal,result.reclassification_journal_id,granted])).rows[0];
  expect(totals).toEqual({journals:2,balance:0,cash:0,bank:20});
  expect((await q('select count(*)::int n from private.sale_payment_method_changes where sale_id=$1',[sale])).rows[0].n).toBe(1);
  expect((await q('select count(*)::int n from public.sale_payments where sale_id=$1',[sale])).rows[0].n).toBe(0);
 }finally{await q('ROLLBACK');await db.end();}
},20000);
