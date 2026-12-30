import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
const m=vi.hoisted(()=>({rpc:vi.fn()}));
vi.mock('@/api',()=>({supabase:{rpc:m.rpc}}));
import {AuthorizedTestSaleWorkflow} from '@/features/accounting/components/AuthorizedTestSaleWorkflow';

const branch='synthetic-branch', invoice='CI-RECEIPT', digest='a'.repeat(64), allowlist='synthetic-allowlist', caseId='synthetic-case';
const preview={success:true,review_only:true,activation_available:false,invoice_number:invoice,branch_name:'Synthetic branch',
 recorded_sale_total:22.8,recorded_refund:20,recorded_original_vat:2.8,recorded_refund_journal_vat:2.46,
 residual_cash:2.8,residual_revenue:2.46,residual_vat:0.34,stock_restoration_verified:true,
 active_state_verified:true,open_period_verified:true,authoritative_business_date:'2026-12-20'};
const enrollment={success:true,review_only:true,enrolled:false,activation_available:false,branch_id:branch,allowlist_id:allowlist,source_digest:digest,invoice_number:invoice,preview};
const ready={success:true,enrolled:true,activation_available:true,branch_id:branch,case_id:caseId,source_digest:digest,invoice_number:invoice,
 authoritative_business_date:'2026-12-20',old_day_seal_required:true,residual_cash:2.8,residual_revenue:2.46,residual_vat:0.34};
const response=(data:unknown)=>({data,error:null});
const mount=()=>render(<AuthorizedTestSaleWorkflow branchId={branch} isAr={false}/>);
describe('exact authorized test-sale workflow',()=>{
 beforeEach(()=>m.rpc.mockReset());
 it('does not auto-read or mutate, refuses wrong branch review',async()=>{
   mount();expect(m.rpc).not.toHaveBeenCalled();
   m.rpc.mockResolvedValueOnce(response({...enrollment,branch_id:'other'}));
   fireEvent.click(screen.getByRole('button',{name:'Review authorized case'}));
   await screen.findByText('No authorization is available for this action. No accounting change was made.');
   expect(m.rpc).toHaveBeenCalledExactlyOnceWith('review_authorized_test_sale_case',{p_branch:branch});
   expect(screen.queryByRole('button',{name:'Enroll case only'})).not.toBeInTheDocument();
 });
 it('requires exact typed receipt and attestations for enrollment, then separately reviews final authority',async()=>{
   mount();m.rpc.mockResolvedValueOnce(response(enrollment));fireEvent.click(screen.getByRole('button',{name:'Review authorized case'}));
   const enroll=await screen.findByRole('button',{name:'Enroll case only'});expect(enroll).toBeDisabled();
   fireEvent.change(screen.getByRole('textbox',{name:'Type the exact invoice number'}),{target:{value:invoice}});
   fireEvent.click(screen.getByRole('checkbox',{name:'I confirm this receipt is test-only.'}));
   expect(enroll).toBeDisabled();
   fireEvent.click(screen.getByRole('checkbox',{name:'I confirm no physical cash was received or paid.'}));
   m.rpc.mockResolvedValueOnce(response({success:true,enrolled:true,case_id:caseId,activation_available:false}));
   fireEvent.click(enroll);await screen.findByRole('button',{name:'Check final authorization'});
   expect(m.rpc.mock.calls[1][0]).toBe('enroll_authorized_test_sale_case');
   expect(m.rpc.mock.calls[1][1]).toMatchObject({p_allowlist:allowlist,p_source_digest:digest,p_confirm_invoice:invoice,p_test:true,p_no_money:true});
   expect(m.rpc.mock.calls[1][1]).not.toHaveProperty('p_sale');
   expect(screen.queryByRole('button',{name:'Confirm exact correction'})).not.toBeInTheDocument();
   m.rpc.mockResolvedValueOnce(response({success:false,activation_available:false,error:'NO_CONFIRMATION_AUTHORITY'}));
   fireEvent.click(screen.getByRole('button',{name:'Check final authorization'}));
   await screen.findByText('No authorization is available for this action. No accounting change was made.');
   expect(screen.queryByRole('button',{name:'Confirm exact correction'})).not.toBeInTheDocument();
 });
 it('requires explicit old-day seal acknowledgement and retries the same request after uncertain result',async()=>{
   mount();m.rpc.mockResolvedValueOnce(response({success:true,enrolled:true,case_id:caseId,activation_available:false,branch_id:branch}));
   fireEvent.click(screen.getByRole('button',{name:'Review authorized case'}));
   await screen.findByRole('button',{name:'Check final authorization'});
   m.rpc.mockResolvedValueOnce(response(ready));fireEvent.click(screen.getByRole('button',{name:'Check final authorization'}));
   const submit=await screen.findByRole('button',{name:'Confirm exact correction'});expect(submit).toBeDisabled();
   expect(screen.getByRole('note')).toHaveTextContent('seal the specified business day before opening another shift');
   fireEvent.change(screen.getByRole('textbox',{name:'Type the exact invoice number'}),{target:{value:invoice}});
   fireEvent.change(screen.getByRole('textbox',{name:/Type the exact phrase/}),{target:{value:'CONFIRM TEST ADJUSTMENT'}});
   fireEvent.click(screen.getByRole('checkbox',{name:'Test-only.'}));
   fireEvent.click(screen.getByRole('checkbox',{name:'No physical cash received or paid.'}));
   expect(submit).toBeDisabled();
   fireEvent.click(screen.getByRole('checkbox',{name:'I understand the specified day must be sealed before opening a new shift.'}));
   expect(submit).toBeEnabled();
   m.rpc.mockRejectedValueOnce(new Error('uncertain synthetic network'));
   fireEvent.click(submit);await screen.findByText('Could not verify the result. Review again using the same request.');
   await waitFor(()=>expect(submit).toBeEnabled());
   m.rpc.mockResolvedValueOnce(response({success:true,event_id:'synthetic-event',journal_id:'synthetic-journal',replay:true}));
   fireEvent.click(submit);await screen.findByText(/Correction receipt verified/);
   const calls=m.rpc.mock.calls.filter(c=>c[0]==='confirm_authorized_test_sale_case');
   expect(calls).toHaveLength(2);expect(calls[0][1]).toEqual(calls[1][1]);
   expect(calls[0][1]).toMatchObject({p_case:caseId,p_source_digest:digest,p_confirm_invoice:invoice,p_confirm_phrase:'CONFIRM TEST ADJUSTMENT',p_test:true,p_no_money:true,p_seal_understood:true});
   expect(screen.queryByRole('button',{name:'Confirm exact correction'})).not.toBeInTheDocument();
 });
});
