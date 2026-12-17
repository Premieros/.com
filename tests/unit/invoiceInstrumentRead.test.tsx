// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { InvoiceInstrumentReadPanel, readInvoiceInstrumentPosition, type InvoiceInstrumentRead, type InvoiceInstrumentReadScope } from '@/features/accounting/components/InvoiceInstrumentReadPanel';

afterEach(cleanup);
const scope: InvoiceInstrumentReadScope = { branchId:'b',partyId:'p',invoiceId:'invoice',side:'ar',total:100,posted:10,returned:5 };
const entry: InvoiceInstrumentRead = { id:'i',branchId:'b',partyId:'p',invoiceId:'invoice',side:'ar',instrumentState:'pending',amountCents:8500 };

it('proves the same allocation counts as paid before or after bank clearing without rewriting native amounts', () => {
  for (const instrumentState of ['pending','cleared'] as const)
    expect(readInvoiceInstrumentPosition(scope,[{...entry,instrumentState}])).toMatchObject({ effectivePaid:9500,open:0,state:'paid' });
  expect(scope.posted).toBe(10);
});

it('excludes the returned allocation and keeps coincident IDs in other branches or parties out', () => {
  const value=readInvoiceInstrumentPosition(scope,[
    { ...entry, instrumentState:'returned' },
    { ...entry, id:'2',branchId:'other' }, { ...entry,id:'3',partyId:'other' },
    { ...entry, id:'4',side:'ap' }, { ...entry,id:'5',invoiceId:'other' },
  ]);
  expect(value).toMatchObject({ returned:8500,effectivePaid:1000,open:8500,state:'partial' });
});

it('fails closed on over-allocation, duplicate IDs, or a settled AR/AP mismatch', () => {
  expect(readInvoiceInstrumentPosition(scope,[{...entry,amountCents:8501}])).toBeNull();
  expect(readInvoiceInstrumentPosition(scope,[entry,entry])).toBeNull();
  expect(readInvoiceInstrumentPosition(scope,[{...entry,instrumentState:'paid'}])).toBeNull();
});

it('renders a clearly marked scoped supplier overlay, including a partial pending allocation', () => {
  render(<InvoiceInstrumentReadPanel lang="en" currency="EGP" scope={{...scope,side:'ap'}}
    entries={[{...entry,side:'ap',amountCents:2500}]} />);
  const panel=screen.getByRole('region',{name:'Instrument allocation'});
  expect(panel.textContent).toContain('Partially allocated');
  expect(panel.textContent).toContain('A pending instrument is not a treasury movement.');
  expect(panel.textContent).toContain('Outstanding with instruments');
});
