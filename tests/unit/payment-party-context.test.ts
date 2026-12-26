import { describe, expect, it } from 'vitest';
import { paymentPartyContext, resolvePaymentPartyContext } from '@/features/accounting/paymentPartyContext';

const rows = [
  { id: 'customer-a', branch_id: 'branch-a', open_amount: 31 },
  { id: 'customer-b', branch_id: 'branch-b', open_amount: 42 },
  { id: 'settled', branch_id: 'branch-a', open_amount: 0 },
];
describe('contextual payment party', () => {
  it('suggests only a matching outstanding party in the active branch', () => {
    expect(resolvePaymentPartyContext(paymentPartyContext('ar','branch-a','customer-a'),'ar','branch-a',rows)).toBe('customer-a');
    expect(resolvePaymentPartyContext(paymentPartyContext('ap','branch-a','customer-a'),'ar','branch-a',rows)).toBe('');
    expect(resolvePaymentPartyContext(paymentPartyContext('ar','branch-b','customer-b'),'ar','branch-a',rows)).toBe('');
    expect(resolvePaymentPartyContext(paymentPartyContext('ar','branch-a','customer-b'),'ar','branch-a',rows)).toBe('');
    expect(resolvePaymentPartyContext(paymentPartyContext('ar','branch-a','settled'),'ar','branch-a',rows)).toBe('');
    expect(resolvePaymentPartyContext(paymentPartyContext('ar','branch-a','customer-a'),'ar','branch-a',[])).toBe('');
    expect(resolvePaymentPartyContext(paymentPartyContext('ar','branch-a','customer-a'),'ar','branch-a',[{branch_id:'branch-a',open_amount:31}])).toBe('');
    expect(resolvePaymentPartyContext(paymentPartyContext('ar','branch-a','customer-a'),'ar','branch-a',[...rows,rows[0]])).toBe('');
  });
  it('never treats an arbitrary state or amount as payment authority', () => {
    expect(resolvePaymentPartyContext({paymentParty:{kind:'ar',branchId:'branch-a',partyId:'customer-a',amount:99999}},'ar','branch-a',rows)).toBe('customer-a');
    expect(resolvePaymentPartyContext({party:'customer-a', amount:99999},'ar','branch-a',rows)).toBe('');
    expect(resolvePaymentPartyContext(null,'ar','branch-a',rows)).toBe('');
  });
});
