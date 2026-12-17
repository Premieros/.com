// @vitest-environment jsdom
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { FinanceInstrumentRegister } from '../../src/features/accounting/components/FinanceInstrumentRegister';

afterEach(cleanup);
const common = { branchId:'b',branch:'B',partyId:'p',party:'Customer',documentId:'DOC-1',
  currency:'EGP',amountCents:12345,issuedOn:'2026-12-14',dueOn:'2026-12-31' };
it('navigates the four register views, retaining the original document reference', () => {
  render(<FinanceInstrumentRegister lang="en" rows={[
    { ...common,id:'1',number:'001',kind:'incoming_cheque',state:'pending' },
    { ...common,id:'2',number:'002',kind:'outgoing_cheque',state:'paid' },
    { ...common,id:'3',number:'003',kind:'note_payable',state:'pending' },
    { ...common,id:'4',number:'004',kind:'note_payable',state:'returned' },
  ]} />);
  expect(screen.getByRole('rowheader',{name:'001'})).toBeTruthy();
  for (const [name,number] of [['Outgoing cheques','002'],['Notes payable','003'],['Returned notes','004']]) {
    fireEvent.click(screen.getByRole('button',{name}));
    expect(screen.getByRole('table',{name})).toBeTruthy();
    expect(screen.getByRole('rowheader',{name:number})).toBeTruthy();
    expect(screen.getByText('DOC-1')).toBeTruthy();
  }
});
