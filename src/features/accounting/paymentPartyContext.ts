/** A customer/supplier drawer can suggest a party, never an amount or a payment. */
export function paymentPartyContext(kind: 'ar' | 'ap', branchId: string, partyId: string) {
  return { paymentParty: { kind, branchId, partyId } };
}

type OutstandingParty = { id?: string; branch_id: string; open_amount: number | string | null };

export function resolvePaymentPartyContext(
  state: unknown,
  kind: 'ar' | 'ap',
  branchId: string,
  verifiedRows: readonly OutstandingParty[],
): string {
  if (!state || typeof state !== 'object' || !('paymentParty' in state)) return '';
  const intent = state.paymentParty;
  if (!intent || typeof intent !== 'object' ||
      !('kind' in intent) || intent.kind !== kind ||
      !('branchId' in intent) || intent.branchId !== branchId ||
      !('partyId' in intent) || typeof intent.partyId !== 'string' || !intent.partyId) return '';
  const matches = verifiedRows.filter(row => row.id === intent.partyId &&
    row.branch_id === branchId && Number.isFinite(Number(row.open_amount)) && Number(row.open_amount) > 0);
  return matches.length === 1 ? intent.partyId : '';
}
