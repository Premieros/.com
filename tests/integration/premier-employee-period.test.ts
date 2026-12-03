import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { expect, it } from 'vitest';

it('reconciles posted employee activity and protects branch and historical authority', async () => {
 const url=process.env.SUPABASE_DB_URL;
 if(!url||!['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname)) throw new Error('Owned local PostgreSQL required');
 const pg=new Client({connectionString:url});
 await pg.connect();
 const q=(sql:string,p:unknown[]=[])=>pg.query(sql,p);
 try {
  expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
  await q('BEGIN');
  const org=randomUUID(),branch=randomUUID(),foreign=randomUUID(),employee=randomUUID(),missing=randomUUID(),otherPerson=randomUUID(),actor=randomUUID();
  const july='2026-07-01',aug='2026-08-01',augEnd='2026-08-31',sept='2026-09-01';
  await q("insert into public.organizations(id,name,slug) values($1,'Synthetic employee movements',$2)",[org,org]);
  await q("insert into public.branches(id,name,is_active,organization_id) values($1,'Movement branch',true,$3),($2,'Foreign branch',true,$3)",[branch,foreign,org]);
  await q("insert into auth.users(id,email) values($1,$2)",[actor,actor+'@ci.invalid']);
  await q("select set_config('app.register_branch','on',true)");
  await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI Branch Manager','branch_manager',$3,true)",[actor,actor+'@ci.invalid',branch]);
  await q("update public.roles set permissions=coalesce(permissions,'[]'::jsonb)||'[\"accounts.view\",\"history.unlimited\"]'::jsonb where role='branch_manager'");
  await q("select set_config('app.register_branch','off',true),set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[actor,JSON.stringify({sub:actor,role:'authenticated'})]);
  await q("insert into public.customers(id,name,branch_id,customer_type,balance) values($1,'With opening',$4,'employee',999),($2,'Unrecorded opening',$4,'employee',900),($3,'Standard customer',$4,'customer',0)",[employee,missing,otherPerson,branch]);
  const legacy=randomUUID(),linked=randomUUID();
  await q(`insert into public.employee_receivable_entries(id,branch_id,customer_id,occurred_at,entry_type,amount,settled_amount)
   values($1,$3,$4,'2026-07-15 12:00:00+03','opening_balance',80,60),
    ($2,$3,$4,'2026-08-02 12:00:00+03','historical_charge',20,0)`,[legacy,linked,branch,employee]);
  const ar=randomUUID(),offset=randomUUID();
  await q("insert into public.chart_of_accounts(id,branch_id,code,name,account_type) values($1,$3,'CIA','CI AR','asset'),($2,$3,'CIO','CI Offset','income')",[ar,offset,branch]);
  async function post(day:string,status:'POSTED'|'DRAFT'|'REVERSED',person:string,debit:number,credit:number,reference=randomUUID(),type='manual') {
   const id=randomUUID();
   await q("insert into public.journal_entries(id,branch_id,entry_number,entry_date,posting_status,reference_id,reference_type) values($1,$2,$3,$4,'DRAFT',$5,$6)",[id,branch,id,day,reference,type]);
   await q("insert into public.journal_entry_lines(journal_entry_id,account_id,customer_id,debit,credit) values($1,$2,$3,$4,$5),($1,$6,null,$5,$4)",[id,ar,person,debit,credit,offset]);
   if(status!=='DRAFT')await q("update public.journal_entries set posting_status=$2 where id=$1",[id,'POSTED']);
   if(status==='REVERSED')await q("update public.journal_entries set posting_status='REVERSED' where id=$1",[id]);
   return id;
  }
  await post(july,'POSTED',employee,10,0);
  await post(aug,'POSTED',employee,0,25,randomUUID(),'employee_receivable_payment');
  const sourceSale=randomUUID(),warehouse=randomUUID();
  await q("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'Fixture WH',$2,true,true)",[warehouse,branch]);
  await q("insert into public.sales(id,invoice_number,branch_id,warehouse_id,cashier_id,customer_id,subtotal,total,paid_amount,status,created_at) values($1,$2,$3,$4,$5,$6,20,20,7,'completed','2026-08-01 12:00:00+03')",[sourceSale,sourceSale,branch,warehouse,actor,employee]);
  await post(aug,'POSTED',employee,0,5,sourceSale,'refund');
  await post(aug,'POSTED',employee,20,0,linked);
  await post(aug,'DRAFT',employee,900,0);
  await post(aug,'POSTED',missing,0,8);
  await post(aug,'POSTED',otherPerson,70,0);
  const reversed=await post(aug,'REVERSED',employee,7,0);
  await post(sept,'POSTED',employee,0,7,reversed,'journal_reversal');
  await post(sept,'POSTED',employee,50,0);
  const run=async(b=branch,f=aug,t=augEnd)=>(await q('select public.get_employee_receivables_recorded_period($1,$2,$3) result',[b,f,t])).rows[0].result;
  await q('SET LOCAL ROLE authenticated');
  const data=await run();
  expect(data).toMatchObject({branch_id:branch,from_date:aug,to_date:augEnd,rows:[
   {customer_id:missing,recorded_opening:null,period_debit:0,period_credit:8,period_net:-8,recorded_closing:null},
   {customer_id:employee,recorded_opening:90,period_debit:27,period_credit:30,period_net:-3,recorded_closing:87},
  ]});
  const later=await run(branch,sept,sept);
  expect(later.rows).toContainEqual(expect.objectContaining({customer_id:employee,recorded_opening:87,period_debit:50,period_credit:7,recorded_closing:130}));
  await q('savepoint invalid');
  await expect(run(branch,augEnd,aug)).rejects.toThrow('EMPLOYEE_PERIOD_INVALID');
  await q('rollback to savepoint invalid');
  await q('savepoint foreign_branch');
  await expect(run(foreign)).rejects.toThrow('EMPLOYEE_PERIOD_BRANCH_DENIED');
  await q('rollback to savepoint foreign_branch');
  expect((await q("select has_function_privilege('anon','public.get_employee_receivables_recorded_period(uuid,date,date)','execute') allowed")).rows[0].allowed).toBe(false);
  await q('RESET ROLE');
  await q("select set_config('app.user_id','',true),set_config('app.jwt','{}',true)");
  await q("update public.roles set permissions=permissions-'history.unlimited' where role='branch_manager'");
  await q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[actor,JSON.stringify({sub:actor,role:'authenticated'})]);
  await q('SET LOCAL ROLE authenticated');
  await q('savepoint limited_history');
  await expect(run()).rejects.toThrow('EMPLOYEE_PERIOD_PERMISSION_DENIED');
  await q('rollback to savepoint limited_history');
 } finally {
  await q('ROLLBACK');
  await pg.end();
 }
});
