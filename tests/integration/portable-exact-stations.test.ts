import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { describe, expect, it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const local=!!url&&['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname);
(local?describe:describe.skip)('exact station queues on disposable PostgreSQL',()=>{
  it('isolates station, branch and legacy claims, and does not replay an uncertain ticket',async()=>{
    const db=new Client({connectionString:url});await db.connect();
    const q=(sql:string,p:unknown[]=[])=>db.query(sql,p);
    const [org,orgB,branch,other,staff,kit,grill,outside,kJob,gJob]=Array.from({length:10},()=>randomUUID());
    const call=async(sql:string,p:unknown[])=> (await q(`select ${sql} r`,p)).rows[0].r;
    const reject=async(fn:()=>Promise<unknown>,message:RegExp)=>{
      await q('savepoint reject_exact');await expect(fn()).rejects.toThrow(message);
      await q('rollback to savepoint reject_exact');await q('release savepoint reject_exact');
    };
    await q('begin');
    try {
      expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
      await q("insert into public.organizations(id,name,slug) values($1::uuid,'Exact A',$1::uuid::text),($2::uuid,'Exact B',$2::uuid::text)",[org,orgB]);
      await q("insert into public.branches(id,name,is_active,organization_id) values($1,'A',true,$3),($2,'B',true,$4)",[branch,other,org,orgB]);
      const email=staff+'@ci.invalid';
      await q("select set_config('app.register_branch','on',true)");
      await q('insert into auth.users(id,email) values($1,$2)',[staff,email]);
      await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI exact staff','cashier',$3,true)",[staff,email,branch]);
      await q("select set_config('app.register_branch','off',true)");
      await q(`update public.roles set permissions=coalesce(permissions,'[]'::jsonb)||'["pos.view","pos.print_kitchen"]'::jsonb where role='cashier'`);
      await q("insert into public.kitchen_stations(id,branch_id,code,name_ar,name_en) values($1,$4,'ci-exact-kit','مطبخ','Kitchen'),($2,$4,'ci-exact-grill','مشويات','Grill'),($3,$5,'ci-exact-other','مطبخ آخر','Other')",[kit,grill,outside,branch,other]);
      await q('insert into premier_native_print.exact_station_branches(branch_id) values($1)',[branch]);
      await q(`insert into premier_native_print.exact_station_jobs(id,branch_id,station_id,event_key,template)
        values($1,$3,$4,'kitchen:a','{"kind":"kitchen"}'),($2,$3,$5,'kitchen:a','{"kind":"kitchen"}')`,[kJob,gJob,branch,kit,grill]);
      await q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[staff,JSON.stringify({sub:staff,role:'authenticated'})]);
      await q('set local role authenticated');
      const cfg=await call('public.desktop_portable_exact_station_list($1)',[branch]);
      expect(cfg).toMatchObject({version:1,enabled:true});
      expect(cfg.stations.map((s:{id:string})=>s.id)).toEqual(expect.arrayContaining([kit,grill]));
      expect(cfg.stations.map((s:{id:string})=>s.id)).not.toContain(outside);
      await reject(()=>call('public.desktop_portable_exact_station_context($1,$2,false)',[branch,outside]),/PRINT_STATION_NOT_AVAILABLE/);
      await reject(()=>call('public.desktop_portable_exact_station_list($1)',[other]),/PRINT_FORBIDDEN/);
      const legacy=await call("public.desktop_portable_mobile_claim($1,'kitchen')",[branch]);
      expect(legacy.job).toBeNull();
      const claim=(ids:string[])=>call('public.desktop_portable_exact_station_claim($1,$2)',[branch,ids]);
      expect((await claim([outside])).job).toBeNull();
      const k=(await claim([kit])).job;
      expect(k).toMatchObject({id:kJob,stationId:kit,branchId:branch});
      const g=(await claim([grill])).job;
      expect(g).toMatchObject({id:gJob,stationId:grill,branchId:branch});
      const ack=()=>call("public.desktop_portable_exact_station_ack($1,$2,$3,'unknown')",[branch,k.id,k.claimId]);
      expect(await ack()).toMatchObject({success:true});
      expect(await ack()).toMatchObject({success:true});
      expect((await claim([kit])).job).toBeNull();
      expect((await claim([grill])).job).toBeNull();
    } finally { await q('rollback');await db.end(); }
  });
});
