import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const url = process.env.SUPABASE_DB_URL;
const isLocal = !!url && ['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname);
(isLocal ? describe : describe.skip)('remote kitchen printing on canonical schema', () => {
  const db = new Client({ connectionString: url });
  beforeAll(async () => {
    await db.connect();
    expect((await db.query('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
  });
  afterAll(async () => { await db.end(); });

  it('queues only the branch prep delta once, never bypasses scope, and keeps opt-out safe', async () => {
    const q = (sql: string, values: unknown[] = []) => db.query(sql,values);
    const [org, branch, second, warehouse, staff, foreignStaff, coffee, water, category, admin, manager] = Array.from({length:11}, () => randomUUID());
    const tag = org.replace(/-/g,'').slice(0,10);
    const authenticate = (id:string) => q("select set_config('app.user_id',$1,true), set_config('app.jwt',$2,true)",[id,JSON.stringify({sub:id, role:'authenticated'})]);
    const send = async (order: string) => (await q("select public.send_to_kitchen_with_branch_print($1,null,true) result",[order])).rows[0].result;
    await q('begin');
    try {
      await q("insert into public.organizations(id,name,slug) values($1,'CI phone kitchen',$2)",[org,tag+'-phone-print']);
      await q("insert into public.branches(id,name,is_active,organization_id) values($1,'Print A',true,$3),($2,'Print B',true,$3)",[branch,second,org]);
      await q("select set_config('app.register_branch','on',true)");
      for (const [id, home, role] of [[staff,branch,'cashier'],[foreignStaff,second,'cashier'],[admin,branch,'super_admin'],[manager,branch,'branch_manager']]) {
        const email = id + '@ci.invalid';
        await q("insert into auth.users(id,email) values($1,$2)",[id,email]);
        await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI operator',$4,$3,true)",[id,email,home,role]);
      }
      await q("select set_config('app.register_branch','off',true)");
      await q("update public.roles set permissions=coalesce(permissions,'[]'::jsonb)||'[\"pos.send_kitchen\",\"pos.view\",\"pos.receipt.print\"]'::jsonb where role='cashier'");
      await q("update public.roles set permissions=coalesce(permissions,'[]'::jsonb)||'[\"settings.manage\",\"pos.view\",\"pos.print_kitchen\"]'::jsonb where role='branch_manager'");
      await q("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'Print WH',$2,true,true)",[warehouse,branch]);
      await q("insert into public.branch_settings(branch_id,tax_enabled,tax_rate,allow_negative_stock) values($1,false,0,false),($2,false,0,false) on conflict(branch_id) do nothing",[branch,second]);
      const settings = await q("select branch_id,remote_kitchen_print_enabled from public.branch_settings where branch_id=any($1::uuid[])",[[branch,second]]);
      expect(settings.rows).toHaveLength(2);
      expect(settings.rows.every(row => row.remote_kitchen_print_enabled===false)).toBe(true);
      await authenticate(admin);
      await q("select public.seed_account_mappings($1)",[branch]);
      const station = (await q("select id,code from public.kitchen_stations where branch_id=$1 and code='drinks' and is_active",[branch])).rows[0];
      expect(station?.code).toBe('drinks');
      await q("insert into public.categories(id,name,branch_id,kitchen_station_id) values($1,'CI brewed',$2,$3)",[category,branch,station.id]);
      for (const [id,name,group] of [[coffee,'قهوة',category],[water,'CI Retail water',null]]) {
        await q("insert into public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id,category_id) values($1,$2,$3,5,20,20,true,'ready',$4,$5)",[id,name,'SKU-'+id,branch,group]);
        const purchase=(await q("select public.process_purchase($1,null,$2,$3,40,0,0,40,40,'cash','completed','CI stock',jsonb_build_array(jsonb_build_object('product_id',$4::text,'quantity',8,'unit_cost',5,'unit_name','piece','batch_number',$5::text))) result",['PUR-'+id,branch,warehouse,id,'LOT-'+id])).rows[0].result;
        expect(purchase,JSON.stringify(purchase)).toMatchObject({success:true});
      }
      const create = async (suffix:string) => {
        const row = (await q("insert into public.orders(order_number,branch_id,order_type,status,cashier_id,subtotal,total) values($1,$2,'takeaway','open',$3,40,40) returning id",['ORDER-'+tag+'-'+suffix,branch,staff])).rows[0];
        await q("insert into public.order_items(order_id,product_id,quantity,unit_price,total,notes) values($1,$2,1,20,20,'دون سكر'),($1,$3,1,20,20,null)",[row.id,coffee,water]);
        return row.id as string;
      };
      const optOutOrder=await create('off');
      await authenticate(staff);
      await q('set local role authenticated');
      expect(await send(optOutOrder)).toMatchObject({success:true,items_sent_count:2});
      await q('reset role');
      expect((await q("select count(*)::int n from public.cloud_print_jobs where branch_id=$1",[branch])).rows[0].n).toBe(0);
      await authenticate(manager);
      await q('set local role authenticated');
      expect((await q("insert into public.branch_settings(branch_id,remote_kitchen_print_enabled) values($1,true) on conflict(branch_id) do update set remote_kitchen_print_enabled=excluded.remote_kitchen_print_enabled returning branch_id",[branch])).rows).toEqual([{branch_id:branch}]);
      await q('reset role');
      expect((await q("select remote_kitchen_print_enabled from public.branch_settings where branch_id=$1",[second])).rows[0].remote_kitchen_print_enabled).toBe(false);
      await authenticate(admin);
      const order=await create('on');
      await authenticate(foreignStaff);
      await q('set local role authenticated');
      expect(await send(order)).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
      await q('reset role');
      await authenticate(staff);
      await q('set local role authenticated');
      expect(await send(order)).toMatchObject({success:true,items_sent_count:2,branch_print_handled:true,branch_print_stations:[
        {station_code:'drinks',item_count:1,state:'queued'},
      ]});
      expect(await send(order)).toMatchObject({success:true,branch_print_handled:true,branch_print_stations:[],sent:[]});
      await q('reset role');
      const jobs=(await q("select branch_id,station_code,status,payload,idempotency_key from public.cloud_print_jobs where branch_id=any($1::uuid[])",[[branch,second]])).rows;
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({branch_id:branch,station_code:'drinks',status:'pending',payload:{
        template:{storeName:'Print A',items:[{qty:'1',name:'قهوة',notes:'دون سكر'}]},
      }});
      expect(jobs[0].idempotency_key).toMatch(/^kitchen:[a-f0-9]{64}$/);
      expect(jobs[0].payload.text).toMatch(/^Print A\n/);
      expect(jobs[0].payload.template.storeName).not.toBe('Print B');
      expect((await q("select count(*)::int n from public.order_kitchen_inventory_events where order_id=$1",[order])).rows[0].n).toBe(2);
      expect((await q("select has_function_privilege('anon','public.send_to_kitchen_with_branch_print(uuid,uuid,boolean)','EXECUTE') ok")).rows[0].ok).toBe(false);

      // Master switch stops local and remote sends without touching stock or old jobs.
      await authenticate(admin);
      const offMobile=await create('master-off-mobile');
      const offDesktop=await create('master-off-desktop');
      await q('update public.branch_settings set kitchen_receipt_print_enabled=false where branch_id=$1',[branch]);
      await authenticate(staff);
      await q('set local role authenticated');
      expect(await send(offMobile)).toMatchObject({success:true,items_sent_count:2,branch_print_handled:true,branch_print_stations:[]});
      expect((await q("select public.send_to_kitchen_portable($1,$2,null) r",[offDesktop,branch])).rows[0].r).toMatchObject({success:true,items_sent_count:2,branch_print_handled:true,branch_print_stations:[]});
      await q('reset role');
      expect((await q('select count(*)::int n from public.cloud_print_jobs where branch_id=$1',[branch])).rows[0].n).toBe(1);
      expect((await q('select count(*)::int n from public.order_kitchen_inventory_events where order_id=any($1::uuid[])',[[offMobile,offDesktop]])).rows[0].n).toBe(4);
      expect((await q('select kitchen_receipt_print_enabled from public.branch_settings where branch_id=$1',[second])).rows[0].kitchen_receipt_print_enabled).toBe(true);
      await q('update public.branch_settings set kitchen_receipt_print_enabled=true where branch_id=$1',[branch]);

      // Real enrolled-native protocol uses the same canonical send/print queue.
      const device=randomUUID(), wrongDevice=randomUUID(), alternateDevice=randomUUID();
      await authenticate(manager);
      await q('set local role authenticated');
      expect((await q("select public.bind_desktop_print_station($1,$2,'bar','Xprinter XP-80 (USB)',80,$3) result",
        [branch,device,station.id])).rows[0].result).toEqual({success:true});
      const otherStation=(await q("select id from public.kitchen_stations where branch_id=$1 and code='main' and is_active",[branch])).rows[0].id;
      expect((await q("select public.bind_desktop_print_station($1,$2,'kitchen','Alternate station printer',58,$3) result",
        [branch,alternateDevice,otherStation])).rows[0].result).toEqual({success:true});
      expect((await q("select public.desktop_print_context($1,$2) result",[branch,device])).rows[0].result).toEqual({
        authorized:true,branchId:branch,deviceId:device,printers:{bar:{printerName:'Xprinter XP-80 (USB)',paperWidthMm:80}},
      });
      const cashierDevice=randomUUID();
      await q('SAVEPOINT foreign_enrollment');
      await expect(q("select public.bind_desktop_print_station($1,$2,'cashier','Receipt printer',80,null,$3)",
        [branch,cashierDevice,foreignStaff])).rejects.toThrow('DESKTOP_PRINT_FORBIDDEN');
      await q('ROLLBACK TO SAVEPOINT foreign_enrollment');
      expect((await q("select public.bind_desktop_print_station($1,$2,'cashier','Receipt printer',80,null,$3) result",
        [branch,cashierDevice,staff])).rows[0].result).toEqual({success:true});
      await q('reset role');
      await authenticate(staff);
      await q('set local role authenticated');
      expect((await q("select public.desktop_print_context($1,$2) result",[branch,cashierDevice])).rows[0].result)
        .toMatchObject({printers:{cashier:{printerName:'Receipt printer',paperWidthMm:80}}});
      await q('reset role');
      await authenticate(admin);
      const nativeOrder=await create('native');
      await authenticate(staff);
      await q('set local role authenticated');
      expect(await send(nativeOrder)).toMatchObject({success:true,branch_print_handled:true});
      await q('SAVEPOINT foreign_device');
      await expect(q("select public.desktop_print_claim($1,$2)",[branch,device])).rejects.toThrow('DESKTOP_PRINT_DEVICE_NOT_ENROLLED');
      await q('ROLLBACK TO SAVEPOINT foreign_device');
      await q('reset role');
      await authenticate(manager);
      await q('set local role authenticated');
      await q('SAVEPOINT wrong_device');
      await expect(q("select public.desktop_print_claim($1,$2)",[branch,wrongDevice])).rejects.toThrow('DESKTOP_PRINT_DEVICE_NOT_ENROLLED');
      await q('ROLLBACK TO SAVEPOINT wrong_device');
      const readClaim=async()=>(await q("select public.desktop_print_claim($1,$2) result",[branch,device])).rows[0].result.job;
      const claim=await readClaim();
      expect(claim).toMatchObject({branchId:branch,deviceId:device,station:'bar',source:'pos',approved:true,items:[
        {name:'قهوة',quantity:1,station:'bar',requiresPreparation:true,note:'دون سكر'},
      ]});
      expect(await readClaim()).toEqual(claim);
      expect((await q("select public.desktop_print_claim($1,$2) result",[branch,alternateDevice])).rows[0].result).toEqual({job:null});
      const oldClaim=(await q("select public.claim_cloud_print_jobs($1,$2,12) result",[branch,wrongDevice])).rows[0].result;
      expect(oldClaim.jobs.map((job:{id:string})=>job.id)).not.toContain(claim.ticketId);
      await q('SAVEPOINT pending_rebind');
      await expect(q("select public.bind_desktop_print_station($1,$2,'bar','Other printer',80,$3)",
        [branch,wrongDevice,station.id])).rejects.toThrow('DESKTOP_PRINT_OUTSTANDING_JOBS');
      await q('ROLLBACK TO SAVEPOINT pending_rebind');
      const ack=()=>q("select public.desktop_print_ack($1,$2,$3,$4,'unknown','IPC_UNCERTAIN') result",
        [branch,device,claim.ticketId,claim.claimId]);
      expect((await ack()).rows[0].result).toEqual({});
      expect((await ack()).rows[0].result).toEqual({});
      expect(await readClaim()).toBeNull();
      await q('reset role');
      expect((await q("select status,last_error from public.cloud_print_jobs where id=$1",[claim.ticketId])).rows[0])
        .toEqual({status:'failed',last_error:'PRINT_OUTCOME_UNKNOWN'});
      expect((await q("select has_function_privilege('anon','public.desktop_print_claim(uuid,uuid)','EXECUTE') ok")).rows[0].ok).toBe(false);
      // The same phone endpoint now routes two real prep deltas into separate exact queues.
      // New tickets reflect the branch name at enqueue; old snapshots stay unchanged.
      await authenticate(admin);
      await q('update public.branches set name=$2 where id=$1',[branch,'Print A renamed']);
      const secondCategory=randomUUID();
      await authenticate(admin);
      await q("insert into public.categories(id,name,branch_id,kitchen_station_id) values($1,'CI main prep',$2,$3)",
        [secondCategory,branch,otherStation]);
      await q('update public.products set category_id=$1 where id=$2',[secondCategory,water]);
      const exactOrder=await create('exact');
      const exactDesktopOrder=await create('exact-desktop');
      await authenticate(manager);
      await q('set local role authenticated');
      expect((await q("select public.desktop_portable_enable_exact_station($1,$2) r",[branch,station.id])).rows[0].r)
        .toEqual({success:true});
      await q('reset role');
      await authenticate(staff);
      await q('set local role authenticated');
      expect(await send(exactOrder)).toMatchObject({success:true,items_sent_count:2,branch_print_handled:true,
        branch_print_stations:[{station_code:'drinks',item_count:1,state:'queued'},{station_code:'main',item_count:1,state:'queued'}]});
      expect(await send(exactOrder)).toMatchObject({success:true,branch_print_stations:[]});
      expect((await q("select public.send_to_kitchen_portable($1,$2,null) r",[exactDesktopOrder,branch])).rows[0].r)
        .toMatchObject({success:true,items_sent_count:2,branch_print_handled:true});
      await q('reset role');
      const byStation=(await q("select station_id, count(*)::int n from premier_native_print.exact_station_jobs where branch_id=$1 group by station_id",[branch])).rows;
      expect(byStation).toEqual(expect.arrayContaining([{station_id:station.id,n:2},{station_id:otherStation,n:2}]));
      expect(byStation).toHaveLength(2);
      expect((await q("select count(*)::int n from public.cloud_print_jobs where branch_id=$1",[branch])).rows[0].n)
        .toBe(jobs.length+1);
      await authenticate(manager);
      await q('set local role authenticated');
      const drinkJob=(await q("select public.desktop_portable_exact_station_claim($1,array[$2::uuid]) r",[branch,station.id])).rows[0].r.job;
      const prepJob=(await q("select public.desktop_portable_exact_station_claim($1,array[$2::uuid]) r",[branch,otherStation])).rows[0].r.job;
      expect(drinkJob).toMatchObject({stationId:station.id,template:{storeName:'Print A renamed',items:[{name:'قهوة'}]}});
      expect(prepJob).toMatchObject({stationId:otherStation,template:{storeName:'Print A renamed',items:[{name:'CI Retail water'}]}});
      await q('reset role');
      const historicalJob=(await q('select payload from public.cloud_print_jobs where branch_id=$1 and idempotency_key=$2',[branch,jobs[0].idempotency_key])).rows[0];
      expect(historicalJob.payload).toEqual(jobs[0].payload);
      // Exact station mode must also honor the master switch; saving a route
      // must never override an explicit off state.
      await authenticate(admin);
      const offExact=await create('master-off-exact');
      await q('update public.branch_settings set kitchen_receipt_print_enabled=false where branch_id=$1',[branch]);
      await authenticate(manager);
      await q('set local role authenticated');
      expect((await q("select public.desktop_portable_enable_exact_station($1,$2) r",[branch,station.id])).rows[0].r).toEqual({success:true});
      await q('reset role');
      expect((await q('select kitchen_receipt_print_enabled from public.branch_settings where branch_id=$1',[branch])).rows[0].kitchen_receipt_print_enabled).toBe(false);
      await authenticate(staff);
      await q('set local role authenticated');
      expect((await q("select public.send_to_kitchen_portable($1,$2,null) r",[offExact,branch])).rows[0].r).toMatchObject({success:true,items_sent_count:2,branch_print_handled:true,branch_print_stations:[]});
      await q('reset role');
      expect((await q('select count(*)::int n from premier_native_print.exact_station_jobs where branch_id=$1',[branch])).rows[0].n).toBe(4);
      // Rollback must not silently discard an operator's existing opt-out.
      const reverse = readFileSync('scripts/db/rollback/20261225202430_branch_kitchen_receipt_print_switch_reverse.sql','utf8');
      const forward = readFileSync('supabase/migrations/20261225202430_branch_kitchen_receipt_print_switch.sql','utf8');
      const fingerprints = async () => (await q(`select oid::regprocedure::text fn, md5(pg_get_functiondef(oid)) digest, proacl::text acl
        from pg_proc where oid in ('public.send_to_kitchen_with_branch_print(uuid,uuid,boolean)'::regprocedure,
        'public.send_to_kitchen_portable(uuid,uuid,uuid)'::regprocedure) order by fn`)).rows;
      const appliedFingerprints = await fingerprints();
      await q('SAVEPOINT explicit_opt_out');
      await expect(q(reverse)).rejects.toThrow('KITCHEN_PRINT_ROLLBACK_EXPLICIT_OPT_OUT');
      await q('ROLLBACK TO SAVEPOINT explicit_opt_out');
      expect(await fingerprints()).toEqual(appliedFingerprints);
      expect((await q('select kitchen_receipt_print_enabled from public.branch_settings where branch_id=$1',[branch])).rows[0].kitchen_receipt_print_enabled).toBe(false);
      await q('update public.branch_settings set kitchen_receipt_print_enabled=true where branch_id=$1',[branch]);
      await q('SAVEPOINT reverse_reapply');
      await q(reverse);
      expect((await q("select exists(select 1 from information_schema.columns where table_schema='public' and table_name='branch_settings' and column_name='kitchen_receipt_print_enabled') present")).rows[0].present).toBe(false);
      expect((await fingerprints()).map(row=>row.acl)).toEqual(appliedFingerprints.map(row=>row.acl));
      await q(forward);
      expect(await fingerprints()).toEqual(appliedFingerprints);
      expect((await q('select kitchen_receipt_print_enabled from public.branch_settings where branch_id=$1',[branch])).rows[0].kitchen_receipt_print_enabled).toBe(true);
      expect((await q('select count(*)::int n from premier_native_print.exact_station_jobs where branch_id=$1',[branch])).rows[0].n).toBe(4);
      await q('ROLLBACK TO SAVEPOINT reverse_reapply');

      // Positive sibling-branch fixture uses its own authenticated cashier and
      // explicit station, product, warehouse and order; never inherits A's label.
      const [whB,categoryB,productB] = Array.from({length:3},()=>randomUUID());
      await authenticate(admin);
      await q('select public.seed_account_mappings($1)',[second]);
      await q("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'Print B WH',$2,true,true)",[whB,second]);
      await q('update public.branch_settings set remote_kitchen_print_enabled=true where branch_id=$1',[second]);
      const stationB=(await q("select id,code from public.kitchen_stations where branch_id=$1 and code='drinks' and is_active",[second])).rows[0];
      expect(stationB?.code).toBe('drinks');
      await q("insert into public.categories(id,name,branch_id,kitchen_station_id) values($1,'CI second prep',$2,$3)",[categoryB,second,stationB.id]);
      await q("insert into public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id,category_id) values($1,'CI Second cup',$2,5,20,20,true,'ready',$3,$4)",[productB,'SKU-'+productB,second,categoryB]);
      const purchaseB=(await q("select public.process_purchase($1,null,$2,$3,10,0,0,10,10,'cash','completed','CI stock',jsonb_build_array(jsonb_build_object('product_id',$4::text,'quantity',2,'unit_cost',5,'unit_name','piece','batch_number',$5::text))) result",['PUR-'+productB,second,whB,productB,'LOT-'+productB])).rows[0].result;
      expect(purchaseB,JSON.stringify(purchaseB)).toMatchObject({success:true});
      const orderB=(await q("insert into public.orders(order_number,branch_id,order_type,status,cashier_id,subtotal,total) values($1,$2,'takeaway','open',$3,20,20) returning id",['ORDER-'+tag+'-b',second,foreignStaff])).rows[0].id;
      await q('insert into public.order_items(order_id,product_id,quantity,unit_price,total) values($1,$2,1,20,20)',[orderB,productB]);
      await authenticate(foreignStaff);
      await q('set local role authenticated');
      expect(await send(orderB)).toMatchObject({success:true,items_sent_count:1,branch_print_handled:true,branch_print_stations:[{station_code:'drinks',item_count:1,state:'queued'}]});
      expect(await send(orderB)).toMatchObject({success:true,sent:[],branch_print_stations:[]});
      await q('reset role');
      const jobsB=(await q('select branch_id,payload from public.cloud_print_jobs where branch_id=$1',[second])).rows;
      expect(jobsB).toHaveLength(1);
      expect(jobsB[0]).toMatchObject({branch_id:second,payload:{template:{storeName:'Print B',items:[{name:'CI Second cup'}]}}});
      expect(jobsB[0].payload.text).toMatch(/^Print B\n/);
      expect(jobsB[0].payload.template.storeName).not.toContain('Print A');


    } finally { await q('rollback'); }
  }, 60_000);
});
