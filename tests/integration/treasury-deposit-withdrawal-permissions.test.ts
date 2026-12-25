import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { expect, it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const local=!!url && ['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname);
(local ? it : it.skip)('isolates deposit and withdrawal permissions and posts balanced treasury journals',async()=>{
 const db=new Client({connectionString:url});
 await db.connect();
 const q=(s:string,args:unknown[]=[])=>db.query(s,args);
 const org=randomUUID(),branch=randomUUID(),foreign=randomUUID(),chart=randomUUID(),capital=randomUUID(),bank=randomUUID(),tag=randomUUID().slice(0,8);
 const actors:Record<string,string>={};
 try {
  expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
  await q('BEGIN');
  await q("insert into public.organizations(id,name,slug) values($1,'CI treasury',$1::uuid::text)",[org]);
  await q("insert into public.branches(id,name,organization_id,is_active) values($1,'CI treasury',$3,true),($2,'CI foreign',$3,true)",[branch,foreign,org]);
  for(const [name,permissions] of Object.entries({
   manager:['accounts.view','accounts.manage','accounting.treasury.transfer'],
   viewer:['accounts.view'],
   deposit:['accounts.view','accounting.treasury.deposit'],
   withdraw:['accounts.view','accounting.treasury.withdraw'],
   noView:['accounting.treasury.deposit']
  })){
   const role='ci_tr_'+name+'_'+tag,id=randomUUID();
   await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values($1,$1,$1,$2::jsonb,'global',true)",[role,JSON.stringify(permissions)]);
   await q("insert into auth.users(id,email) values($1,$2)",[id,id+'@ci.invalid']);
   await q("select set_config('app.register_branch','on',true)");
   await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI treasury user',$3,$4,true)",[id,id+'@ci.invalid',role,branch]);
   await q("select set_config('app.register_branch','off',true)");
   actors[name]=id;
  }
  await q("insert into public.chart_of_accounts(id,branch_id,code,name,account_type) values($1,$2,$3,'CI Bank','asset'),($4,$2,$5,'CI Capital','equity')",[chart,branch,'CI-BANK-'+tag,capital,'CI-CAPITAL-'+tag]);
  await q("insert into public.account_mappings(branch_id,semantic_key,account_id) values($1,'capital',$2) on conflict(branch_id,semantic_key) do update set account_id=excluded.account_id",[branch,capital]);
  await q("insert into public.treasury_accounts(id,branch_id,account_id,account_type,account_name,opening_balance,is_active) values($1,$2,$3,'bank','CI Bank',0,true)",[bank,branch,chart]);
  const as=async(name:string,sql:string,args:unknown[]=[])=>{
   const id=actors[name];
   await q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[id,JSON.stringify({sub:id,role:'authenticated'})]);
   await q('SET LOCAL ROLE authenticated');
   try { return (await q(sql,args)).rows[0]; } finally { await q('RESET ROLE'); }
  };
  const deposit=(name:string,b=branch)=>as(name,"select public.process_treasury_deposit($1,$2,100,'CI deposit') v",[b,bank]);
  const withdraw=(name:string)=>as(name,"select public.process_treasury_withdrawal($1,$2,20,'CI withdrawal') v",[branch,bank]);
  expect((await deposit('manager')).v).toMatchObject({success:false,error:'NOT_ALLOWED'});
  expect((await deposit('viewer')).v).toMatchObject({success:false,error:'NOT_ALLOWED'});
  expect((await deposit('noView')).v).toMatchObject({success:false,error:'NOT_ALLOWED'});
  expect((await deposit('withdraw')).v).toMatchObject({success:false,error:'NOT_ALLOWED'});
  expect((await withdraw('deposit')).v).toMatchObject({success:false,error:'NOT_ALLOWED'});
  expect((await deposit('deposit',foreign)).v).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
  const added=(await deposit('deposit')).v;
  expect(added).toMatchObject({success:true,transaction_id:expect.any(String)});
  const taken=(await withdraw('withdraw')).v;
  expect(taken).toMatchObject({success:true,transaction_id:expect.any(String)});
  const rows=(await q("select transaction_type, amount::text from public.treasury_transactions where branch_id=$1 order by transaction_type",[branch])).rows;
  expect(rows).toHaveLength(2);
  expect(rows.map(r=>[r.transaction_type,Number(r.amount)])).toEqual([['deposit',100],['withdrawal',20]]);
  const journals=(await q("select je.reference_type,sum(jl.debit)::text debit,sum(jl.credit)::text credit from public.journal_entries je join public.journal_entry_lines jl on jl.journal_entry_id=je.id where je.reference_id=any($1::uuid[]) group by je.reference_type order by je.reference_type",[[added.transaction_id,taken.transaction_id]])).rows;
  expect(journals.map(r=>[r.reference_type,Number(r.debit),Number(r.credit)])).toEqual([['treasury_deposit',100,100],['treasury_withdrawal',20,20]]);
  // Even a deposit-authorized actor cannot bypass the atomic posting RPC with REST writes.
  await q('SAVEPOINT bypass');
  const actor=actors.deposit;
  await q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[actor,JSON.stringify({sub:actor,role:'authenticated'})]);
  await q('SET LOCAL ROLE authenticated');
  try{
   await expect(q("insert into public.treasury_transactions(branch_id,transaction_type,to_account_id,amount,reference_number,created_by) values($1,'deposit',$2,1,$3,$4)",[branch,bank,'CI-DIRECT-'+tag,actor])).rejects.toMatchObject({code:'42501'});
  }finally{await q('ROLLBACK TO SAVEPOINT bypass');await q('RESET ROLE');}
  expect((await as('deposit',"with modified as (update public.treasury_transactions set amount=999 where id=$1 returning id) select count(*)::int n from modified",[added.transaction_id])).n).toBe(0);
  expect(Number((await q("select amount from public.treasury_transactions where id=$1",[added.transaction_id])).rows[0].amount)).toBe(100);
 }finally{await q('ROLLBACK');await db.end();}
},30_000);
