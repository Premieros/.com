import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const connectionString = process.env.SUPABASE_DB_URL;
const local = !!connectionString && ['localhost','127.0.0.1','[::1]'].includes(new URL(connectionString).hostname);

(local ? describe : describe.skip)('fixed day close assigns cutoff once', () => {
  const db = new Client({ connectionString });
  beforeAll(async () => { await db.connect(); });
  afterAll(async () => { await db.end(); });

  it('seals sales, tender totals, expenses, cash purchases and adjoining shifts only once', async () => {
    const [org,branch,owner,warehouse,account,treasury,oldShift,newShift] = Array.from({length:8},()=>randomUUID());
    const [before,exact,after] = Array.from({length:3},()=>randomUUID());
    const date = '2026-11-12', next = '2026-11-13', legacy = '2026-11-11';
    const email = `ci-cutoff-${owner}@example.invalid`;
    const query = (sql:string,args:unknown[]=[]) => db.query(sql,args);
    expect((await query('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
    await query('begin');
    try {
      await query("select set_config('app.register_branch','on',true)");
      await query("insert into public.organizations(id,name,slug,is_active) values($1,'CI close boundary',$1::uuid::text,true)",[org]);
      await query("insert into public.branches(id,organization_id,name) values($1,$2,'CI close boundary')",[branch,org]);
      await query("insert into auth.users(id,email) values($1,$2)",[owner,email]);
      await query("insert into public.users(id,email,full_name,username,role,branch_id,is_active) values($1,$2,'CI cutoff owner',$3,'owner',$4,true)",[owner,email,owner.slice(0,12),branch]);
      await query("select set_config('app.register_branch','off',true),set_config('app.user_id',$1,true),set_config('request.jwt.claim.sub',$1,true)",[owner]);
      await query(`insert into public.branch_settings(branch_id,business_day_mode,business_day_start,business_day_end)
        values($1,'fixed_time','02:00','02:00') on conflict(branch_id) do update set
        business_day_mode='fixed_time',business_day_start='02:00',business_day_end='02:00'`,[branch]);
      const {start_at:start,end_at:end}=(await query('select public._resolve_business_day_window($1,$2) result',[branch,date])).rows[0].result;
      const following=(await query('select public._resolve_business_day_window($1,$2) result',[branch,next])).rows[0].result;
      expect(end).toBe(following.start_at);
      await query("insert into public.warehouses(id,branch_id,name) values($1,$2,'CI warehouse')",[warehouse,branch]);
      await query("insert into public.chart_of_accounts(id,branch_id,code,name,account_type) values($1,$2,'CI-BOUNDARY','CI cash','asset')",[account,branch]);
      await query("insert into public.treasury_accounts(id,branch_id,account_id,account_type,account_name,scope,kind) values($1,$2,$3,'cash','CI boundary cash','branch','branch_cash')",[treasury,branch,account]);
      // Adjoining closed shifts: the ending shift belongs only to the previous
      // reporting window, and the newly opened shift belongs only to the next.
      await query(`insert into public.shifts(id,branch_id,cashier_id,status,opened_at,closed_at,opening_amount)
        values($1,$3,$4,'closed',$5,$6,0),($2,$3,$4,'closed',$6,$6::timestamptz+interval '1 hour',0)`,[oldShift,newShift,branch,owner,start,end]);
      // Distinct amounts make loss and double-counts observable. Exact times
      // are generated in PostgreSQL, not rounded through JS Date.
      await query(`insert into public.sales(id,branch_id,warehouse_id,cashier_id,invoice_number,subtotal,total,paid_amount,payment_method,created_at)
        values($1,$4,$5,$6,'CI-BOUNDARY-BEFORE',10,10,10,'cash',$7::timestamptz-interval '1 microsecond'),
              ($2,$4,$5,$6,'CI-BOUNDARY-EXACT',20,20,20,'cash',$7),
              ($3,$4,$5,$6,'CI-BOUNDARY-AFTER',30,30,30,'cash',$7::timestamptz+interval '1 microsecond')`,[before,exact,after,branch,warehouse,owner,end]);
      await query(`insert into public.sale_payments(sale_id,branch_id,payment_method,amount,created_at)
        values($1,$4,'cash',10,$5::timestamptz-interval '1 microsecond'),
              ($2,$4,'cash',20,$5),
              ($3,$4,'cash',30,$5::timestamptz+interval '1 microsecond')`,[before,exact,after,branch,end]);
      await query(`insert into public.expenses(branch_id,description,amount,payment_method,status,treasury_account_id,created_by,created_at)
        values($1,'CI before',1,'cash','posted',$2,$3,$4::timestamptz-interval '1 microsecond'),
              ($1,'CI exact',2,'cash','posted',$2,$3,$4),
              ($1,'CI after',3,'cash','posted',$2,$3,$4::timestamptz+interval '1 microsecond')`,[branch,treasury,owner,end]);
      await query(`insert into public.purchases(branch_id,warehouse_id,buyer_id,invoice_number,subtotal,total,paid_amount,payment_method,status,created_at)
        values($1,$2,$3,'CI-P-BEFORE',4,4,4,'cash','completed',$4::timestamptz-interval '1 microsecond'),
              ($1,$2,$3,'CI-P-EXACT',5,5,5,'cash','completed',$4),
              ($1,$2,$3,'CI-P-AFTER',6,6,6,'cash','completed',$4::timestamptz+interval '1 microsecond')`,[branch,warehouse,owner,end]);
      const sentinel={net_sales:999,legacy:true};
      await query('insert into public.daily_closes(branch_id,business_date,report_snapshot) values($1,$2,$3::jsonb)',[branch,legacy,JSON.stringify(sentinel)]);
      const seal=async(day:string)=>(await query('select public._finalize_day_close($1,$2,$3) result',[branch,day,owner])).rows[0].result;
      const one=await seal(date), two=await seal(next);
      expect(one).toMatchObject({success:true,already_closed:false,report:{
        window_end_inclusive:false,invoice_count:1,net_sales:10,cash_sales:10,
        expenses:1,cash_expenses:1,cash_purchases:4,cash_after_outflows:5,shift_count:1,
        sales_details:[expect.objectContaining({sale_id:before})],
        payment_methods:[expect.objectContaining({method:'cash',invoice_count:1,sales_total:10})],
        shifts:[expect.objectContaining({shift_id:oldShift})]
      }});
      expect(two).toMatchObject({success:true,already_closed:false,report:{
        window_end_inclusive:false,invoice_count:2,net_sales:50,cash_sales:50,
        expenses:5,cash_expenses:5,cash_purchases:11,cash_after_outflows:34,shift_count:1,
        sales_details:[expect.objectContaining({sale_id:exact}),expect.objectContaining({sale_id:after})],
        payment_methods:[expect.objectContaining({method:'cash',invoice_count:2,sales_total:50})],
        shifts:[expect.objectContaining({shift_id:newShift})]
      }});
      expect((await seal(date)).report).toEqual(one.report);
      expect((await seal(next)).report).toEqual(two.report);
      expect((await seal(legacy)).report).toEqual(sentinel);
      // Live report endpoint remains inclusive: an operation at transaction now()
      // is visible immediately, without waiting for the next query/transaction.
      const liveDay=(await query("select (now() at time zone 'Africa/Cairo')::date::text AS business_date")).rows[0].business_date;
      const liveSale=randomUUID();
      await query("insert into public.sales(id,branch_id,warehouse_id,invoice_number,subtotal,total,paid_amount,payment_method,created_at) values($1,$2,$3,'CI-LIVE-EXACT',42,42,42,'cash',now())",[liveSale,branch,warehouse]);
      const live=(await query(`select private.normalize_day_close_cash(
        private.build_day_closing_report_from_window($1,$2,jsonb_build_object(
          'start_at',now()-interval '1 hour','end_at',now(),'mode','fixed_time','active_state',true)), $1) result`,[branch,liveDay])).rows[0].result;
      expect(live).toMatchObject({window_end_inclusive:true,invoice_count:1,net_sales:42,cash_sales:42});
    } finally { await query('rollback'); }
  });
});
