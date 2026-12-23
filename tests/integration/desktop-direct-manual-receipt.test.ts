import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {describe,expect,it} from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const local=!!url && ['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname);
(local?describe:describe.skip)('direct F2 receipt manual fallback',()=>{
  it('pins one receipt attempt, resumes its original snapshot, and locks out both queues',async()=>{
    const db=new Client({connectionString:url});
    await db.connect();
    const args=()=>randomUUID();
    const org=args(),branch=args(),otherBranch=args(),user=args(),device=args(),sale=args(),nativeSale=args();
    const q=(sql:string,params:unknown[]=[])=>db.query(sql,params);
    await q('BEGIN');
    try {
      const email='manual-receipt-'+user+'@ci.invalid';
      await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير','Administrator','[]','global',true) on conflict (role) do nothing");
      await q("insert into public.organizations(id,name,slug) values($1,'CI manual receipts',$2)",[org,'manual-'+org]);
      await q("insert into public.branches(id,name,is_active,organization_id) values($1,'Cashier',true,$3),($2,'Other',true,$3)",[branch,otherBranch,org]);
      await q("insert into auth.users(id,email,created_at,updated_at) values($1,$2,now(),now())",[user,email]);
      await q("select set_config('app.register_branch','on',true)");
      await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI cashier','super_admin',$3,true)",[user,email,branch]);
      await q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true),set_config('app.register_branch','off',true)",[user,JSON.stringify({sub:user,role:'authenticated'})]);
      await q("insert into premier_native_print.routes(branch_id,station,device_id,staff_id,printer_name,paper_width_mm) values($1,'cashier',$2,$3,'XP-80 test named route',80)",[branch,device,user]);
      await q("insert into public.sales(id,branch_id,invoice_number,payment_method,total,paid_amount,status) values($1,$3,$4,'cash',20,20,'completed'),($2,$3,$5,'cash',30,30,'completed')",[sale,nativeSale,branch,'MANUAL-'+sale,'NATIVE-'+nativeSale]);
      await q('SET LOCAL ROLE authenticated');
      const expectRejected=async(fn:()=>Promise<unknown>,error:RegExp)=>{
        await q('SAVEPOINT expected_print_rejection');
        await expect(fn()).rejects.toThrow(error);
        await q('ROLLBACK TO SAVEPOINT expected_print_rejection');
        await q('RELEASE SAVEPOINT expected_print_rejection');
      };
      const manual=async(saleId:string,title:string,targetBranch=branch)=>(await q(
        "select public.desktop_print_reserve_manual_receipt($1,$2,1,null,$3::jsonb,$4) result",
        [targetBranch,saleId,JSON.stringify({kind:'customer',title}),title])).rows[0].result;
      const native=(saleId:string)=>q("select public.desktop_print_authorize_receipt($1,$2,$3,1,null,false)",[branch,device,saleId]);
      await expectRejected(()=>manual(sale,'ممنوع',otherBranch),/DESKTOP_PRINT_INVALID_SALE_SCOPE/);
      await native(nativeSale);
      await expectRejected(()=>manual(nativeSale,'محجوز'),/DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN/);
      const first=await manual(sale,'الإيصال الأصلي');
      expect(first).toMatchObject({success:true,printerName:'XP-80 test named route',paperWidthMm:80});
      expect((await manual(sale,'تعديل غير مسموح')).payload.template.title).toBe('الإيصال الأصلي');
      await expectRejected(()=>native(sale),/DESKTOP_MANUAL_RECEIPT_RESERVED/);
      const queue=(await q("select public.enqueue_cloud_receipt_print($1,null,'{}'::jsonb,'ci-duplicate') result",[sale])).rows[0].result;
      expect(queue).toMatchObject({success:false,error:'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN'});
      const history=(await q("select public.desktop_print_handoff_manual($1,$2) result",[branch,first.ticketId])).rows[0].result;
      expect(history).toMatchObject({ticketId:first.ticketId,resumed:true});
      expect((await q("select public.desktop_print_manual_started($1,$2) result",[branch,first.ticketId])).rows[0].result).toEqual({success:true});
      await expectRejected(()=>q("select public.desktop_print_manual_started($1,$2)",[branch,first.ticketId]),/DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN/);
      await expectRejected(()=>manual(sale,'محاولة ثانية'),/DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN/);
      await q('RESET ROLE');
      expect((await q('select count(*)::int n from public.sale_print_events where sale_id=$1',[sale])).rows[0].n).toBe(1);
      expect((await q('select status,last_error from public.cloud_print_jobs where sale_id=$1',[sale])).rows).toEqual([{status:'manual',last_error:'MANUAL_PRINT_STARTED'}]);
    } finally {await q('ROLLBACK');await db.end();}
  },30000);
});
