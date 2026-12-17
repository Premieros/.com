import { describe, expect, it } from 'vitest';
import { instrumentScreen, planInstrumentPosting, type Instrument } from '../../src/features/accounting/services/instrumentPosting';

const i: Instrument = { id: 'i', number: '0012', kind: 'incoming_cheque', branchId: 'a', partyId: 'p', documentId: 'd', amountCents: 12345, issuedOn: '2026-12-14', dueOn: '2026-12-31', state: null };
const accounts = (['customer_receivable','supplier_payable','incoming_cheques','outgoing_cheques','notes_payable','bank'] as const).map(role => ({ id: role, role, branchId: 'a' }));
const pending = { ...i, state: 'pending' as const, recognitionJournalId: 'original' };
describe('proposed instrument posting contract', () => {
  it.each([
    ['incoming_cheque','receive','incoming_cheques','customer_receivable'],
    ['outgoing_cheque','issue','supplier_payable','outgoing_cheques'],
    ['note_payable','issue','supplier_payable','notes_payable'],
  ] as const)('recognizes %s without moving bank funds', (kind, action, debit, credit) => {
    expect(planInstrumentPosting({ ...i, kind }, action, accounts)).toEqual({ nextState: 'pending', reversalOf: null, lines: [
      { accountId: debit, debitCents: 12345, creditCents: 0 },
      { accountId: credit, debitCents: 0, creditCents: 12345 },
    ] });
  });
  it('clears received cheques and pays outgoing instruments against the mapped bank only', () => {
    expect(planInstrumentPosting(pending, 'clear', accounts).lines.map(x => x.accountId)).toEqual(['bank','incoming_cheques']);
    expect(planInstrumentPosting({ ...pending, kind: 'note_payable' }, 'pay', accounts).lines.map(x => x.accountId)).toEqual(['notes_payable','bank']);
  });
  it('returns only pending instruments by durable original journal ID', () => {
    expect(planInstrumentPosting(pending, 'return', [])).toEqual({ nextState: 'returned', reversalOf: 'original', lines: [] });
    expect(() => planInstrumentPosting({ ...pending, state: 'returned' }, 'return', accounts)).toThrow('INVALID_INSTRUMENT_TRANSITION');
    expect(() => planInstrumentPosting({ ...pending, recognitionJournalId: '' }, 'return', accounts)).toThrow('INVALID_INSTRUMENT_TRANSITION');
    expect(instrumentScreen('note_payable', 'returned')).toBe('returned_notes');
    expect(instrumentScreen('incoming_cheque', 'returned')).toBe('incoming_cheque');
  });
  it('rejects cross-branch and ambiguous mappings without falling back', () => {
    expect(() => planInstrumentPosting(i, 'receive', accounts.map(a => ({ ...a, branchId: 'b' })))).toThrow('ACCOUNT_MAPPING_REQUIRED');
    expect(() => planInstrumentPosting(i, 'receive', [...accounts, accounts[2]])).toThrow('ACCOUNT_MAPPING_REQUIRED');
  });
  it('rejects invalid document, cents, dates, and action direction', () => {
    for (const data of [{documentId:''},{amountCents:0.5},{dueOn:'2026-12-01'},{dueOn:'2027-02-30'}]) {
      expect(() => planInstrumentPosting({ ...i, ...data }, 'receive', accounts)).toThrow('INVALID_INSTRUMENT');
    }
    expect(() => planInstrumentPosting(pending, 'pay', accounts)).toThrow('INVALID_INSTRUMENT_TRANSITION');
  });
});
