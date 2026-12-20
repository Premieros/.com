import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const connectionString = process.env.SUPABASE_DB_URL;
const local = !!connectionString && ['localhost','127.0.0.1','[::1]'].includes(new URL(connectionString).hostname);

(local ? describe : describe.skip)('sealed day detail is independent of current business definitions', () => {
  const db = new Client({ connectionString });
  beforeAll(async () => { await db.connect(); });
  afterAll(async () => { await db.end(); });

  it.each(['manual', 'scheduled catch-up'] as const)('%s seals invoice, stock and journal evidence once', async mode => {
    const catchup = mode === 'scheduled catch-up';
    const ids = Array.from({ length: 10 }, () => randomUUID());
    const [org, otherOrg, branch, other, warehouse, product, account, journal, sale, owner] = ids;
    const dates = (await db.query(`select
      ((now() at time zone 'Africa/Cairo')::date - 2)::text as date,
      ((now() at time zone 'Africa/Cairo')::date + 5)::text as open,
      ((now() at time zone 'Africa/Cairo')::date - 3)::text as old`)).rows[0];
    const { date, open, old } = dates;
    const query = (sql: string, args: unknown[] = []) => db.query(sql, args);
    expect((await query('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
    await query('begin');
    try {
      await query("select set_config('app.register_branch','on',true)");
      await query("insert into public.organizations(id,name,slug,is_active) values ($1::uuid,'CI history',$1::uuid::text,true),($2::uuid,'CI other',$2::uuid::text,true)", [org, otherOrg]);
      await query("insert into public.branches(id,organization_id,name) values($1,$2,'CI archive'),($3,$4,'CI other')", [branch, org, other, otherOrg]);
      await query("insert into auth.users(id,email) values($1,'close-detail@example.invalid')", [owner]);
      await query("insert into public.users(id,email,full_name,username,role,branch_id,is_active) values($1,'close-detail@example.invalid','Owner','close-detail-ci','owner',$2,true)", [owner, branch]);
      await query("update public.roles set permissions=permissions||$1::jsonb where role='owner'",[JSON.stringify(['reports.view','reports.financial','history.unlimited'])]);
      await query("select set_config('app.register_branch','off',true),set_config('app.user_id',$1,true),set_config('request.jwt.claim.sub',$1,true)", [owner]);
      await query(`insert into public.branch_settings(branch_id,business_day_mode,business_day_start,business_day_end)
        values($1,'fixed_time','10:00','02:00') on conflict(branch_id) do update set
        business_day_mode='fixed_time',business_day_start='10:00',business_day_end='02:00'`,[branch]);
      const {start_at:start,end_at:end} = (await query('select public._resolve_business_day_window($1,$2) result',[branch,date])).rows[0].result;
      await query("insert into public.warehouses(id,branch_id,name) values($1,$2,'Old warehouse')", [warehouse, branch]);
      await query("insert into public.products(id,branch_id,name,sale_price) values($1,$2,'Old product',10)", [product, branch]);
      await query("insert into public.chart_of_accounts(id,branch_id,code,name,account_type) values($1,$2,'CI-ARCH','Old account','asset')", [account, branch]);
      await query("insert into public.sales(id,branch_id,warehouse_id,invoice_number,subtotal,total,created_at) values($1,$2,$3,'CI-ARCH-1',210,210,$4)", [sale, branch, warehouse, start]);
      await query("insert into public.sale_items(sale_id,product_id,quantity,unit_price,total) select $1,$2,1,10,10 from generate_series(1,21)", [sale, product]);
      await query("insert into public.inventory_ledger(branch_id,product_id,warehouse_id,entry_type,quantity,created_at) values($1,$2,$3,'sale',-21,$4),($1,$2,$3,'sale',-7,$5)", [branch,product,warehouse,start,end]);
      await query("insert into public.journal_entries(id,branch_id,entry_date,entry_number) values($1,$2,$3,'CI-ARCH-J01')", [journal,branch,date]);
      await query("insert into public.journal_entry_lines(journal_entry_id,account_id,debit,credit) values($1,$2,210,0),($1,$2,0,210)", [journal,account]);
      await query("insert into public.daily_closes(branch_id,business_date,report_snapshot) values($1,$2,'{}')",[branch,old]);
      if (catchup) {
        // Nothing was sealed at cutoff; these names change before the worker catches up.
        await query("update public.products set name='Later product' where id=$1", [product]);
        await query("update public.warehouses set name='Later warehouse' where id=$1", [warehouse]);
        await query("update public.chart_of_accounts set name='Later account' where id=$1", [account]);
        await query(`insert into public.business_day_state(branch_id,business_date,started_at)
          values($1,$2,$3) on conflict(branch_id) do update
          set business_date=excluded.business_date,started_at=excluded.started_at`, [branch,date,start]);
        const run = (await query('select private.run_due_business_day_closes() result')).rows[0].result;
        expect(run.errors.filter((e: {branch_id:string}) => e.branch_id === branch)).toEqual([]);
        expect(run.closed.filter((x: {branch_id:string,business_date:string}) => x.branch_id === branch && x.business_date === date)).toHaveLength(1);
      } else {
        const closed = (await query('select public._finalize_day_close($1,$2,$3) result',[branch,date,owner])).rows[0].result;
        expect(closed).toMatchObject({success:true,already_closed:false});
      }
      const saved = (await query('select id,report_snapshot,closed_at from public.daily_closes where branch_id=$1 and business_date=$2',[branch,date])).rows[0];
      expect(saved.report_snapshot).toMatchObject({net_sales:210});
      await query("select set_config('app.jwt',$1,true)",[JSON.stringify({sub:owner,role:'authenticated'})]);
      const read = async (kind: string, cursor: string | null = null, day = date, b = branch) => (await query('select public.get_closed_day_detail($1,$2,$3,$4) result',[b,day,kind,cursor])).rows[0].result;
      const page = await read('sale_item');
      expect(page.status).toBe('recorded');
      expect(page.rows).toHaveLength(20);
      expect(page.rows[0].evidence).toMatchObject({product_name:'Old product',product_name_source:'posting',warehouse_name:catchup?'Later warehouse':'Old warehouse',warehouse_name_source:'capture',unit_price:10,total:10});
      const page2 = await read('sale_item',page.next_cursor);
      expect(page2.rows).toHaveLength(1);
      expect(page2.next_cursor).toBeNull();
      const stock = await read('stock_movement');
      expect(stock.rows).toHaveLength(1); // exact end belongs to the next day
      expect(stock.rows[0].evidence).toMatchObject({product_name:'Old product',warehouse_name:catchup?'Later warehouse':'Old warehouse',warehouse_name_source:'capture',quantity:-21});
      const book = await read('journal_line');
      expect(book.rows.map((x: { evidence: { debit: number; credit: number } }) => [x.evidence.debit,x.evidence.credit])).toEqual(expect.arrayContaining([[210,0],[0,210]]));
      expect(book.rows[0].evidence).toMatchObject({account_name:catchup?'Later account':'Old account',account_name_source:'capture',account_code:'CI-ARCH'});
      await query("update public.products set name='New product',is_active=false where id=$1", [product]);
      await query("update public.warehouses set name='New warehouse' where id=$1", [warehouse]);
      await query("update public.chart_of_accounts set name='New account' where id=$1", [account]);
      if (catchup) {
        expect(Date.parse(page.captured_at)).toBeGreaterThan(new Date(saved.closed_at).getTime());
        const retry = (await query('select private.run_due_business_day_closes() result')).rows[0].result;
        expect(retry.errors.filter((e: {branch_id:string}) => e.branch_id === branch)).toEqual([]);
        expect(retry.closed.filter((x: {branch_id:string}) => x.branch_id === branch)).toHaveLength(0);
      } else {
        const retry = (await query('select public._finalize_day_close($1,$2,$3) result',[branch,date,owner])).rows[0].result;
        expect(retry).toMatchObject({success:true,already_closed:true,daily_close_id:saved.id});
      }
      expect((await query('select count(*)::int n from private.closed_day_detail_manifests where close_id=$1',[saved.id])).rows[0].n).toBe(1);
      expect((await query('select report_snapshot from public.daily_closes where branch_id=$1 and business_date=$2',[branch,old])).rows[0].report_snapshot).toEqual({});
      expect(await read('sale_item')).toEqual(page);
      expect(await read('stock_movement')).toEqual(stock);
      expect(await read('journal_line')).toEqual(book);
      expect(await read('sale_item',null,open)).toEqual({status:'day_not_closed'});
      expect(await read('sale_item',null,old)).toEqual({status:'historical_detail_unavailable'});
      const grants = (await query("select has_function_privilege('anon','public.get_closed_day_detail(uuid,date,text,text)','EXECUTE') anon, has_table_privilege('authenticated','private.closed_day_detail_lines','SELECT') direct,has_table_privilege('authenticated','public.daily_closes','INSERT') insert_close")).rows[0];
      expect(grants).toEqual({anon:false,direct:false,insert_close:false});
      await query('savepoint immutable_close');
      await expect(query("update public.daily_closes set report_snapshot='{}' where branch_id=$1 and business_date=$2",[branch,date])).rejects.toThrow('DAY_CLOSE_SNAPSHOT_IMMUTABLE');
      await query('rollback to savepoint immutable_close');
      await query('set local role authenticated');
      await expect(read('sale_item',null,date,other)).rejects.toThrow('BRANCH_ACCESS_DENIED');
    } finally { await query('rollback'); }
  });
});
