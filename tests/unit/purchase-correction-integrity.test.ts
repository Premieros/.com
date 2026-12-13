import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { purchaseReturnFailureMessage } from '@/features/trade/utils/purchaseReturnErrors';

const baseline = readFileSync('supabase/migrations/20261011065554_phase5g_purchase_correction_insert_time_journal_dates.sql', 'utf8');
const start = baseline.indexOf('create or replace function public.update_purchase_invoice(');
const end = baseline.indexOf('revoke all on function public.update_purchase_invoice(');
const original = baseline.slice(start, end);
const guard = readFileSync('supabase/migrations/20261213114400_purchase_correction_integrity.sql', 'utf8');
// Only dependencies surrounding the canonical correction RPC are isolated stubs.
const setup = `CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA private; CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT '44000000-0000-0000-0000-000000000001'::uuid$$;
CREATE TABLE public.purchases (id uuid PRIMARY KEY, branch_id uuid, invoice_number text, status text, total numeric, returned_amount numeric default 0, created_at timestamptz default now());
CREATE TABLE public.journal_entries (id uuid PRIMARY KEY default gen_random_uuid(), branch_id uuid, reference_type text, reference_number text, reference_id uuid, entry_date date, created_at timestamptz default now());
CREATE TABLE public.journal_entry_lines (journal_entry_id uuid, debit numeric, credit numeric);
CREATE TABLE public.warehouses(id uuid,branch_id uuid);
CREATE TABLE public.purchase_items(purchase_id uuid, created_at timestamptz);
CREATE TABLE public.inventory_batches(source_type text,source_id uuid,created_at timestamptz);
CREATE TABLE public.raw_material_batches(source_type text,source_id uuid,created_at timestamptz);
CREATE TABLE public.inventory_ledger(reference_type text,reference_id uuid,created_at timestamptz);
CREATE TABLE public.audit_log(user_id uuid,action text,entity text,entity_id uuid,details jsonb,branch_id uuid);
CREATE FUNCTION public.can_permission(text) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
CREATE FUNCTION public.user_may_access_branch(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
CREATE FUNCTION public.process_purchase_return(p_purchase_id uuid,p_items jsonb,p_reason text) RETURNS jsonb LANGUAGE plpgsql AS $body$
DECLARE purchase public.purchases%rowtype; j uuid; mode text := current_setting('test.return_mode',true); BEGIN
  UPDATE public.purchases SET status='returned',returned_amount=total WHERE id=p_purchase_id RETURNING * INTO purchase;
  IF mode IN ('success','unbalanced') THEN
    INSERT INTO public.journal_entries(branch_id,reference_type,reference_number,entry_date)
    VALUES (purchase.branch_id,'purchase_return',purchase.invoice_number,current_setting('app.journal_entry_date_override')::date) RETURNING id INTO j;
    INSERT INTO public.journal_entry_lines VALUES (j,purchase.total,0),(j,0,CASE WHEN mode='success' THEN purchase.total ELSE 0 END);
  END IF;
  RETURN jsonb_build_object('success',true,'fully_returned',mode<>'partial','returned_amount',CASE WHEN mode='zero' THEN 0 ELSE purchase.total END);
END $body$;
CREATE FUNCTION public.process_purchase(p_invoice_number text,p_supplier_id uuid,p_branch_id uuid,p_warehouse_id uuid,p_subtotal numeric,p_discount_amount numeric,p_tax_amount numeric,p_total numeric,p_paid_amount numeric,p_payment_method text,p_status text,p_notes text,p_items jsonb) RETURNS jsonb LANGUAGE plpgsql AS $body$
DECLARE n uuid := gen_random_uuid(); BEGIN
  INSERT INTO public.purchases(id,branch_id,invoice_number,status,total) VALUES (n,p_branch_id,p_invoice_number,p_status,p_total);
  RETURN jsonb_build_object('success',true,'purchase_id',n);
END $body$;
ALTER TABLE public.purchases ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.purchases TO authenticated;
CREATE POLICY one_branch ON public.purchases FOR SELECT TO authenticated USING(branch_id='77000000-0000-0000-0000-000000000001');
`;

describe('Premier purchase correction integrity', () => {
  it('preserves existing invoices and rolls back tentative return and journal changes if accounting evidence is missing', async () => {
    const db = new PGlite();
    const run = (sql: string) => db.exec(sql);
    const rows = async (sql: string): Promise<{[key: string]: unknown}[]> => (await db.query<Record<string, unknown>>(sql)).rows;
    try {
      expect(start).toBeGreaterThan(-1);
      expect(end).toBeGreaterThan(start);
      await run(setup + original + guard);
      const branch='77000000-0000-0000-0000-000000000001',other='77000000-0000-0000-0000-000000000002', orig='88000000-0000-0000-0000-000000000001';
      await run(`INSERT INTO purchases(id,branch_id,invoice_number,status,total,created_at) VALUES ('${orig}','${branch}','REGISTER-A','completed',100,'2026-10-01 00:30+03'),('88100000-0000-0000-0000-000000000001','${branch}','REGULAR-RETURN','returned',5,now()),('88200000-0000-0000-0000-000000000001','${branch}','ORPHAN-REV-88200000','returned',25,now()),('88300000-0000-0000-0000-000000000001','${other}','ORPHAN','completed',25,now()),('88400000-0000-0000-0000-000000000001','${branch}','REGISTER-A-REV-deadbeef','returned',12,now());`);
      await run(`INSERT INTO journal_entries(branch_id,reference_type,reference_number,reference_id,entry_date) VALUES ('${branch}','purchase','REGISTER-A','${orig}','2026-10-01'), ('${branch}','purchase_return','REGISTER-A',NULL,'2026-10-01');`);
      const call=`SELECT public.update_purchase_invoice('${orig}','44000000-0000-0000-0000-000000000001',NULL,150,0,0,150,0,'credit',NULL,'[{}]') AS r`;
      for(const [mode,error] of [['missing','JOURNAL_MISSING'],['unbalanced','JOURNAL_MISSING'],['zero','AMOUNT_MISSING'],['partial','INCOMPLETE_RETURN']]){
       await run("SET test.return_mode='"+mode+"'");
       await assert.rejects(()=>rows(call),new RegExp(error));
       assert.deepEqual((await rows("SELECT status,invoice_number FROM purchases WHERE id='"+orig+"'"))[0],{status:'completed',invoice_number:'REGISTER-A'});
       assert.equal((await rows("SELECT count(*)::int c FROM journal_entries WHERE reference_type='purchase_return'"))[0].c,1);
      }
      await run("SET test.return_mode='success'"); assert.equal(((await rows(call))[0].r as { success: boolean }).success,true);
      assert.equal((await rows("SELECT entry_date::text FROM journal_entries WHERE reference_type='purchase_return' AND id in (select journal_entry_id from journal_entry_lines)"))[0].entry_date,'2026-10-01');
      await run('SET ROLE authenticated');
      assert.deepEqual((await rows("SELECT invoice_number FROM purchases p WHERE public.is_superseded_purchase_revision(p) ORDER BY 1")).map(x=>x.invoice_number),['REGISTER-A-REV-88000000']);
      assert.deepEqual((await rows("SELECT invoice_number FROM purchases p WHERE NOT public.is_superseded_purchase_revision(p) ORDER BY 1")).map(x=>x.invoice_number),['ORPHAN-REV-88200000','REGISTER-A','REGISTER-A-REV-deadbeef','REGULAR-RETURN']);
      await run('RESET ROLE');
      assert.equal((await rows("SELECT has_function_privilege('anon','public.is_superseded_purchase_revision(public.purchases)','EXECUTE') ok"))[0].ok,false);
    } finally {
      await db.close();
    }
  }, 15_000);

  it('filters before pagination and keeps the normal purchase report restricted to current versions', () => {
    const list = readFileSync('src/features/trade/pages/PurchasesPage.tsx', 'utf8');
    const report = readFileSync('src/features/reporting/services/reportCoreLoaders.ts', 'utf8');
    expect(list).toContain("filters: [{ column: 'is_superseded_purchase_revision', value: showAuditRevisions }]");
    expect(list).toContain("columnTotals={!showAuditRevisions &&");
    expect(report).toContain(".eq('is_superseded_purchase_revision', false)");
  });

  it('explains rejected accounting corrections in both languages without exposing codes', () => {
    const error = { message: 'PURCHASE_CORRECTION_RETURN_JOURNAL_MISSING' };
    expect(purchaseReturnFailureMessage(error, 'en')).toContain('original invoice is unchanged');
    expect(purchaseReturnFailureMessage(error, 'ar')).toContain('الفاتورة الأصلية لم تتغيّر');
  });
});
