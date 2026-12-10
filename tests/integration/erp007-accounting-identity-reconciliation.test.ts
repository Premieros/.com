import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const disposable=url==='postgresql://postgres:postgres@localhost:5432/postgres' && process.env.CI==='true' && process.env.GITHUB_ACTIONS==='true';
(disposable?describe:describe.skip)('ERP-007 accounting identity reconciliation (rollback only)',()=>{
 const db=new Client({connectionString:url});
 beforeAll(async()=>{await db.connect()});
 afterAll(async()=>{await db.end()});
 it('distinguishes immutable capture status from current mappings and drift',async()=>{
  const [org,branch,account,first,second]=Array.from({length:5},()=>randomUUID());
  const tag=randomUUID().slice(0,8);
  // Phase 5I requires a nonempty, trimmed, uppercase organization account code.
  const code='CI-ERP7-'+tag.toUpperCase();
  const sql=readFileSync(new URL('../../scripts/readiness/accounting-identity-reconciliation.sql',import.meta.url),'utf8');
  const prioritySql=readFileSync(new URL('../../scripts/readiness/accounting-sync-priority.sql',import.meta.url),'utf8');
  const priority=async()=>(await db.query(prioritySql)).rows.filter(r=>r.organization_id===org);
  const snapshot=async():Promise<Record<string,number>>=>Object.fromEntries(Object.entries((await db.query(sql)).rows[0]).map(([k,v])=>[k,Number(v)]));
  await db.query('BEGIN');
  try{
   await db.query("select set_config('app.register_branch','on',true)");
   await db.query("insert into public.organizations(id,name,slug) values($1,'CI accounting identity',$2)",[org,'ci-acc-'+tag]);
   await db.query("insert into public.branches(id,name,organization_id,is_active) values($1,'CI accounting identity',$2,true)",[branch,org]);
   await db.query("insert into public.chart_of_accounts(id,branch_id,code,name,account_type,is_system,is_active) values($1,$2,$3,'CI expense','expense',false,true)",[account,branch,code]);
   const start=await snapshot();
   const journal=async(id:string,suffix:string)=>{
    await db.query("insert into public.journal_entries(id,entry_number,branch_id,entry_date,description,posting_status) values($1,$2,$3,current_date,'CI accounting evidence','DRAFT')",[id,'CI-'+tag+suffix,branch]);
    await db.query("insert into public.journal_entry_lines(journal_entry_id,account_id,debit,credit) values($1,$2,20,0),($1,$2,0,20)",[id,account]);
    await db.query("update public.journal_entries set posting_status='POSTED' where id=$1",[id]);
   };
   await journal(first,'-1');
   const unmapped=await snapshot();
   expect(unmapped).toMatchObject({journal_lines:start.journal_lines+2,evidence_rows:start.evidence_rows+2,
    mismatched_evidence:start.mismatched_evidence,missing_evidence:start.missing_evidence,
    posted_unmapped_at_capture:start.posted_unmapped_at_capture+2,
    posted_without_valid_current_mapping:start.posted_without_valid_current_mapping+2,
    used_posted_accounts_without_valid_mapping:start.used_posted_accounts_without_valid_mapping+1});
   const evidence=async()=>(await db.query("select * from private.organization_journal_line_evidence_v2 where journal_entry_id=$1 order by journal_line_id",[first])).rows;
   const original=await evidence();
   const queueBefore=await priority();
   expect(queueBefore[0]).toMatchObject({branch_account_id:account,posted_lines:'2',
     review_priority:1,plan_status:'READY',operation:'LINK_NEW',existing_master:false,
     code_valid:true,has_pending_request:false,next_review_step:'ELIGIBLE_TO_PROPOSE'});
   expect(queueBefore.slice(1).every(r=>r.review_priority===2)).toBe(true);
   // Synthetic fixture only: the real mapping workflow needs independent approval.
   await db.query("insert into private.organization_accounts_v2(organization_id,code,name,account_type,is_system,is_active,initial_branch_account_count,initial_readiness_status) values($1,$2,'CI expense','expense',false,true,1,'CONSISTENT')",[org,code]);
   await db.query("insert into private.organization_account_branch_links_v2(branch_account_id,organization_account_id,organization_id,branch_id) select $1,id,$2,$3 from private.organization_accounts_v2 where organization_id=$2 and code=$4",[account,org,branch,code]);
   const linked=await snapshot();
   expect(linked).toMatchObject({unlinked_accounts:unmapped.unlinked_accounts-1,
    posted_unmapped_at_capture:unmapped.posted_unmapped_at_capture,
    posted_without_valid_current_mapping:start.posted_without_valid_current_mapping,
    posted_unmapped_capture_now_validly_linked:start.posted_unmapped_capture_now_validly_linked+2,
    link_scope_mismatches:start.link_scope_mismatches,link_definition_mismatches:start.link_definition_mismatches});
   expect(await evidence()).toEqual(original);
   expect((await priority()).some(r=>r.branch_account_id===account)).toBe(false);
   await journal(second,'-2');
   expect((await db.query("select distinct mapping_status from private.organization_journal_line_evidence_v2 where journal_entry_id=$1",[second])).rows).toEqual([{mapping_status:'MAPPED_AT_POSTING'}]);
   const mapped=await snapshot();
   expect(mapped).toMatchObject({posted_lines:unmapped.posted_lines+2,posted_unmapped_at_capture:unmapped.posted_unmapped_at_capture,
     mismatched_evidence:start.mismatched_evidence,posted_without_valid_current_mapping:start.posted_without_valid_current_mapping});
   await db.query("update public.chart_of_accounts set name='CI changed expense' where id=$1",[account]);
   const drift=await snapshot();
   expect(drift).toMatchObject({link_definition_mismatches:mapped.link_definition_mismatches+1,
     posted_without_valid_current_mapping:mapped.posted_without_valid_current_mapping+4,
     posted_unmapped_capture_now_validly_linked:mapped.posted_unmapped_capture_now_validly_linked-2,
     mismatched_evidence:mapped.mismatched_evidence});
   expect(await evidence()).toEqual(original);
   const driftQueue=await priority();
   expect(driftQueue[0]).toMatchObject({branch_account_id:account,posted_lines:'4',
     review_priority:1,plan_status:'READY',operation:'REFRESH_LABELS',existing_master:true,
     next_review_step:'ELIGIBLE_TO_PROPOSE'});
   await db.query('SAVEPOINT immutable');
   await expect(db.query("update private.organization_journal_line_evidence_v2 set debit=999 where journal_entry_id=$1",[first])).rejects.toThrow(/PHASE5L_IMMUTABLE_LEDGER_EVIDENCE/);
   await db.query('ROLLBACK TO SAVEPOINT immutable');
   expect(await snapshot()).toEqual(drift);
  }finally{await db.query('ROLLBACK')}
 });
});
