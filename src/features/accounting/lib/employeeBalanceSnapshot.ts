/** The employee-balance RPC returns every employee account, including verified zero.
 * Absence (e.g. a denied, stale or incomplete response) is not a financial zero. */
const amountFields = ['open_amount', 'bucket_0_30', 'bucket_31_60', 'bucket_61_90', 'bucket_90_plus'] as const;
type AmountField = typeof amountFields[number];
export type VerifiedEmployeeBalance = { customer_id: string } & Record<AmountField, number>;

export function employeeBalanceIndex(payload: unknown): Map<string, VerifiedEmployeeBalance> {
  if (!Array.isArray(payload)) throw new Error('INVALID_EMPLOYEE_BALANCES');
  const result = new Map<string, VerifiedEmployeeBalance>();
  for (const value of payload) {
    if (!value || typeof value !== 'object') throw new Error('INVALID_EMPLOYEE_BALANCES');
    const row = value as Record<string, unknown>;
    const id = row.customer_id;
    if (typeof id !== 'string' || !id.trim() || result.has(id)) throw new Error('INVALID_EMPLOYEE_BALANCES');
    const amounts = {} as Record<AmountField, number>;
    for (const field of amountFields) {
      const raw = row[field];
      // JSON numeric values or ordinary decimal strings; never coerce null, blank or boolean.
      if (typeof raw !== 'number' && (typeof raw !== 'string' || !/^\d+(\.\d+)?$/.test(raw))) {
        throw new Error('INVALID_EMPLOYEE_BALANCES');
      }
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0 || n > Number.MAX_SAFE_INTEGER / 100) throw new Error('INVALID_EMPLOYEE_BALANCES');
      amounts[field] = n;
    }
    result.set(id, { customer_id: id, ...amounts });
  }
  return result;
}

export function matchEmployeeBalances(people: readonly { id: string }[], payload: unknown): VerifiedEmployeeBalance[] {
  const index = employeeBalanceIndex(payload);
  const ids = new Set<string>();
  const matched = people.map(person => {
    if (!person || typeof person.id !== 'string' || !person.id.trim() || ids.has(person.id)) {
      throw new Error('INVALID_EMPLOYEE_BALANCES');
    }
    ids.add(person.id);
    const row = index.get(person.id);
    if (!row) throw new Error('INCOMPLETE_EMPLOYEE_BALANCES');
    return row;
  });
  // Concurrent roster changes require refresh, not a silently incomplete total.
  if (index.size !== ids.size) throw new Error('INCOMPLETE_EMPLOYEE_BALANCES');
  return matched;
}
