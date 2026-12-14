// Isolated domain contract; not a database writer or a permission boundary.
export type InstrumentKind = 'incoming_cheque' | 'outgoing_cheque' | 'note_payable';
export type InstrumentState = 'pending' | 'cleared' | 'paid' | 'returned';
export type InstrumentAction = 'receive' | 'issue' | 'clear' | 'pay' | 'return';
export type Instrument = {
  id: string; number: string; kind: InstrumentKind; branchId: string;
  partyId: string; documentId: string; amountCents: number;
  issuedOn: string; dueOn: string; state: InstrumentState | null;
  recognitionJournalId?: string;
};
type AccountRole = 'customer_receivable' | 'supplier_payable' | 'incoming_cheques' | 'outgoing_cheques' | 'notes_payable' | 'bank';
type Account = { id: string; branchId: string; role: AccountRole };
export type InstrumentPosting = {
  nextState: InstrumentState; reversalOf: string | null;
  lines: Array<{ accountId: string; debitCents: number; creditCents: number }>;
};

export function planInstrumentPosting(instrument: Instrument, action: InstrumentAction, accounts: Account[]): InstrumentPosting {
  const isoDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value)
    && new Date(value + 'T00:00:00Z').toJSON()?.slice(0, 10) === value;
  const { id, number, branchId, partyId, documentId, amountCents, issuedOn, dueOn, state, kind } = instrument;
  if (![id, number, branchId, partyId, documentId].every((value) => value.trim())
    || !Number.isSafeInteger(amountCents) || amountCents <= 0
    || !isoDate(issuedOn) || !isoDate(dueOn) || dueOn < issuedOn) throw new Error('INVALID_INSTRUMENT');

  const inbound = kind === 'incoming_cheque';
  const holding: AccountRole = inbound ? 'incoming_cheques' : kind === 'note_payable' ? 'notes_payable' : 'outgoing_cheques';
  const party: AccountRole = inbound ? 'customer_receivable' : 'supplier_payable';
  const resolve = (role: AccountRole) => {
    const matches = accounts.filter((a) => a.role === role && a.branchId === branchId && a.id.trim());
    if (matches.length !== 1) throw new Error('ACCOUNT_MAPPING_REQUIRED');
    return matches[0].id;
  };
  const post = (nextState: InstrumentState, debit: AccountRole, credit: AccountRole): InstrumentPosting => {
    const debitAccount = resolve(debit);
    const creditAccount = resolve(credit);
    if (debitAccount === creditAccount) throw new Error('ACCOUNT_MAPPING_REQUIRED');
    return { nextState, reversalOf: null, lines: [
      { accountId: debitAccount, debitCents: amountCents, creditCents: 0 },
      { accountId: creditAccount, debitCents: 0, creditCents: amountCents },
    ] };
  };

  if (state === null && action === (inbound ? 'receive' : 'issue')) {
    return post('pending', inbound ? holding : party, inbound ? party : holding);
  }
  if (state !== 'pending' || !instrument.recognitionJournalId?.trim()) throw new Error('INVALID_INSTRUMENT_TRANSITION');
  if (action === 'return') {
    // The existing journal reversal must invert the actual immutable original lines.
    // Do not rebuild original account mappings from current branch settings.
    return { nextState: 'returned', reversalOf: instrument.recognitionJournalId, lines: [] };
  }
  if (action === 'clear' && inbound) return post('cleared', 'bank', holding);
  if (action === 'pay' && !inbound) return post('paid', holding, 'bank');
  throw new Error('INVALID_INSTRUMENT_TRANSITION');
}

export function instrumentScreen(kind: InstrumentKind, state: InstrumentState): InstrumentKind | 'returned_notes' {
  return kind === 'note_payable' && state === 'returned' ? 'returned_notes' : kind;
}
