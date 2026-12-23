import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach,describe,expect,it,vi } from 'vitest';
import { IncomingChequeLifecyclePanel } from '@/features/accounting/components/IncomingChequeLifecyclePanel';
import type { IncomingChequeRow } from '@/features/accounting/services/incomingChequeRead';
const branch='00000000-0000-4000-8000-000000000010';
const instrument='00000000-0000-4000-8000-000000000011';
const bank='00000000-0000-4000-8000-000000000012';
const row:IncomingChequeRow={id:instrument,branch_id:branch,instrument_number:'0001',invoice_number:'INV-1',customer_name:'Synthetic customer',amount:'10.00',issued_on:'2026-12-01',due_on:'2026-12-10',state:'pending',overdue:false};
const page=(branchId=branch)=>({branch_id:branchId,instrument_id:instrument,action:'clear',has_more:false,next_id:null,rows:[{id:bank,branch_id:branchId,label:'Bank A'}]});
afterEach(cleanup);
describe('opt-in lifecycle form',()=>{
 it('submits only selected verified bank and disables action without selection',async()=>{
  const submit=vi.fn(async()=>{});const load=vi.fn().mockResolvedValue(page());
  render(<IncomingChequeLifecyclePanel branch={branch} ar={false} rows={[row]} load={load} submit={submit} busy={false}/>);
  fireEvent.change(screen.getByRole('combobox',{name:'Cheque'}),{target:{value:instrument}});
  await screen.findByRole('option',{name:'Bank A'});
  expect(screen.getByRole('button',{name:'Submit cheque action'})).toBeDisabled();
  fireEvent.change(screen.getByRole('combobox',{name:'Bank account'}),{target:{value:bank}});
  fireEvent.click(screen.getByRole('button',{name:'Submit cheque action'}));
  expect(submit).toHaveBeenCalledOnce();expect(submit).toHaveBeenCalledWith(instrument,'clear',{bank_id:bank});
 });
 it('rejects foreign choice page and pending return requires explicit reason',async()=>{
  const submit=vi.fn(async()=>{});const load=vi.fn().mockResolvedValue(page('00000000-0000-4000-8000-000000000099'));
  render(<IncomingChequeLifecyclePanel branch={branch} ar={false} rows={[row]} load={load} submit={submit} busy={false}/>);
  fireEvent.change(screen.getByRole('combobox',{name:'Cheque'}),{target:{value:instrument}});
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not verify');
  expect(screen.getByRole('button',{name:'Submit cheque action'})).toBeDisabled();
  fireEvent.change(screen.getByRole('combobox',{name:'Action'}),{target:{value:'return_pending'}});
  expect(screen.getByRole('button',{name:'Submit cheque action'})).toBeDisabled();
  fireEvent.change(screen.getByRole('textbox',{name:'Return reason'}),{target:{value:'Returned unpaid'}});
  fireEvent.click(screen.getByRole('button',{name:'Submit cheque action'}));
  expect(submit).toHaveBeenCalledWith(instrument,'return_pending',{reason:'Returned unpaid'});
 });
 it('accepts only exact negative bank statement line for cleared return',async()=>{
  const submit=vi.fn(async()=>{});const load=vi.fn().mockResolvedValue({branch_id:branch,instrument_id:instrument,action:'return_cleared',has_more:false,next_id:null,rows:[{id:bank,branch_id:branch,label:'Statement',statement_date:'2026-12-12',amount:'-10.00'}]});
  render(<IncomingChequeLifecyclePanel branch={branch} ar={false} rows={[{...row,state:'cleared'}]} load={load} submit={submit} busy={false}/>);
  fireEvent.change(screen.getByRole('combobox',{name:'Cheque'}),{target:{value:instrument}});
  await screen.findByRole('option',{name:/Statement/});
  fireEvent.change(screen.getByRole('combobox',{name:'Bank statement line'}),{target:{value:bank}});
  fireEvent.change(screen.getByRole('textbox',{name:'Return reason'}),{target:{value:'Bank reversed'}});
  fireEvent.click(screen.getByRole('button',{name:'Submit cheque action'}));
  await waitFor(()=>expect(submit).toHaveBeenCalledWith(instrument,'return_cleared',{statement_line_id:bank,reason:'Bank reversed'}));
 });
});
