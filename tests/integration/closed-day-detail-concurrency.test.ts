import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

const connectionString = process.env.SUPABASE_DB_URL;
const local = !!connectionString && ['localhost','127.0.0.1','[::1]'].includes(new URL(connectionString).hostname);

(local ? describe : describe.skip)('daily close racing a synthetic checkout commit', () => {
 it.each([true, false])('includes invoice, stock and journal together when commit precedes the snapshot: %s', async committedBefore => {
 const [seed,checkout,close,observe] = [0,1,2,3].map(()=>new Client({connectionString, statement_timeout: 5000}));
 const clients=[seed,checkout,close,observe];
 let result: Promise<unknown> | undefined;
 let fixtureCreated = false;
 const [org,branch,warehouse,product,account,sale,journal,admin]=Array.from({length:8},()=>randomUUID());
 await Promise.all(clients.map(c=>c.connect()));
 try {
  expect((await seed.query('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
  const date='2026-01-14';
  const mail = `ci-archive-${admin}@example.invalid`;
  await seed.query("select set_config('app.register_branch','on',false)");
  await seed.query("insert into auth.users(id,email) values($1,$2)",[admin,mail]);
  await seed.query("insert into public.users(id,email,full_name,role,is_active) values($1,$2,'CI archive cleanup','super_admin',true)",[admin,mail]);
  await seed.query("select set_config('app.register_branch','off',false)");
  await seed.query("insert into public.organizations(id,name,slug) values($1,'CI Race',$1::uuid::text)",[org]);
  fixtureCreated = true;
  await seed.query("insert into public.branches(id,name,organization_id) values($1,'CI Race Branch',$2)",[branch,org]);
  await seed.query("insert into public.branch_settings(branch_id,business_day_mode,business_day_start,business_day_end) values($1,'fixed_time','10:00','02:00') on conflict(branch_id) do update set business_day_mode='fixed_time',business_day_start='10:00',business_day_end='02:00'",[branch]);
  const at=(await seed.query("select ((public._resolve_business_day_window($1,$2)->>'start_at')::timestamptz+interval '1 minute') at_time",[branch,date])).rows[0].at_time;
  await seed.query("insert into public.warehouses(id,branch_id,name) values($1,$2,'CI Warehouse')",[warehouse,branch]);
  await seed.query("insert into public.products(id,branch_id,name,sale_price) values($1,$2,'CI Product',10)",[product,branch]);
  await seed.query("insert into public.chart_of_accounts(id,branch_id,code,name,account_type) values($1,$2,'CI-RACE','CI Account','asset')",[account,branch]);
  const {pid}=(await close.query('select pg_backend_pid() pid')).rows[0];
  await checkout.query('begin');
  // Test-only barrier after report assembly, before the first detail SELECT.
  if (!committedBefore) await checkout.query('lock table private.closed_day_detail_manifests in access exclusive mode');
  await checkout.query("insert into public.sales(id,branch_id,warehouse_id,invoice_number,subtotal,total,created_at) values($1,$2,$3,$4,10,10,$5)",[sale,branch,warehouse,`CI-RACE-${sale}`,at]);
  await checkout.query("insert into public.sale_items(sale_id,product_id,quantity,unit_price,total) values($1,$2,1,10,10)",[sale,product]);
  await checkout.query("insert into public.inventory_ledger(branch_id,product_id,warehouse_id,entry_type,reference_type,reference_id,quantity,created_at) values($1,$2,$3,'sale','sale',$4,-1,$5)",[branch,product,warehouse,sale,at]);
  await checkout.query("insert into public.journal_entries(id,branch_id,entry_date,entry_number,reference_type,reference_id) values($1,$2,$3,$4,'sale',$5)",[journal,branch,date,`CI-J-${journal.slice(0,12)}`,sale]);
  await checkout.query("insert into public.journal_entry_lines(journal_entry_id,account_id,debit,credit) values($1,$2,10,0),($1,$2,0,10)",[journal,account]);
  if (committedBefore) await checkout.query('commit');
  const closing = close.query('select public._finalize_day_close($1,$2,null) result',[branch,date]);
  result = closing;
  // Wait on a real database lock, not on arbitrary timings or a manual signal.
  if (!committedBefore) {
   let waiting=false;
   for(let i=0;i<100&&!waiting;i++){
    waiting=(await observe.query("select exists(select 1 from pg_locks where pid=$1 and relation=to_regclass('private.closed_day_detail_manifests') and not granted) waiting",[pid])).rows[0].waiting;
    if(!waiting)await new Promise(r=>setTimeout(r,20));
   }
   expect(waiting, 'close reached archive barrier').toBe(true);
   await checkout.query('commit');
  }
  const sealed=(await closing).rows[0].result;
  expect(sealed).toMatchObject({success:true,report:{ net_sales: committedBefore ? 10 : 0 }});
  expect(sealed.report.sales_details).toHaveLength(committedBefore ? 1 : 0);
  const groups=(await seed.query('select kind,count(*)::int n from private.closed_day_detail_lines where close_id=$1 group by kind order by kind',[sealed.daily_close_id])).rows;
  expect(groups).toEqual(committedBefore ? [
   {kind:'journal_line',n:2}, {kind:'sale_item',n:1}, {kind:'stock_movement',n:1},
  ] : []);
  expect((await seed.query('select count(*)::int n from public.sales where id=$1',[sale])).rows[0].n).toBe(1);
  const retry=(await close.query('select public._finalize_day_close($1,$2,null) result',[branch,date])).rows[0].result;
  expect(retry).toMatchObject({success:true,already_closed:true,daily_close_id:sealed.daily_close_id,report:sealed.report});
 } finally {
  await checkout.query('rollback').catch(()=>{});
  await result?.catch(()=>{});
  try {
   if(fixtureCreated) {
    await seed.query("select set_config('app.user_id',$1,false),set_config('request.jwt.claim.sub',$1,false)",[admin]);
    const cleanup = (await seed.query("select public.super_admin_delete_organization($1,'CI Race','DELETE') result",[org])).rows[0].result;
    expect(cleanup).toMatchObject({success:true});
   }
   // The last-admin safeguard can refuse removal of the stub actor.
   // This local CI auth row has no real credentials and the CI database is discarded.
  } finally { await Promise.all(clients.map(c=>c.end())); }
 }
 }, 14000);
});
