import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {describe,expect,it} from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const local=!!url&&['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname);
(local?describe:describe.skip)('portable print protocol on disposable PostgreSQL',()=>{
  it('isolates branches, reserves once and never reclaims an uncertain mobile ticket',async()=>{
    const db=new Client({connectionString:url});await db.connect();
    const q=(sql:string,p:unknown[]=[])=>db.query(sql,p);
    const [org,orgB,branch,other,staff,foreign,job,oldJob]=Array.from({length:8},()=>randomUUID());
    const auth=(id:string)=>q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[id,JSON.stringify({sub:id,role:'authenticated'})]);
    const reject=async(fn:()=>Promise<unknown>,message:RegExp)=>{
      await q('savepoint reject_print');await expect(fn()).rejects.toThrow(message);
      await q('rollback to savepoint reject_print');await q('release savepoint reject_print');
    };
    await q('begin');
    try {
      expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
      await q("insert into public.organizations(id,name,slug) values($1::uuid,'Print A',$1::uuid::text),($2::uuid,'Print B',$2::uuid::text)",[org,orgB]);
      await q("insert into public.branches(id,name,is_active,organization_id) values($1,'A',true,$3),($2,'B',true,$4)",[branch,other,org,orgB]);
      await q("select set_config('app.register_branch','on',true)");
      for(const [id,b] of [[staff,branch],[foreign,other]]) {
        const email=id+'@ci.invalid';
        await q('insert into auth.users(id,email) values($1,$2)',[id,email]);
        await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI staff','cashier',$3,true)",[id,email,b]);
      }
      await q("select set_config('app.register_branch','off',true)");
      await q(`update public.roles set permissions=coalesce(permissions,'[]'::jsonb)||'["pos.view","pos.print_kitchen","pos.receipt.print"]'::jsonb where role='cashier'`);
      await q("insert into public.cloud_print_jobs(id,branch_id,requested_by,kind,station_code,payload,idempotency_key) values($1,$2,$3,'kitchen','kit','{\"template\":{\"kind\":\"kitchen\"}}','ci-portable')",[job,branch,staff]);
      await q("insert into public.cloud_print_jobs(id,branch_id,requested_by,kind,station_code,payload,idempotency_key,created_at) values($1,$2,$3,'kitchen','kit','{\"template\":{\"kind\":\"kitchen\"}}','ci-old-portable',(select eligible_from - interval '1 second' from premier_native_print.portable_mobile_cutover where singleton))",[oldJob,branch,staff]);
      await auth(staff);await q('set local role authenticated');
      const reserve=async()=> (await q("select public.desktop_portable_print_reserve($1,'kitchen','direct:ci') r",[branch])).rows[0].r;
      const first=await reserve();expect(first).toMatchObject({success:true,state:'reserved'});
      expect(await reserve()).toEqual(first);
      const transition=(next:string)=>q("select public.desktop_portable_print_transition($1,'kitchen','direct:ci',$2,$3)",[branch,first.attemptId,next]);
      await transition('started');await reject(()=>transition('manual_started'),/PRINT_OUTCOME_UNKNOWN/);
      expect(await reserve()).toMatchObject({success:false,state:'started'});
      const claim=async()=> (await q("select public.desktop_portable_mobile_claim($1,'kitchen') r",[branch])).rows[0].r.job;
      const claimed=await claim();expect(claimed).toMatchObject({id:job,branchId:branch});
      expect(await claim()).toBeNull();
      const ack=()=>q("select public.desktop_portable_mobile_ack($1,$2,$3,'unknown')",[branch,job,claimed.claimId]);
      await ack();await ack();expect(await claim()).toBeNull();
      await q('reset role');
      expect((await q('select status,attempts from public.cloud_print_jobs where id=$1',[oldJob])).rows[0]).toMatchObject({status:'pending',attempts:0});
      await auth(foreign);await q('set local role authenticated');
      await reject(()=>q("select public.desktop_portable_print_context($1,'kitchen')",[branch]),/PRINT_FORBIDDEN/);
      await reject(()=>q("select public.desktop_portable_mobile_ack($1,$2,$3,'accepted')",[branch,job,claimed.claimId]),/PRINT_FORBIDDEN/);
    } finally {await q('rollback');await db.end();}
  },30000);
});
