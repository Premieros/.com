import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { expect, it } from 'vitest';

const url = process.env.SUPABASE_DB_URL;
const local = !!url && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
const proposals = [
  'finance_instruments_register.sql',
  'finance_instrument_document_locking.sql',
  'finance_instrument_cheque_write.sql',
  'finance_instrument_cheque_clear.sql',
  'finance_instrument_cleared_cheque_return.sql',
  'finance_incoming_cheque_record.sql',
  'finance_incoming_cheque_list.sql',
  'finance_incoming_cheque_allocations_as_of.sql',
  'finance_incoming_cheque_aging_candidate.sql',
  'finance_incoming_cheque_aging_summary_candidate.sql',
  'finance_incoming_cheque_open_invoices_candidate.sql',
  'finance_incoming_cheque_collection_candidate.sql',
  'finance_incoming_cheque_employee_aging_candidate.sql',
  'finance_incoming_cheque_collection_choices.sql',
  'finance_incoming_cheque_attempts.sql',
  'finance_incoming_cheque_journal_evidence.sql',
  'finance_incoming_cheque_lifecycle_choices.sql',
];

(local ? it : it.skip)('rehearses incoming cheque receipt, clearance and bank-confirmed return on the full Premier baseline without opening production grants', async () => {
  const db = new Client({ connectionString: url });
  await db.connect();
  const q = (sql: string, args: unknown[] = []) => db.query(sql, args);
  const scalar = async (sql: string, args: unknown[] = []) => (await q(sql, args)).rows[0].result;
  const useUser = async (id: string) => {
    await q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)", [id, JSON.stringify({sub:id,role:'authenticated'})]);
  };
  const rejects = async (sql: string, args: unknown[], error: RegExp) => {
    await q('SAVEPOINT negative_case');
    try {
      await expect(q(sql,args)).rejects.toThrow(error);
    } finally {
      await q('ROLLBACK TO SAVEPOINT negative_case');
      await q('RELEASE SAVEPOINT negative_case');
    }
  };
  try {
    expect(await scalar('select auth.is_ci_stub() result')).toBe(true);
    expect(await scalar("select to_regprocedure('public.finance_instrument_receive_cheque(uuid,uuid)') is null result")).toBe(true);
    await q('BEGIN');
    await q("SET LOCAL TIME ZONE 'Africa/Cairo'");
    await q("SET LOCAL lock_timeout='5s'");
    const cairoDate = await scalar("select (transaction_timestamp() at time zone 'Africa/Cairo')::date::text result");
    // Choose a real session timezone whose date differs at this exact
    // transaction timestamp (works at any CI run time, not just midnight).
    const foreignZone = await scalar(`select case when
      (transaction_timestamp() at time zone 'Pacific/Kiritimati')::date <>
      (transaction_timestamp() at time zone 'Africa/Cairo')::date
      then 'Pacific/Kiritimati' else 'Etc/GMT+12' end result`);
    const differentSessionDate = async <T>(fn: () => Promise<T>) => {
      await q("select set_config('TimeZone',$1,true)",[foreignZone]);
      try {
        expect(await scalar('select current_date::text result')).not.toBe(cairoDate);
        const result = await fn();
        // Function-local SET must not leak the Cairo timezone to the caller.
        expect(await scalar('select current_date::text result')).not.toBe(cairoDate);
        return result;
      } finally { await q("SET LOCAL TIME ZONE 'Africa/Cairo'"); }
    };
    const assertCairoJournal = async (id:string) =>
      expect(await scalar('select entry_date::text result from public.journal_entries where id=$1',[id])).toBe(cairoDate);

    // Use the CI-replayed real schema and writer bodies. The proposed objects,
    // temporary test identities, and all ledger rows are rolled back together.
    for (const name of proposals) await q(readFileSync('supabase/proposals/'+name,'utf8'));
    const agingReadSignature='private.finance_incoming_cheque_visible_allocations(uuid,date)';
    for (const role of ['anon','authenticated','service_role']) {
      expect(await scalar("select has_function_privilege($1,$2,'EXECUTE') result",[role,agingReadSignature])).toBe(false);
    }
    // Only the disposable transaction gets the exact reader permission.
    await q('GRANT EXECUTE ON FUNCTION '+agingReadSignature+' TO authenticated,service_role');
    const [org, otherOrg, branch, otherBranch, user, viewer, customer, otherCustomer, sale, otherSale, draft, receipt, returned, holding] =
      Array.from({ length:14 },()=>randomUUID());
    const note = 'CI-'+draft.slice(0,8);
    await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]','global',true) on conflict(role) do nothing");
    await q("insert into public.organizations(id,name,slug,is_active,business_type) values($1,'CI cheque',$1::uuid::text,true,'restaurant'),($2,'CI other',$2::uuid::text,true,'restaurant')",[org,otherOrg]);
    await q("insert into public.branches(id,name,organization_id,is_active) values($1,'CI cheque',$3,true),($2,'CI other',$4,true)",[branch,otherBranch,org,otherOrg]);
    await q("insert into private.finance_incoming_cheque_pilots(branch_id,enabled) values($1,true)",[branch]);
    await q("select set_config('app.register_branch','on',true)");
    for(const [person,role] of [[user,'super_admin'],[viewer,'cashier']]) {
      await q("insert into auth.users(id,email) values($1,$2)",[person,person+'@ci.invalid']);
      await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI holder',$3,$4,true)",[person,person+'@ci.invalid',role,branch]);
    }
    await q("select set_config('app.register_branch','off',true)");
    await useUser(user);
    // The native POS fixture may use deferred credit only for an employee
    // customer. Targeted collection still uses #486's generic invoice path.
    await q("insert into public.customers(id,branch_id,name,customer_type) values($1,$2,'CI customer','employee'),($3,$4,'CI other','employee')",[customer,branch,otherCustomer,otherBranch]);
    await q("insert into public.sales(id,branch_id,customer_id,invoice_number,subtotal,total,paid_amount,refunded_amount,status,payment_method) values($1,$2,$3,$7,200,200,0,0,'completed','credit'),($4,$5,$6,$8,200,200,0,0,'completed','credit')",[sale,branch,customer,otherSale,otherBranch,otherCustomer,note+'-A',note+'-B']);
    await q('select public.seed_account_mappings($1)',[branch]);
    await q("insert into public.chart_of_accounts(id,branch_id,code,name,account_type) values($1,$2,'CI-CHEQUE','CI cheque holding','asset')",[holding,branch]);
    const [alternative,foreignHolding,inactiveHolding] = Array.from({length:3},()=>randomUUID());
    await q("insert into public.chart_of_accounts(id,branch_id,code,name,account_type,is_active) values($1,$4,'CI-CHQ-ALT','CI alternative','asset',true),($2,$5,'CI-CHQ-OTHER','CI foreign','asset',true),($3,$4,'CI-CHQ-INACTIVE','CI inactive','asset',false)",[alternative,foreignHolding,inactiveHolding,branch,otherBranch]);
    const configSignature='public.finance_incoming_cheque_configure(uuid,uuid)';
    const configSql='select public.finance_incoming_cheque_configure($1,$2) result';
    for(const role of ['anon','authenticated','service_role'])
      expect(await scalar("select has_function_privilege($1,$2,'EXECUTE') result",[role,configSignature])).toBe(false);
    await q('GRANT EXECUTE ON FUNCTION '+configSignature+' TO authenticated');
    await useUser(viewer);
    await q('SET LOCAL ROLE authenticated');
    await rejects(configSql,[branch,holding],/NOT_ALLOWED/);
    await q('RESET ROLE');
    await useUser(user);
    const canonicalAR=await scalar("select public.resolve_account_key($1,'ar','1100') result",[branch]);
    const configCashAccount=await scalar("select public.resolve_account_key($1,'cash') result",[branch]);
    const mappingRow=()=>scalar("select to_jsonb(m) result from private.finance_instrument_posting_accounts m where branch_id=$1",[branch]);
    await q('SET LOCAL ROLE authenticated');
    await rejects(configSql,[branch,foreignHolding],/ACCOUNT_MAPPING_REQUIRED/);
    await rejects(configSql,[branch,inactiveHolding],/ACCOUNT_MAPPING_REQUIRED/);
    await rejects(configSql,[branch,configCashAccount],/ACCOUNT_MAPPING_REQUIRED/);
    await rejects(configSql,[branch,canonicalAR],/ACCOUNT_MAPPING_REQUIRED/);
    expect(await scalar(configSql,[branch,holding])).toEqual({branch_id:branch,party_account_id:canonicalAR,holding_account_id:holding,configured:true});
    await q('RESET ROLE');
    const configuredSnapshot=await mappingRow();
    expect(configuredSnapshot).toMatchObject({configured_by:user,holding_account_id:holding,party_account_id:canonicalAR});
    await q('SET LOCAL ROLE authenticated');
    expect(await scalar(configSql,[branch,holding])).toMatchObject({configured:true});
    await q('RESET ROLE');
    expect(await mappingRow()).toEqual(configuredSnapshot);


    const ordinaryJournal = await scalar(`select public._post_journal_entry($1,'ci_unrelated_finance_proof',$2,$3,'CI ordinary journal',
      jsonb_build_array(jsonb_build_object('account_code','CI-CHEQUE','debit',5,'credit',0),
                        jsonb_build_object('account_key','ar','debit',0,'credit',5,'customer_id',$4::uuid))) result`,
      [branch,randomUUID(),note+'-ORDINARY',customer]);
    const genericReverse = (id: string) => scalar("select public.reverse_journal_entry($1,'CI generic reversal',current_date) result",[id]);
    expect(await scalar("select has_table_privilege('authenticated','private.finance_instrument_reversal_permits','INSERT,DELETE') result")).toBe(false);
    await q('SET LOCAL ROLE authenticated');
    expect(await genericReverse(ordinaryJournal)).toMatchObject({success:true});
    await q('RESET ROLE');
    expect(await scalar('select count(*)::int result from public.journal_entries where reversal_of=$1',[ordinaryJournal])).toBe(1);

    const previousPeriod = await scalar("insert into public.accounting_periods(organization_id, period_start, period_end, name,status,closed_at) values($1, (date_trunc('month',current_date)-interval '1 month')::date,(date_trunc('month',current_date)-interval '1 day')::date,'CI closed prior period','CLOSED',transaction_timestamp()) returning id result",[org]);
    const closedSnapshot = () => scalar('select to_jsonb(p) result from public.accounting_periods p where id=$1',[previousPeriod]);
    const before = await closedSnapshot();
    const treasury = () => scalar("select jsonb_build_object('transactions',(select count(*) from public.treasury_transactions where branch_id=$1),'tender_journal_lines',(select count(*) from public.journal_entry_lines l join public.journal_entries j on j.id=l.journal_entry_id where j.branch_id=$1 and l.account_id in (public.resolve_account_key($1,'cash'),public.resolve_account_key($1,'bank')))) result",[branch]);
    const treasuryStart = await treasury();
    const draftSql = "select public.finance_instrument_save_draft($1,$2,'incoming_cheque',$3,$4,$5,120,current_date,current_date+2) result";
    // This release candidate intentionally rejects non-incoming instruments.
    for (const kind of ['outgoing_cheque', 'note_payable']) {
      await rejects("select public.finance_instrument_save_draft($1,$2,$3,$4,$5,$6,120,current_date,current_date+2) result", [randomUUID(),branch,kind,note,customer,sale], /INVALID_INSTRUMENT/);
    }
    await rejects(draftSql,[draft,branch,note,customer,otherSale],/DOCUMENT_SCOPE/);
    expect(await scalar(draftSql,[draft,branch,note,customer,sale])).toBe(draft);
    expect(await scalar(draftSql,[draft,branch,note,customer,sale])).toBe(draft);
    const receiveSql = "select public.finance_instrument_receive_cheque($1,$2) result";
    const returnSql = "select public.finance_instrument_return_pending($1,$2,$3,current_date) result";
    const position = () => scalar('select private.finance_instrument_invoice_position($1) result',[draft]);
    const allocation = (b = branch, priorDay = false) => scalar(
      `select coalesce(sum(allocated),0)::float8 result
        from private.finance_incoming_cheque_allocations_as_of($1,current_date-$2::int)
        where document_id=$3 and party_id=$4`, [b, priorDay ? 1 : 0,sale,customer]);
    expect(await allocation()).toBe(0);
    expect(await scalar("select has_function_privilege('authenticated','private.finance_incoming_cheque_allocations_as_of(uuid,date)','EXECUTE') result")).toBe(false);
    const aging = async () => {
      await q('SET LOCAL ROLE authenticated');
      try {
        const rows = await scalar('select public.get_ar_aging($1,current_date) result',[branch]);
        const summary = await scalar('select public.get_aging_summary($1,current_date) result',[branch]);
        expect(Number(summary.ar_open)).toBe(rows.reduce((sum:number,row:{open_amount:number})=>sum+Number(row.open_amount),0));
        for(const bucket of ['0_30','31_60','61_90','90_plus']){
          expect(Number(summary.ar[bucket])).toBe(rows.reduce((sum:number,row:Record<string,number>)=>sum+Number(row['bucket_'+bucket]),0));
        }
        return Number(rows.find((r:{customer_id:string})=>r.customer_id===customer)?.open_amount ?? 0);
      } finally { await q('RESET ROLE'); }
    };
    expect(await aging()).toBe(200);
    const readAsAuthenticated = async (query:string,args:unknown[]) => {
      await q('SET LOCAL ROLE authenticated');
      try { return await scalar(query,args); }
      finally { await q('RESET ROLE'); }
    };
    const customerSignature='public.finance_incoming_cheque_customers(uuid,uuid)';
    const customerSql='select public.finance_incoming_cheque_customers($1,$2) result';
    for(const role of ['anon','authenticated','service_role']) {
      expect(await scalar("select has_function_privilege($1,$2,'EXECUTE') result",[role,customerSignature])).toBe(false);
    }
    await q('GRANT EXECUTE ON FUNCTION '+customerSignature+' TO authenticated');
    const customerPage=await readAsAuthenticated(customerSql,[branch,null]);
    expect(customerPage).toMatchObject({branch_id:branch,has_more:false,next_id:null,rows:[{id:customer,branch_id:branch,name:'CI customer'}]});
    expect((await readAsAuthenticated(customerSql,[branch,customer])).rows).toEqual([]);
    await useUser(viewer);
    await q('SET LOCAL ROLE authenticated');
    await rejects(customerSql,[branch,null],/NOT_ALLOWED/);
    await q('RESET ROLE');
    await useUser(user);
    const choiceSignature='public.finance_incoming_cheque_collectible_invoices(uuid,uuid,timestamptz,uuid)';
    const choiceSql='select public.finance_incoming_cheque_collectible_invoices($1,$2,$3::timestamptz,$4::uuid) result';
    for (const role of ['anon','authenticated','service_role']) {
      expect(await scalar("select has_function_privilege($1,$2,'EXECUTE') result",[role,choiceSignature])).toBe(false);
    }
    await q('GRANT EXECUTE ON FUNCTION '+choiceSignature+' TO authenticated');
    const choices = async (b=branch,c=customer,at:string|null=null,id:string|null=null) =>
      readAsAuthenticated(choiceSql,[b,c,at,id]);
    const choice = async () => (await choices()).rows.find((r:{id:string})=>r.id===sale);
    await useUser(viewer);
    await q('SET LOCAL ROLE authenticated');
    await rejects(choiceSql,[branch,customer,null,null],/NOT_ALLOWED/);
    await q('RESET ROLE');
    await useUser(user);
    await q('SET LOCAL ROLE authenticated');
    await rejects(choiceSql,[otherBranch,customer,null,null],/NOT_ALLOWED/);
    await q('RESET ROLE');
    expect(await choice()).toMatchObject({native_paid:'0.00',instrument_paid:'0.00',open_amount:'200.00'});
    const positionSignature='public.finance_incoming_cheque_sale_positions(uuid,uuid[])';
    const positionSql='select public.finance_incoming_cheque_sale_positions($1,$2::uuid[]) result';
    for(const role of ['anon','authenticated','service_role']) {
      expect(await scalar("select has_function_privilege($1,$2,'EXECUTE') result",[role,positionSignature])).toBe(false);
    }
    await q('GRANT EXECUTE ON FUNCTION '+positionSignature+' TO authenticated');
    const salePosition=async()=>(await readAsAuthenticated(positionSql,[branch,[sale]])).rows[0];
    expect(await salePosition()).toMatchObject({id:sale,branch_id:branch,total:'200.00',native_paid:'0.00',
      instrument_paid:'0.00',effective_paid:'0.00',open_amount:'200.00'});
    await q('SET LOCAL ROLE authenticated');
    await rejects(positionSql,[branch,[sale,otherSale]],/NOT_ALLOWED/);
    await rejects(positionSql,[branch,[sale,sale]],/INVALID_SALE_IDS/);
    await q('RESET ROLE');
    const openInvoice = async () => {
      const rows = await readAsAuthenticated('select public.get_open_invoices($1,\'ar\',current_date) result',[branch]);
      const row = rows.find((x:{invoice_id:string})=>x.invoice_id===sale);
      return Object.fromEntries(['paid','native_paid','instrument_paid','open_amount'].map(k=>[k,Number(row?.[k] ?? 0)]));
    };
    const statementNet = async () => {
      const result = await readAsAuthenticated('select public.get_party_statement($1,\'ar\',$2,null,current_date) result',[branch,customer]);
      return result.rows.reduce((n:number,row:{debit:number;credit:number})=>n + Number(row.debit)-Number(row.credit),0);
    };
    const statementBefore = await statementNet();
    expect(await openInvoice()).toEqual({paid:0,native_paid:0,instrument_paid:0,open_amount:200});


    const cashSql = "select public.receive_payment($1,$2,$3,'cash',$4,null) result";
    const cash = async (amount:number) => scalar(cashSql,[customer,branch,amount,sale]);

    await useUser(viewer);
    await rejects(receiveSql,[draft,receipt],/NOT_ALLOWED/);
    await useUser(user);
    await q('SET LOCAL ROLE authenticated');
    await rejects(receiveSql,[draft,receipt],/permission denied/);
    await q('RESET ROLE');

    // Even a tampered private mapping must not be used for a new receipt.
    await q('SAVEPOINT invalid_cheque_mapping');
    await q("update private.finance_instrument_posting_accounts set party_account_id=$2 where branch_id=$1",[branch,alternative]);
    await rejects(receiveSql,[draft,receipt],/ACCOUNT_MAPPING_REQUIRED/);
    expect(await scalar("select count(*)::int result from public.journal_entries where reference_id=$1 and reference_type='finance_instrument_recognition'",[draft])).toBe(0);
    await q('ROLLBACK TO SAVEPOINT invalid_cheque_mapping');
    const journal = await differentSessionDate(() => scalar(receiveSql,[draft,receipt]));
    await q('SET LOCAL ROLE authenticated');
    await rejects(configSql,[branch,alternative],/CHEQUE_ACCOUNT_MAPPING_LOCKED/);
    expect(await scalar(configSql,[branch,holding])).toMatchObject({configured:true});
    await q('RESET ROLE');
    expect(await mappingRow()).toEqual(configuredSnapshot);
    await q('REVOKE EXECUTE ON FUNCTION '+configSignature+' FROM authenticated');

    await assertCairoJournal(journal);
    expect(journal).toMatch(/^[a-f0-9-]{36}$/);
    expect(await scalar(receiveSql,[draft,receipt])).toBe(journal);
    await rejects(receiveSql,[draft,randomUUID()],/INVALID_INSTRUMENT_TRANSITION/);
    await q('SET LOCAL ROLE authenticated');
    expect(await genericReverse(journal)).toMatchObject({success:false,error:'TRANSACTION_FAILED',detail:'INSTRUMENT_REVERSAL_REQUIRES_ATOMIC_RETURN'});
    await q('RESET ROLE');
    expect(await scalar('select count(*)::int result from public.journal_entries where reversal_of=$1',[journal])).toBe(0);
    expect(await scalar('select posting_status result from public.journal_entries where id=$1',[journal])).toBe('POSTED');

    expect(await position()).toMatchObject({native_paid:0,instrument_paid:120,effective_paid:120,open:80});
    expect(await salePosition()).toMatchObject({native_paid:'0.00',instrument_paid:'120.00',effective_paid:'120.00',open_amount:'80.00'});
    expect(await allocation()).toBe(120);
    expect(await allocation(branch,true)).toBe(0);
    expect(await allocation(otherBranch)).toBe(0);
    expect(await aging()).toBe(80);
    expect(await openInvoice()).toEqual({paid:120,native_paid:0,instrument_paid:120,open_amount:80});
    expect(await choice()).toMatchObject({native_paid:'0.00',instrument_paid:'120.00',open_amount:'80.00'});
    expect(await statementNet()).toBe(statementBefore-120);
    await useUser(viewer);
    await q('SET LOCAL ROLE authenticated');
    expect(await scalar('select count(*)::int result from private.finance_incoming_cheque_visible_allocations($1,current_date)',[otherBranch])).toBe(0);
    await q('RESET ROLE');
    await useUser(user);
    expect(await treasury()).toEqual(treasuryStart);
    expect(await scalar('select count(*)::int result from public.customer_payments where sale_id=$1',[sale])).toBe(0);

    await q('SET LOCAL ROLE authenticated');
    expect(await cash(81)).toMatchObject({success:false,error:'PAYMENT_EXCEEDS_INVOICE',open:80});
    expect(await cash(20)).toMatchObject({success:true,unapplied:0});
    await q('RESET ROLE');
    expect(await position()).toMatchObject({native_paid:20,instrument_paid:120,effective_paid:140,open:60});
    expect(await allocation()).toBe(120);
    expect(await aging()).toBe(60);
    expect(await openInvoice()).toEqual({paid:140,native_paid:20,instrument_paid:120,open_amount:60});
    expect(await choice()).toMatchObject({native_paid:'20.00',instrument_paid:'120.00',open_amount:'60.00'});
    expect(await statementNet()).toBe(statementBefore-140);
    expect(await scalar('select count(*)::int result from public.customer_payments where sale_id=$1',[sale])).toBe(1);
    await rejects("update public.sales set paid_amount=paid_amount-1 where id=$1",[sale],/ACTIVE_INSTRUMENT_ALLOCATION/);
    await rejects("update public.sales set payment_method='card' where id=$1",[sale],/ACTIVE_INSTRUMENT_ALLOCATION/);
    await rejects("update public.sales set customer_id=$2 where id=$1",[sale,otherCustomer],/ACTIVE_INSTRUMENT_ALLOCATION/);
    const tenderAfterCash = await treasury();

    // A new return cannot be backdated or postdated by a client.
    await rejects('select public.finance_instrument_return_pending($1,$2,$3,current_date-1) result',[draft,randomUUID(),'CI backdated'],/INVALID_RETURN_DATE/);
    await rejects('select public.finance_instrument_return_pending($1,$2,$3,current_date+1) result',[draft,randomUUID(),'CI future'],/INVALID_RETURN_DATE/);
    // Reversal cannot slip into a newly closed period. Roll back just the test's
    // period closure before retrying against the original open period.
    await q('SAVEPOINT simulate_close');
    await q("update public.accounting_periods set status='CLOSED',closed_at=transaction_timestamp() where id=(select period_id from public.journal_entries where id=$1)",[journal]);
    await rejects(returnSql,[draft,returned,'CI returned by bank'],/ACCOUNTING_PERIOD_CLOSED|NATIVE_REVERSAL_REJECTED/);
    await q('ROLLBACK TO SAVEPOINT simulate_close');
    await q('RELEASE SAVEPOINT simulate_close');
    expect(await position()).toMatchObject({native_paid:20,instrument_paid:120,open:60});

    expect(await differentSessionDate(() => scalar('select public.finance_instrument_return_pending($1,$2,$3,$4::date) result',[draft,returned,'CI returned by bank',cairoDate]))).toBe('returned');
    expect(await scalar(returnSql,[draft,returned,'CI returned by bank'])).toBe('returned');
    await rejects(returnSql,[draft,returned,'Different reason'],/REQUEST_CONFLICT/);
    await rejects(returnSql,[draft,randomUUID(),'CI returned by bank'],/INVALID_INSTRUMENT_TRANSITION/);
    expect(await position()).toMatchObject({native_paid:20,instrument_paid:0,effective_paid:20,open:180});
    expect(await salePosition()).toMatchObject({native_paid:'20.00',instrument_paid:'0.00',effective_paid:'20.00',open_amount:'180.00'});
    expect(await allocation()).toBe(0);
    expect(await aging()).toBe(180);
    expect(await openInvoice()).toEqual({paid:20,native_paid:20,instrument_paid:0,open_amount:180});
    expect(await choice()).toMatchObject({native_paid:'20.00',instrument_paid:'0.00',open_amount:'180.00'});
    expect(await statementNet()).toBe(statementBefore-20);
    expect(await treasury()).toEqual(tenderAfterCash);
    expect(await closedSnapshot()).toEqual(before);
    expect(await scalar('select count(*)::int result from private.finance_instrument_reversal_permits')).toBe(0);

    expect(await scalar('select count(*)::int result from public.journal_entries where reference_type=$1 and reference_id=$2',['finance_instrument_recognition',draft])).toBe(1);
    expect(await scalar('select count(*)::int result from public.journal_entries where reversal_of=$1',[journal])).toBe(1);
    expect(await scalar("select count(*)::int result from private.finance_instrument_events where instrument_id=$1 and action in ('receive','return')",[draft])).toBe(2);
    const legs=await q(`select l.account_id,l.customer_id,l.debit::float8 debit,l.credit::float8 credit,
      r.debit::float8 reverse_debit,r.credit::float8 reverse_credit
      from public.journal_entry_lines l join public.journal_entries j on j.reversal_of=l.journal_entry_id
      join public.journal_entry_lines r on r.journal_entry_id=j.id and r.account_id=l.account_id
      and r.customer_id is not distinct from l.customer_id
      where l.journal_entry_id=$1 order by l.debit desc`,[journal]);
    expect(legs.rows).toEqual([
      {account_id:holding,customer_id:null,debit:120,credit:0,reverse_debit:0,reverse_credit:120},
      {account_id:await scalar("select public.resolve_account_key($1,'ar','1100') result",[branch]),customer_id:customer,
        debit:0,credit:120,reverse_debit:120,reverse_credit:0},
    ]);

    // Settlement is a separate balanced bank/holding journal, not a new
    // receipt or drawer movement; use the existing Treasury balance read.
    const [clearDraft, clearRequest, bankId, wrongBranchBank] = Array.from({length:4},()=>randomUUID());
    const seedBank = async (b:string, id:string, type:string, code:string) => {
      const account = randomUUID();
      await q("insert into public.chart_of_accounts(id,branch_id,code,name,account_type) values($1,$2,$3,$3,'asset')",[account,b,code]);
      await q("insert into public.treasury_accounts(id,branch_id,account_id,account_type,account_name,scope) values($1,$2,$3,$4,$5,'branch')",[id,b,account,type,code]);
      return account;
    };
    const bankLedger = await seedBank(branch,bankId,'bank','CI-BANK');
    await seedBank(otherBranch,wrongBranchBank,'bank','CI-OTHERBANK');
    await q('select public.seed_treasury_accounts($1)',[branch]);
    const cashAccount = await scalar("select id result from public.treasury_accounts where branch_id=$1 and account_type='cash' limit 1",[branch]);
    const bankBalance = () => scalar("select (x->>'balance')::float8 result from jsonb_array_elements(public.get_treasury_balances($1)) x where x->>'id'=$2",[branch,bankId]);
    // Exercise the candidate client boundary with a transaction-local grant.
    // The proposal itself grants no runtime access; even the CI grant rolls back.
    const record = "select public.finance_incoming_cheque_record($1,$2,$3,$4,$5,$6,$7,current_date,current_date+2) result";
    const recordSignature = 'public.finance_incoming_cheque_record(uuid,uuid,uuid,text,uuid,uuid,numeric,date,date)';
    for (const role of ['anon','authenticated','service_role']) {
      expect(await scalar('select has_function_privilege($1,$2,\'EXECUTE\') result',[role,recordSignature])).toBe(false);
      expect(await scalar("select has_function_privilege($1,'public.finance_instrument_link_event(uuid,uuid,text,uuid)','EXECUTE') result",[role])).toBe(false);
    }
    expect(await scalar("select count(*)::int result from pg_trigger where tgname='guard_purchases_instrument_allocation' and not tgisinternal")).toBe(0);
    const receiveRequest = randomUUID();
    const args = [clearDraft,receiveRequest,branch,note+'-CLEAR',customer,sale,70];
    const badId = randomUUID();
    const badArgs = [badId,randomUUID(),branch,note+'-BAD',customer,sale,181];
    await q('SET LOCAL ROLE authenticated');
    await rejects(record,args,/permission denied/);
    await q('RESET ROLE');
    await q('GRANT EXECUTE ON FUNCTION '+recordSignature+' TO authenticated');
    await useUser(viewer);
    await q('SET LOCAL ROLE authenticated');
    await rejects(record,args,/NOT_ALLOWED/);
    await q('RESET ROLE');
    await useUser(user);
    await q('SET LOCAL ROLE authenticated');
    await rejects(record,badArgs,/PAYMENT_EXCEEDS_AVAILABLE_INVOICE/);
    await rejects(record,[badId,randomUUID(),branch,note+'-BAD',customer,otherSale,70],/DOCUMENT_SCOPE/);
    await rejects(record,[badId,badId,branch,note+'-BAD',customer,sale,70],/INVALID_REQUEST/);
    await q('RESET ROLE');
    expect(await scalar('select count(*)::int result from private.finance_instruments where id=$1',[badId])).toBe(0);
    expect(await scalar('select count(*)::int result from private.finance_instrument_events where instrument_id=$1',[badId])).toBe(0);
    expect(await scalar('select count(*)::int result from public.journal_entries where reference_id=$1',[badId])).toBe(0);
    await q('SET LOCAL ROLE authenticated');
    const recognizedForSettlement = await scalar(record,args);
    expect(await scalar(record,args)).toBe(recognizedForSettlement);
    await rejects(record,[...args.slice(0,6),71],/REQUEST_CONFLICT/);
    await rejects(record,[clearDraft,randomUUID(),...args.slice(2)],/INVALID_INSTRUMENT_TRANSITION/);
    await rejects(receiveSql,[clearDraft,receiveRequest],/permission denied/);
    await q('RESET ROLE');
    await q('REVOKE EXECUTE ON FUNCTION '+recordSignature+' FROM authenticated');
    expect(await scalar("select count(*)::int result from public.journal_entries where reference_id=$1 and reference_type='finance_instrument_recognition'",[clearDraft])).toBe(1);
    const effective = () => scalar('select private.finance_instrument_invoice_position($1) result',[clearDraft]);
    expect(await effective()).toMatchObject({native_paid:20,instrument_paid:70,open:110});
    expect(await allocation()).toBe(70);
    expect(await aging()).toBe(110);
    expect(await openInvoice()).toEqual({paid:90,native_paid:20,instrument_paid:70,open_amount:110});
    expect(await choice()).toMatchObject({native_paid:'20.00',instrument_paid:'70.00',open_amount:'110.00'});
    expect(await statementNet()).toBe(statementBefore-90);
    expect(await bankBalance()).toBe(0);
    const lifecycleSignature='public.finance_incoming_cheque_lifecycle_choices(uuid,uuid,text,uuid)';
    const lifecycleSql='select public.finance_incoming_cheque_lifecycle_choices($1,$2,$3,$4) result';
    const lifecycleChoices=(action:string,after:string|null=null)=>readAsAuthenticated(lifecycleSql,[branch,clearDraft,action,after]);
    for(const role of ['anon','authenticated','service_role'])
      expect(await scalar("select has_function_privilege($1,$2,'EXECUTE') result",[role,lifecycleSignature])).toBe(false);
    await q('GRANT EXECUTE ON FUNCTION '+lifecycleSignature+' TO authenticated');
    const bankChoices=await lifecycleChoices('clear');
    expect(bankChoices).toMatchObject({branch_id:branch,instrument_id:clearDraft,action:'clear',has_more:false,next_id:null});
    expect(bankChoices.rows).toContainEqual({id:bankId,branch_id:branch,label:'CI-BANK'});
    expect(bankChoices.rows.map((row:{id:string})=>row.id)).not.toContain(cashAccount);
    expect(bankChoices.rows.map((row:{id:string})=>row.id)).not.toContain(wrongBranchBank);
    await q('SET LOCAL ROLE authenticated');
    await rejects(lifecycleSql,[otherBranch,clearDraft,'clear',null],/NOT_ALLOWED/);
    await rejects(lifecycleSql,[branch,clearDraft,'return_cleared',null],/INVALID_INSTRUMENT_TRANSITION/);
    await q('RESET ROLE');
    await useUser(viewer);
    await q('SET LOCAL ROLE authenticated');
    await rejects(lifecycleSql,[branch,clearDraft,'clear',null],/NOT_ALLOWED/);
    await q('RESET ROLE');
    await useUser(user);
    const clear = "select public.finance_instrument_clear_cheque($1,$2,$3) result";
    await q('SET LOCAL ROLE authenticated');
    await rejects(clear,[clearDraft,clearRequest,bankId],/permission denied/);
    await q('RESET ROLE');
    await useUser(viewer);
    await rejects(clear,[clearDraft,clearRequest,bankId],/NOT_ALLOWED/);
    await useUser(user);
    await rejects(clear,[clearDraft,clearRequest,cashAccount],/BANK_ACCOUNT_UNAVAILABLE/);
    await rejects(clear,[clearDraft,clearRequest,wrongBranchBank],/BANK_ACCOUNT_UNAVAILABLE/);
    await q('SAVEPOINT simulate_settlement_close');
    await q("update public.accounting_periods set status='CLOSED',closed_at=transaction_timestamp() where id=(select period_id from public.journal_entries where id=$1)",[recognizedForSettlement]);
    await rejects(clear,[clearDraft,clearRequest,bankId],/ACCOUNTING_PERIOD_CLOSED/);
    await q('ROLLBACK TO SAVEPOINT simulate_settlement_close');
    await q('RELEASE SAVEPOINT simulate_settlement_close');
    expect(await bankBalance()).toBe(0);
    const cleared = await differentSessionDate(() => scalar(clear,[clearDraft,clearRequest,bankId]));
    await assertCairoJournal(cleared);
    expect(cleared).toMatch(/^[a-f0-9-]{36}$/);
    expect(await bankBalance()).toBe(70);
    expect(await scalar(clear,[clearDraft,clearRequest,bankId])).toBe(cleared);
    await rejects(clear,[clearDraft,clearRequest,wrongBranchBank],/REQUEST_CONFLICT/);
    await rejects(clear,[clearDraft,randomUUID(),bankId],/INVALID_INSTRUMENT_TRANSITION/);
    await rejects(returnSql,[clearDraft,randomUUID(),'CI settled return'],/INVALID_INSTRUMENT_TRANSITION/);
    await q('SET LOCAL ROLE authenticated');
    expect(await genericReverse(cleared)).toMatchObject({success:false,error:'TRANSACTION_FAILED',detail:'INSTRUMENT_CLEARANCE_REQUIRES_BANK_RETURN'});
    await q('RESET ROLE');
    expect(await bankBalance()).toBe(70);
    expect(await effective()).toMatchObject({native_paid:20,instrument_paid:70,open:110});
    expect(await allocation()).toBe(70);
    expect(await aging()).toBe(110);
    expect(await openInvoice()).toEqual({paid:90,native_paid:20,instrument_paid:70,open_amount:110});
    expect(await choice()).toMatchObject({native_paid:'20.00',instrument_paid:'70.00',open_amount:'110.00'});
    expect(await statementNet()).toBe(statementBefore-90);
    expect(await scalar('select count(*)::int result from public.customer_payments where sale_id=$1',[sale])).toBe(1);
    expect(await scalar('select count(*)::int result from public.treasury_transactions where branch_id=$1',[branch])).toBe(tenderAfterCash.transactions);
    expect(await closedSnapshot()).toEqual(before);
    expect((await q("select account_id,debit::float8 debit,credit::float8 credit from public.journal_entry_lines where journal_entry_id=$1 order by debit desc",[cleared])).rows)
      .toEqual([{account_id:bankLedger,debit:70,credit:0},{account_id:holding,debit:0,credit:70}]);
    expect(await scalar("select count(*)::int result from private.finance_instrument_events where instrument_id=$1 and action='clear'",[clearDraft])).toBe(1);

    const makeStatement = (b:string, bank:string, state:string) => scalar(
      "insert into public.bank_reconciliations(branch_id,treasury_account_id,statement_date,statement_balance,status) values($1,$2,current_date,0,$3) returning id result",[b,bank,state]);
    const makeLine = (statement:string, amount:number, label:string, match:string|null=null) => scalar(
      "insert into public.bank_statement_lines(reconciliation_id,statement_date,amount,reference,matched_journal_entry_id) values($1,current_date,$2,$3,$4) returning id result",[statement,amount,label,match]);
    const originalStatement = await makeStatement(branch,bankId,'completed');
    const originalLine = await makeLine(originalStatement,70,'original',cleared);
    const frozen = () => scalar("select jsonb_build_array(to_jsonb(j),to_jsonb(r),to_jsonb(l)) result from public.journal_entries j,public.bank_reconciliations r,public.bank_statement_lines l where j.id=$1 and r.id=$2 and l.id=$3",[cleared,originalStatement,originalLine]);
    const originalEvidence = await frozen();
    const returnStatement = await makeStatement(branch,bankId,'open');
    const foreignStatement = await makeStatement(otherBranch,wrongBranchBank,'open');
    const bankLine = await makeLine(returnStatement,-70,'bank debit');
    const wrongAmount = await makeLine(returnStatement,-69,'wrong amount');
    const foreignLine = await makeLine(foreignStatement,-70,'wrong branch');
    const closedLine = await makeLine(originalStatement,-70,'closed statement');
    const extraLine = await makeLine(returnStatement,-70,'another debit');
    const returnChoices=await lifecycleChoices('return_cleared');
    expect(returnChoices).toMatchObject({branch_id:branch,instrument_id:clearDraft,action:'return_cleared',has_more:false,next_id:null});
    expect(returnChoices.rows).toEqual(expect.arrayContaining([
      {id:bankLine,branch_id:branch,label:'bank debit',statement_date:cairoDate,amount:'-70.00'},
      {id:extraLine,branch_id:branch,label:'another debit',statement_date:cairoDate,amount:'-70.00'},
    ]));
    expect(returnChoices.rows).toHaveLength(2);
    // The page is bounded and a cursor resumes strictly after the last ID.
    await q('SAVEPOINT lifecycle_page');
    for(let i=0;i<21;i++) await makeLine(returnStatement,-70,'CI pagination '+i);
    const firstChoicePage=await lifecycleChoices('return_cleared');
    expect(firstChoicePage.rows).toHaveLength(20);
    expect(firstChoicePage.has_more).toBe(true);
    expect(firstChoicePage.next_id).toBe(firstChoicePage.rows[19].id);
    const nextChoicePage=await lifecycleChoices('return_cleared',firstChoicePage.next_id);
    expect(nextChoicePage.rows).toHaveLength(3);
    expect(nextChoicePage.has_more).toBe(false);
    const allChoiceIds=[...firstChoicePage.rows,...nextChoicePage.rows].map((row:{id:string})=>row.id);
    expect(allChoiceIds).toEqual([...new Set(allChoiceIds)].sort());
    await q('ROLLBACK TO SAVEPOINT lifecycle_page');
    await q('RELEASE SAVEPOINT lifecycle_page');
    const afterBank = "select public.finance_instrument_return_cleared_cheque($1,$2,$3,$4) result";
    const bankReturnRequest = randomUUID();
    const returnedArgs = [clearDraft,bankReturnRequest,bankLine,'CI bank confirmed cheque return'];
    await q('SET LOCAL ROLE authenticated');
    await rejects(afterBank,returnedArgs,/permission denied/);
    await q('RESET ROLE');
    await useUser(viewer);
    await rejects(afterBank,returnedArgs,/NOT_ALLOWED/);
    await useUser(user);
    for(const wrongLine of [foreignLine, wrongAmount, closedLine, originalLine]){
      await rejects(afterBank,[clearDraft,bankReturnRequest,wrongLine,returnedArgs[3]],/BANK_RETURN_EVIDENCE_REQUIRED/);
    }
    expect(await effective()).toMatchObject({native_paid:20,instrument_paid:70,open:110});
    expect(await allocation()).toBe(70);
    expect(await aging()).toBe(110);
    expect(await openInvoice()).toEqual({paid:90,native_paid:20,instrument_paid:70,open_amount:110});
    expect(await choice()).toMatchObject({native_paid:'20.00',instrument_paid:'70.00',open_amount:'110.00'});
    expect(await statementNet()).toBe(statementBefore-90);
    await q('SAVEPOINT simulate_return_period_close');
    await q("update public.accounting_periods set status='CLOSED',closed_at=transaction_timestamp() where id=(select period_id from public.journal_entries where id=$1)",[cleared]);
    await rejects(afterBank,returnedArgs,/ACCOUNTING_PERIOD_CLOSED/);
    await q('ROLLBACK TO SAVEPOINT simulate_return_period_close');
    await q('RELEASE SAVEPOINT simulate_return_period_close');
    expect(await scalar("select matched_journal_entry_id result from public.bank_statement_lines where id=$1",[bankLine])).toBeNull();
    const returnJournal = await differentSessionDate(() => scalar(afterBank,returnedArgs));
    await assertCairoJournal(returnJournal);
    expect(returnJournal).toMatch(/^[a-f0-9-]{36}$/);
    expect(await scalar(afterBank,returnedArgs)).toBe(returnJournal);
    await q('SET LOCAL ROLE authenticated');
    await rejects(lifecycleSql,[branch,clearDraft,'return_cleared',null],/INVALID_INSTRUMENT_TRANSITION/);
    await q('RESET ROLE');
    await q('REVOKE EXECUTE ON FUNCTION '+lifecycleSignature+' FROM authenticated');
    await rejects(afterBank,[clearDraft,bankReturnRequest,bankLine,'changed reason'],/REQUEST_CONFLICT/);
    await rejects(afterBank,[clearDraft,bankReturnRequest,extraLine,returnedArgs[3]],/REQUEST_CONFLICT/);
    await rejects(afterBank,[clearDraft,randomUUID(),bankLine,returnedArgs[3]],/INVALID_INSTRUMENT_TRANSITION/);
    expect(await effective()).toMatchObject({native_paid:20,instrument_paid:0,open:180});
    expect(await allocation()).toBe(0);
    expect(await aging()).toBe(180);
    expect(await openInvoice()).toEqual({paid:20,native_paid:20,instrument_paid:0,open_amount:180});
    expect(await choice()).toMatchObject({native_paid:'20.00',instrument_paid:'0.00',open_amount:'180.00'});
    expect(await statementNet()).toBe(statementBefore-20);
    expect(await bankBalance()).toBe(0);
    expect(await frozen()).toEqual(originalEvidence);
    expect(await closedSnapshot()).toEqual(before);
    expect(await scalar("select matched_journal_entry_id result from public.bank_statement_lines where id=$1",[bankLine])).toBe(returnJournal);
    expect(await scalar("select count(*)::int result from public.journal_entries where reference_id=$1 and reference_type='finance_instrument_bank_return'",[clearDraft])).toBe(1);
    expect(await scalar('select count(*)::int result from public.customer_payments where sale_id=$1',[sale])).toBe(1);
    expect(await scalar("select count(*)::int result from public.treasury_transactions where branch_id=$1",[branch])).toBe(tenderAfterCash.transactions);
    await rejects('update public.bank_statement_lines set matched_journal_entry_id=$2 where id=$1',[extraLine,returnJournal],/INSTRUMENT_BANK_RETURN_MATCH_ALREADY_USED/);
    await rejects('update public.bank_statement_lines set matched_journal_entry_id=null where id=$1',[bankLine],/INSTRUMENT_BANK_RETURN_EVIDENCE_IMMUTABLE/);
    await q('SET LOCAL ROLE authenticated');
    expect(await genericReverse(returnJournal)).toMatchObject({success:false,error:'TRANSACTION_FAILED',detail:'INSTRUMENT_BANK_RETURN_REVERSAL_NOT_SUPPORTED'});
    await q('RESET ROLE');

    const list = 'select public.finance_incoming_cheque_list($1) result';
    const listSignature = 'public.finance_incoming_cheque_list(uuid,date,uuid)';
    for (const role of ['anon','authenticated','service_role']) {
      expect(await scalar("select has_function_privilege($1,$2,'EXECUTE') result",[role,listSignature])).toBe(false);
    }
    const unposted = randomUUID();
    await scalar(draftSql,[unposted,branch,note+'-UNPOSTED',customer,sale]);
    await q('SET LOCAL ROLE authenticated');
    await rejects(list,[branch],/permission denied/);
    await q('RESET ROLE');
    await q('GRANT EXECUTE ON FUNCTION '+listSignature+' TO authenticated');
    await useUser(viewer);
    await q('SET LOCAL ROLE authenticated');
    await rejects(list,[branch],/NOT_ALLOWED/);
    await rejects(list,[otherBranch],/NOT_ALLOWED/);
    await q('RESET ROLE');
    await useUser(user);
    await q('SET LOCAL ROLE authenticated');
    await rejects(list,[null],/NOT_ALLOWED/);
    const register = await scalar(list,[branch]);
    expect(register).toMatchObject({branch_id:branch,has_more:false});
    expect(register.rows).toHaveLength(2);
    expect(register.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({id:draft,branch_id:branch,amount:'120.00',state:'returned',overdue:false}),
      expect.objectContaining({id:clearDraft,branch_id:branch,amount:'70.00',state:'returned',overdue:false}),
    ]));
    expect(register.rows.map((r:{id:string})=>r.id)).not.toContain(unposted);
    expect(register.rows.every((r:Record<string,unknown>)=>!('created_by' in r) && !('recognition_journal_id' in r))).toBe(true);
    expect(await scalar(list,[otherBranch])).toMatchObject({branch_id:otherBranch,rows:[],has_more:false});
    await q('RESET ROLE');

    // Real keyset paging: post 21 additional independent invoices/cheques
    // with the same due date. Together with the two earlier returned
    // instruments, the actual source contains 23 visible register rows.
    const extraIds: string[] = [];
    for (let i=0;i<21;i++) {
      const [extraSale,extraInstrument,extraRequest] = Array.from({length:3},()=>randomUUID());
      await q("insert into public.sales(id,branch_id,customer_id,invoice_number,subtotal,total,paid_amount,refunded_amount,status,payment_method) values($1,$2,$3,$4,2,2,0,0,'completed','credit')",
        [extraSale,branch,customer,note+'-PAGE-'+i]);
      await scalar(record,[extraInstrument,extraRequest,branch,note+'-PAGE-'+i,customer,extraSale,1]);
      extraIds.push(extraInstrument);
    }
    await q('SET LOCAL ROLE authenticated');
    const list1 = await scalar(list,[branch]);
    expect(list1).toMatchObject({branch_id:branch,has_more:true});
    expect(list1.rows).toHaveLength(20);
    expect(list1.next_cursor).toEqual({due_on:list1.rows[19].due_on,id:list1.rows[19].id});
    const page2Sql='select public.finance_incoming_cheque_list($1,$2::date,$3::uuid) result';
    const list2 = await scalar(page2Sql,[branch,list1.next_cursor.due_on,list1.next_cursor.id]);
    expect(list2).toMatchObject({branch_id:branch,has_more:false,next_cursor:null});
    expect(list2.rows).toHaveLength(3);
    const allIds=[...list1.rows,...list2.rows].map((row:{id:string})=>row.id);
    expect(new Set(allIds).size).toBe(23);
    expect(allIds).toEqual([...extraIds,draft,clearDraft].sort());
    await rejects(page2Sql,[branch,list1.next_cursor.due_on,null],/INVALID_CURSOR/);
    await rejects(page2Sql,[branch,null,list1.next_cursor.id],/INVALID_CURSOR/);
    expect(await scalar(page2Sql,[otherBranch,list1.next_cursor.due_on,list1.next_cursor.id])).toMatchObject({branch_id:otherBranch,rows:[],has_more:false,next_cursor:null});
    await q('RESET ROLE');

    await q('REVOKE EXECUTE ON FUNCTION '+listSignature+' FROM authenticated');
    const choicePage1=await choices();
    expect(choicePage1).toMatchObject({branch_id:branch,party_id:customer,has_more:true});
    expect(choicePage1.rows).toHaveLength(20);
    expect(choicePage1.next_cursor).toEqual({created_at:choicePage1.rows[19].created_at,id:choicePage1.rows[19].id});
    const choicePage2=await choices(branch,customer,choicePage1.next_cursor.created_at,choicePage1.next_cursor.id);
    expect(choicePage2).toMatchObject({branch_id:branch,party_id:customer,has_more:false,next_cursor:null});
    expect(choicePage2.rows).toHaveLength(2);
    const allChoices=[...choicePage1.rows,...choicePage2.rows];
    expect(new Set(allChoices.map((row:{id:string})=>row.id)).size).toBe(22);
    expect(allChoices.find((row:{id:string})=>row.id===sale)).toMatchObject({native_paid:'20.00',instrument_paid:'0.00',open_amount:'180.00'});
    expect(allChoices.filter((row:{id:string})=>row.id!==sale).every((row:{open_amount:string})=>row.open_amount==='1.00')).toBe(true);
    await q('SET LOCAL ROLE authenticated');
    await rejects(choiceSql,[branch,customer,choicePage1.next_cursor.created_at,null],/INVALID_CURSOR/);
    await q('RESET ROLE');


    // A valid aggregate cash collection must skip a fully cheque-allocated
    // first invoice and apply to the next. Exercise the real protected
    // operation gateway for an ordinary customer and an employee.
    for (const customerType of ['customer','employee']) {
      const [party, first, next, cheque, receiptRequest, operation, rejectOperation] =
        Array.from({length:7},()=>randomUUID());
      await q("insert into public.customers(id,branch_id,name,customer_type) values($1,$2,$3,$4)",[party,branch,'CI FIFO '+customerType,customerType]);
      // Current POS forbids "credit" for ordinary customers. Model an
      // existing partially cash-paid receivable for that customer instead:
      // the same 20/30 outstanding balances, with 5 native paid on each.
      // This is a native ledger fixture, not permission to create POS credit.
      const initialPaid = customerType === 'customer' ? 5 : 0;
      const method = customerType === 'customer' ? 'cash' : 'credit';
      if (customerType === 'customer') {
        await rejects("insert into public.sales(id,branch_id,customer_id,invoice_number,subtotal,total,paid_amount,status,payment_method) values($1,$2,$3,$4,20,20,0,'completed','credit')",
          [randomUUID(),branch,party,note+'-DENIED-CREDIT'],/CREDIT_EMPLOYEE_ONLY/);
      }
      await q(`insert into public.sales(id,branch_id,customer_id,invoice_number,subtotal,total,paid_amount,refunded_amount,status,payment_method,created_at)
        values($1,$3,$4,$5,20+$7::numeric,20+$7::numeric,$7,0,'completed',$8,now()-interval '1 second'),
              ($2,$3,$4,$6,30+$7::numeric,30+$7::numeric,$7,0,'completed',$8,now())`,[first,next,branch,party,note+'-FIRST-'+customerType,note+'-NEXT-'+customerType,initialPaid,method]);
      await scalar(record,[cheque,receiptRequest,branch,note+'-FIFO-'+customerType,party,first,20]);
      const protectedPay=async (op:string,amount:number,action='submit') => readAsAuthenticated(
        'select public.guard_accounting_payment($1,$2,$3,\'ar\',$4,$5,$6::jsonb) result',
        [op,user,branch,party,action,action==='submit'?JSON.stringify({amount,method:'cash',invoice_id:null,notes:'CI FIFO'}):null]);
      expect(await protectedPay(rejectOperation,31)).toMatchObject({status:'rejected'});
      expect(await scalar('select count(*)::int result from public.customer_payments where customer_id=$1',[party])).toBe(0);
      const posted=await protectedPay(operation,25);
      expect(posted).toMatchObject({status:'posted'});
      expect(await protectedPay(operation,25)).toEqual(posted);
      expect(await protectedPay(operation,0,'resolve')).toEqual(posted);
      expect(await scalar('select count(*)::int result from public.customer_payments where customer_id=$1',[party])).toBe(1);
      expect(await scalar('select paid_amount::float8 result from public.sales where id=$1',[first])).toBe(initialPaid);
      expect(await scalar('select paid_amount::float8 result from public.sales where id=$1',[next])).toBe(initialPaid+25);
      const arRows=await readAsAuthenticated('select public.get_ar_aging($1,current_date) result',[branch]);
      expect(Number(arRows.find((row:{customer_id:string})=>row.customer_id===party)?.open_amount)).toBe(5);
      if (customerType==='employee') {
        const employeeRows=await readAsAuthenticated('select public.get_employee_receivable_balances($1,current_date) result',[branch]);
        expect(Number(employeeRows.find((row:{customer_id:string})=>row.customer_id===party)?.open_amount)).toBe(5);
      }
    }
    await q('REVOKE EXECUTE ON FUNCTION '+choiceSignature+' FROM authenticated');
    // Exercise the sole proposed public client boundary, not internal grants.
    const attemptSignature='public.finance_incoming_cheque_attempt(uuid,uuid,uuid,uuid,text,text,jsonb)';
    const attemptSql='select public.finance_incoming_cheque_attempt($1,$2,$3,$4,$5,$6,$7::jsonb) result';
    const journalSignature='public.finance_incoming_cheque_journal_evidence(uuid,uuid,uuid,uuid,text,uuid)';
    const journalSql='select public.finance_incoming_cheque_journal_evidence($1,$2,$3,$4,$5,$6) result';
    const journalProof=(op:string,instrument:string,action:string,journal:string)=>
      readAsAuthenticated(journalSql,[op,user,branch,instrument,action,journal]);
    const verifyJournal=async (op:string,instrument:string,action:string,posted:{journal_id:string;state:string}) =>
      expect(await journalProof(op,instrument,action,posted.journal_id)).toEqual({
        operation_id:op,actor_id:user,branch_id:branch,instrument_id:instrument,action,
        journal_id:posted.journal_id,state:posted.state,posted:true,
      });
    for(const role of ['anon','authenticated','service_role']) {
      expect(await scalar("select has_function_privilege($1,$2,'EXECUTE') result",[role,attemptSignature])).toBe(false);
      expect(await scalar("select has_function_privilege($1,$2,'EXECUTE') result",[role,journalSignature])).toBe(false);
      expect(await scalar("select has_table_privilege($1,'private.finance_incoming_cheque_attempts','SELECT,INSERT,UPDATE,DELETE') result",[role])).toBe(false);
    }
    await q('GRANT EXECUTE ON FUNCTION '+attemptSignature+' TO authenticated');
    await q('GRANT EXECUTE ON FUNCTION '+journalSignature+' TO authenticated');
    const [opSale,opInstrument,receiveOp,clearOp,returnOp,cancelOp,cancelInstrument,failedOp,failedInstrument,pendingOp,pendingInstrument,pendingReturnOp] =
      Array.from({length:12},()=>randomUUID());
    await q("insert into public.sales(id,branch_id,customer_id,invoice_number,subtotal,total,paid_amount,refunded_amount,status,payment_method) values($1,$2,$3,$4,100,100,0,0,'completed','credit')",
      [opSale,branch,customer,note+'-ATTEMPT']);
    const receiptInput={number:note+'-ATTEMPT',customer_id:customer,sale_id:opSale,amount:'10.00',issued_on:cairoDate,due_on:cairoDate};
    const attempt=(id:string,instrument:string,action:string,mode:string,input:Record<string,unknown>|null=null)=>
      readAsAuthenticated(attemptSql,[id,user,branch,instrument,action,mode,input===null?null:JSON.stringify(input)]);
    await q('SET LOCAL ROLE authenticated');
    await rejects(attemptSql,[receiveOp,viewer,branch,opInstrument,'receive','submit',JSON.stringify(receiptInput)],/NOT_ALLOWED/);
    await q('RESET ROLE');
    const received=await attempt(receiveOp,opInstrument,'receive','submit',receiptInput);
    expect(received).toMatchObject({status:'posted',state:'pending',operation_id:receiveOp,instrument_id:opInstrument});
    expect(await attempt(receiveOp,opInstrument,'receive','submit',receiptInput)).toEqual(received);
    expect(await attempt(receiveOp,opInstrument,'receive','resolve')).toEqual(received);
    await verifyJournal(receiveOp,opInstrument,'receive',received);
    await q('SET LOCAL ROLE authenticated');
    await rejects(journalSql,[receiveOp,user,branch,opInstrument,'receive',ordinaryJournal],/JOURNAL_EVIDENCE_NOT_FOUND/);
    await rejects(journalSql,[receiveOp,user,branch,opInstrument,'clear',received.journal_id],/JOURNAL_EVIDENCE_NOT_FOUND/);
    await rejects(journalSql,[receiveOp,user,otherBranch,opInstrument,'receive',received.journal_id],/NOT_ALLOWED|JOURNAL_EVIDENCE_NOT_FOUND/);
    await rejects(journalSql,[receiveOp,viewer,branch,opInstrument,'receive',received.journal_id],/NOT_ALLOWED/);
    await q('RESET ROLE');
    await useUser(viewer);
    await q('SET LOCAL ROLE authenticated');
    await rejects(journalSql,[receiveOp,viewer,branch,opInstrument,'receive',received.journal_id],/NOT_ALLOWED|JOURNAL_EVIDENCE_NOT_FOUND/);
    await q('RESET ROLE');
    await useUser(user);
    await q('SET LOCAL ROLE authenticated');
    await rejects(attemptSql,[receiveOp,user,branch,opInstrument,'receive','submit',JSON.stringify({...receiptInput,amount:'11.00'})],/REQUEST_CONFLICT/);
    await rejects(attemptSql,[receiveOp,user,otherBranch,opInstrument,'receive','resolve',null],/NOT_ALLOWED/);
    await q('RESET ROLE');
    const beforeLate=await attempt(cancelOp,cancelInstrument,'receive','resolve');
    expect(beforeLate).toMatchObject({status:'not_posted'});
    expect(await attempt(cancelOp,cancelInstrument,'receive','submit',{...receiptInput,number:note+'-CANCEL'})).toEqual(beforeLate);
    expect(await scalar('select count(*)::int result from private.finance_instruments where id=$1',[cancelInstrument])).toBe(0);
    const rejected=await attempt(failedOp,failedInstrument,'receive','submit',{...receiptInput,number:note+'-OVER',amount:'91.00'});
    expect(rejected).toMatchObject({status:'rejected',error:'PAYMENT_EXCEEDS_AVAILABLE_INVOICE'});
    expect(await attempt(failedOp,failedInstrument,'receive','resolve')).toEqual(rejected);
    await q('SET LOCAL ROLE authenticated');
    await rejects(journalSql,[cancelOp,user,branch,cancelInstrument,'receive',received.journal_id],/JOURNAL_EVIDENCE_NOT_FOUND/);
    await rejects(journalSql,[failedOp,user,branch,failedInstrument,'receive',received.journal_id],/JOURNAL_EVIDENCE_NOT_FOUND/);
    await q('RESET ROLE');
    expect(await scalar('select count(*)::int result from private.finance_instruments where id=$1',[failedInstrument])).toBe(0);
    const clearedVia=await attempt(clearOp,opInstrument,'clear','submit',{bank_id:bankId});
    expect(clearedVia).toMatchObject({status:'posted',state:'cleared'});
    expect(await attempt(clearOp,opInstrument,'clear','resolve')).toEqual(clearedVia);
    await verifyJournal(clearOp,opInstrument,'clear',clearedVia);
    expect(await attempt(clearOp,opInstrument,'clear','submit',{bank_id:bankId})).toEqual(clearedVia);
    const evidence=await makeLine(returnStatement,-10,'CI attempted bank return');
    const returnedVia=await attempt(returnOp,opInstrument,'return_cleared','submit',{statement_line_id:evidence,reason:'CI attempt bank return'});
    expect(returnedVia).toMatchObject({status:'posted',state:'returned'});
    expect(await attempt(returnOp,opInstrument,'return_cleared','resolve')).toEqual(returnedVia);
    await verifyJournal(returnOp,opInstrument,'return_cleared',returnedVia);
    // Earlier posted operations remain independently reviewable after a later lifecycle event.
    await verifyJournal(receiveOp,opInstrument,'receive',received);
    await verifyJournal(clearOp,opInstrument,'clear',clearedVia);
    expect(await scalar('select matched_journal_entry_id result from public.bank_statement_lines where id=$1',[evidence])).toBe(returnedVia.journal_id);
    const pendingVia=await attempt(pendingOp,pendingInstrument,'receive','submit',{...receiptInput,number:note+'-PENDING',amount:'5.00'});
    expect(pendingVia).toMatchObject({status:'posted',state:'pending'});
    const pendingBack=await attempt(pendingReturnOp,pendingInstrument,'return_pending','submit',{reason:'CI pending return'});
    expect(pendingBack).toMatchObject({status:'posted',state:'returned'});
    expect(await attempt(pendingReturnOp,pendingInstrument,'return_pending','resolve')).toEqual(pendingBack);
    await verifyJournal(pendingReturnOp,pendingInstrument,'return_pending',pendingBack);
    expect(await scalar('select count(*)::int result from private.finance_incoming_cheque_attempts where branch_id=$1',[branch])).toBe(7);
    expect(await scalar('select count(*)::int result from private.finance_instrument_events where instrument_id=$1 and journal_id is not null',[opInstrument])).toBe(3);
    expect(await scalar('select count(*)::int result from private.finance_instrument_events where instrument_id=$1 and journal_id is not null',[pendingInstrument])).toBe(2);
    expect(await scalar('select paid_amount::float8 result from public.sales where id=$1',[opSale])).toBe(0);
    // A sealed Cairo journal date is immutable independently of the monthly
    // accounting period and shift business-day window.
    const sealPending=randomUUID(),sealCleared=randomUUID();
    const sealReceipt=await attempt(randomUUID(),sealPending,'receive','submit',
      {...receiptInput,number:note+'-SEAL-PENDING',amount:'5.00'});
    expect(sealReceipt).toMatchObject({status:'posted'});
    expect(await attempt(randomUUID(),sealCleared,'receive','submit',
      {...receiptInput,number:note+'-SEAL-CLEARED',amount:'5.00'})).toMatchObject({status:'posted'});
    expect(await attempt(randomUUID(),sealCleared,'clear','submit',{bank_id:bankId})).toMatchObject({status:'posted'});
    const sealEvidence=await makeLine(returnStatement,-5,'CI sealed bank return');
    // The native resolver SELECT INTO requires a real branch_settings row.
    // A missing row yields a NULL window; do not bypass the archive validator.
    await q("insert into public.branch_settings(branch_id,business_day_mode,business_day_start,business_day_end) values($1,'fixed_time','00:00','00:00') on conflict(branch_id) do update set business_day_mode='fixed_time',business_day_start='00:00',business_day_end='00:00'",[branch]);
    const closeWindow=await scalar('select public._resolve_business_day_window($1,current_date) result',[branch]);
    expect(closeWindow).toMatchObject({mode:'fixed_time',start_at:expect.any(String),end_at:expect.any(String)});
    const close=await scalar('select public._finalize_day_close($1,current_date,$2) result',[branch,user]);
    expect(close).toMatchObject({success:true,already_closed:false});
    const sealSnapshot=()=>scalar("select jsonb_build_object('report',d.report_snapshot,'lines',(select jsonb_agg(to_jsonb(l) order by l.kind,l.source_id) from private.closed_day_detail_lines l where l.close_id=d.id)) result from public.daily_closes d where d.id=$1",[close.daily_close_id]);
    const sealedArchiveSnapshot=await sealSnapshot();
    const journalCount=()=>scalar('select count(*)::int result from public.journal_entries where branch_id=$1',[branch]);
    const beforeSealed=await journalCount();
    const forbidden=[
      [randomUUID(),'receive',{...receiptInput,number:note+'-SEAL-NEW',amount:'5.00'}],
      [sealPending,'clear',{bank_id:bankId}],
      [sealPending,'return_pending',{reason:'CI sealed pending return'}],
      [sealCleared,'return_cleared',{statement_line_id:sealEvidence,reason:'CI sealed cleared return'}],
    ] as const;
    for(const [instrument,action,payload] of forbidden){
      const op=randomUUID();
      const rejectedClose=await attempt(op,instrument,action,'submit',payload);
      expect(rejectedClose).toMatchObject({status:'rejected',error:'CHEQUE_ACCOUNTING_DAY_CLOSED'});
      expect(await attempt(op,instrument,action,'resolve')).toEqual(rejectedClose);
    }
    expect(await journalCount()).toBe(beforeSealed);
    expect(await scalar('select state result from private.finance_instruments where id=$1',[sealPending])).toBe('pending');
    expect(await scalar('select state result from private.finance_instruments where id=$1',[sealCleared])).toBe('cleared');
    expect(await scalar('select matched_journal_entry_id result from public.bank_statement_lines where id=$1',[sealEvidence])).toBeNull();
    expect(await attempt(receiveOp,opInstrument,'receive','resolve')).toEqual(received);
    expect(await sealSnapshot()).toEqual(sealedArchiveSnapshot);
    for(const role of ['anon','authenticated','service_role'])
      expect(await scalar("select has_function_privilege($1,'private.finance_incoming_cheque_assert_unsealed(uuid,date)','EXECUTE') result",[role])).toBe(false);
    await q('REVOKE EXECUTE ON FUNCTION '+attemptSignature+' FROM authenticated');
    await q('REVOKE EXECUTE ON FUNCTION '+journalSignature+' FROM authenticated');

  } finally {
    await q('ROLLBACK');
    await db.end();
  }
}, 45000);


