import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

it('receives cash against the selected invoice without allocating another sale', async () => {
  const db=new PGlite();
  const id=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
  const q=(n:number)=>"'" + id(n) + "'";
  try {
    await db.exec(`
create schema auth;
create function auth.uid() returns uuid language sql as $$select ${q(8)}::uuid$$;
create function public.can_permission(text) returns boolean language sql as $$select true$$;
create function public.user_may_access_branch(uuid) returns boolean language sql as $$select $1=${q(1)}::uuid$$;
create function public.next_document_number(text) returns jsonb language sql as $$select jsonb_build_object('number',gen_random_uuid())$$;
create table customers(id uuid primary key,branch_id uuid,customer_type text);
create table sales(id uuid primary key,branch_id uuid,customer_id uuid,total numeric,paid_amount numeric,refunded_amount numeric,status text,created_at timestamptz default now());
create table customer_payments(id uuid default gen_random_uuid(),customer_id uuid,branch_id uuid,amount numeric,payment_method text,sale_id uuid,reference_number text,notes text,created_by uuid);
create table journal_evidence(reference_id uuid, reference_type text, lines jsonb);
create function public._post_journal_entry(uuid,text,uuid,text,text,jsonb) returns uuid language sql as $$
insert into journal_evidence values($3,$2,$6) returning reference_id
$$;
insert into customers values (${q(2)},${q(1)},'customer');
insert into sales (id,branch_id,customer_id,total,paid_amount,refunded_amount,status) values
(${q(3)},${q(1)},${q(2)},100,0,0,'completed'),
(${q(4)},${q(1)},${q(2)},100,20,10,'completed');
`);
    const canonical=readFileSync('supabase/migrations/20261027191000_enforce_financial_rpc_branch_authorization.sql','utf8');
    const from=canonical.indexOf('CREATE OR REPLACE FUNCTION public.receive_payment(');
    const to=canonical.indexOf('$function$;',from);
    await db.exec(canonical.slice(from,to)+'$function$;');
    const collect=async (amount:number, sale:number|null, branch=1) =>
      (await db.query<{v:{success:boolean;detail?:string;error?:string}}>(`select receive_payment(${q(2)},${q(branch)},${amount},'cash',${sale===null?'null':q(sale)},null) v`)).rows[0].v;
    expect(await collect(25,4)).toMatchObject({success:false,detail:expect.stringContaining('has no field "id"')});
    const migration=readFileSync('supabase/migrations/20261214114000_receive_payment_selected_invoice_projection.sql','utf8');
    await db.exec(migration);
    await db.exec(migration); // idempotent against the repaired definition
    // Retained customer change is a separate proposed liability, not an AR receipt.
    // Aggregate and selected-invoice overpayments must leave all postings untouched.
    expect(await collect(170.01,null)).toMatchObject({success:false,error:'PAYMENT_EXCEEDS_AR'});
    expect(await collect(71,4)).toMatchObject({success:false,error:'PAYMENT_EXCEEDS_INVOICE'});
    expect((await db.query('select id,paid_amount::int n from sales order by id')).rows).toEqual([{id:id(3),n:0},{id:id(4),n:20}]);
    expect((await db.query('select count(*)::int n from customer_payments')).rows).toEqual([{n:0}]);
    expect((await db.query('select count(*)::int n from journal_evidence')).rows).toEqual([{n:0}]);
    expect(await collect(25,3,9)).toMatchObject({success:false,error:'BRANCH_MISMATCH'});
    expect(await collect(25,4)).toMatchObject({success:true});
    expect((await db.query('select id,paid_amount::int n from sales order by id')).rows).toEqual([{id:id(3),n:0},{id:id(4),n:45}]);
    expect((await db.query('select sale_id,amount::int n from customer_payments')).rows).toEqual([{sale_id:id(4),n:25}]);
    expect((await db.query('select count(*)::int n from journal_evidence')).rows).toEqual([{n:1}]);
    expect(await collect(1,null)).toMatchObject({success:true});
  } finally { await db.close(); }
});
