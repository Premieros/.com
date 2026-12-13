import { isExactSevenReplayInstalled } from './helpers/exactSevenReplay';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const disposable=Boolean(url && ['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname) && process.env.CI==='true');
(disposable ? describe : describe.skip)('ERP-002 return branch guard (rollback only)',()=>{
 const db=new Client({connectionString:url});
 beforeAll(async()=>{await db.connect()});
 afterAll(async()=>{await db.end()});
 it('rejects foreign and missing branches before state/approval checks, preserves authorized validation and ACLs',async()=>{
  const [orgA,orgB,branchA,branchB,whA,whB,prodA,prodB,saleA,saleB,purchaseA,purchaseB,itemA,itemB,piA,piB,home,orphan,denied,requester]=Array.from({length:20},()=>randomUUID());
  const tag=randomUUID().slice(0,8), role='ci_ret_'+tag, noRole='ci_noret_'+tag, reqRole='ci_reqret_'+tag;
  await db.query('BEGIN');
  try{
   const aclSql=`select p.proname,p.proacl::text acl,p.prosecdef,p.proconfig
   from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
   and p.proname in ('_process_refund_single_core','process_refund','process_purchase_return') order by p.proname,p.oid`;
   const acl=(await db.query(aclSql)).rows;
   if (!(await isExactSevenReplayInstalled(db))) {
    await db.query(readFileSync(new URL('../../scripts/db/candidates/erp002_return_branch_guard_NOT_FOR_PRODUCTION.sql',import.meta.url),'utf8'));
   }
   expect((await db.query(aclSql)).rows).toEqual(acl);
   expect((await db.query("select has_function_privilege('authenticated','public._process_refund_single_core(uuid,jsonb,text)','EXECUTE') allowed")).rows[0].allowed).toBe(false);
   await db.query("select set_config('app.register_branch','on',true)");
   await db.query(`insert into public.roles(role,name_ar,name_en,permissions,scope,is_active)
   values($1,'CI returns','CI returns','["refunds.approve","purchases.manage"]'::jsonb,'global',true),
   ($2,'CI denied','CI denied','[]'::jsonb,'global',true),
   ($3,'CI requester','CI requester','["sales.refund.create"]'::jsonb,'global',true)`,[role,noRole,reqRole]);
   await db.query("insert into public.organizations(id,name,slug) values($1,'CI Return A',$3),($2,'CI Return B',$4)",[orgA,orgB,'ci-ret-a-'+tag,'ci-ret-b-'+tag]);
   await db.query("insert into public.branches(id,name,organization_id,is_active) values($1,'CI Return A',$3,true),($2,'CI Return B',$4,true)",[branchA,branchB,orgA,orgB]);
   for(const [id,homeBranch,assigned,suffix] of [[home,branchA,role,'home'],[orphan,null,role,'orphan'],[denied,branchA,noRole,'denied'],[requester,branchA,reqRole,'req']] as const){
    const email='ci-ret-'+suffix+'-'+tag+'@example.invalid';
    await db.query("insert into auth.users(id,email,created_at,updated_at) values($1,$2,now(),now())",[id,email]);
    await db.query("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI return user',$3,$4,true)",[id,email,assigned,homeBranch]);
   }
   await db.query("select set_config('app.register_branch','off',true)");
   await db.query("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'CI WH A',$3,true,true),($2,'CI WH B',$4,true,true)",[whA,whB,branchA,branchB]);
   await db.query("insert into public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id) values($1,'CI PA',$3,1,2,2,true,'ready',$5),($2,'CI PB',$4,1,2,2,true,'ready',$6)",[prodA,prodB,'CI-RA-'+tag,'CI-RB-'+tag,branchA,branchB]);
   await db.query("insert into public.sales(id,invoice_number,branch_id,warehouse_id,cashier_id,subtotal,total,paid_amount,status) values($1,$3,$5,$7,$9,2,2,2,'completed'),($2,$4,$6,$8,$9,2,2,2,'completed')",[saleA,saleB,'CI-SA-'+tag,'CI-SB-'+tag,branchA,branchB,whA,whB,home]);
   await db.query("insert into public.sale_items(id,sale_id,product_id,quantity,unit_price,total) values($1,$3,$5,1,2,2),($2,$4,$6,1,2,2)",[itemA,itemB,saleA,saleB,prodA,prodB]);
   await db.query("insert into public.purchases(id,invoice_number,branch_id,warehouse_id,status,total) values($1,$3,$5,$7,'completed',1),($2,$4,$6,$8,'completed',1)",[purchaseA,purchaseB,'CI-PA-'+tag,'CI-PB-'+tag,branchA,branchB,whA,whB]);
   await db.query("insert into public.purchase_items(id,purchase_id,product_id,quantity,unit_cost,total) values($1,$3,$5,1,1,1),($2,$4,$6,1,1,1)",[piA,piB,purchaseA,purchaseB,prodA,prodB]);
   const stateSql=`select
    (select count(*) from public.sales where id in ($1,$2) and status='completed') sales_completed,
    (select count(*) from public.purchases where id in ($3,$4) and status='completed') purchases_completed,
    (select coalesce(sum(refunded_quantity),0) from public.sale_items where sale_id in ($1,$2)) refunded,
    (select coalesce(sum(returned_quantity),0) from public.purchase_items where purchase_id in ($3,$4)) returned,
    (select count(*) from public.inventory_ledger where branch_id in ($5,$6)) ledger,
    (select count(*) from public.journal_entries where branch_id in ($5,$6)) journals`;
   const args=[saleA,saleB,purchaseA,purchaseB,branchA,branchB];
   const before=(await db.query(stateSql,args)).rows[0];
   await db.query('SET LOCAL ROLE authenticated');
   const become=async(id:string)=>{await db.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[id,JSON.stringify({sub:id,role:'authenticated'})])};
   const refund=async(sale:string,item:string,qty:number)=>(await db.query('select public.process_refund($1,$2::jsonb,null) result',[sale,JSON.stringify([{sale_item_id:item,quantity:qty}])])).rows[0].result;
   const ret=async(purchase:string,item:string,qty:number)=>(await db.query('select public.process_purchase_return($1,$2::jsonb,null) result',[purchase,JSON.stringify([{purchase_item_id:item,quantity:qty}])])).rows[0].result;
   for(const who of [orphan,home]){
    await become(who);
    expect(await refund(saleB,itemB,1)).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
    expect(await ret(purchaseB,piB,1)).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
   }
   await become(denied);
   expect(await refund(saleA,itemA,1)).toMatchObject({success:false,error:'NOT_ALLOWED'});
   expect(await ret(purchaseA,piA,1)).toMatchObject({success:false,error:'NOT_ALLOWED'});
   await become(requester);
   expect(await refund(saleB,itemB,1)).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
   expect(await refund(saleA,itemA,1)).toMatchObject({success:false,error:'APPROVAL_REQUIRED'});
   await become(home);
   expect(await refund(saleA,itemA,0)).toMatchObject({success:false,error:'INVALID_QUANTITY'});
   expect(await ret(purchaseA,piA,0)).toMatchObject({success:false,error:'INVALID_QUANTITY'});
   await db.query('RESET ROLE');
   expect((await db.query(stateSql,args)).rows[0]).toEqual(before);
  }finally{await db.query('ROLLBACK')}
 });
});
