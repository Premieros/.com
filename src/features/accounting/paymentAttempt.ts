type PaymentKind = 'ar' | 'ap';
export type PaymentAttempt = { operationId: string; partyId: string };
export type PaymentAttemptResult = {
  status: 'posted' | 'rejected' | 'cancelled' | 'unavailable';
  reference_number?: string;
  error?: string;
};

export function paymentAttemptKey(actorId: string, branchId: string, kind: PaymentKind) {
  return ['premier:accounting-attempt:v1', actorId, branchId, kind].join(':');
}

export function readPaymentAttempt(store: Storage, key: string): PaymentAttempt | null {
  const value = store.getItem(key);
  if (value === null) return null;
  const attempt = JSON.parse(value) as PaymentAttempt | null;
  if (!attempt?.operationId || !attempt.partyId) throw new Error('Invalid payment recovery marker');
  return attempt;
}

export function savePaymentAttempt(store: Storage, key: string, attempt: PaymentAttempt) {
  if (readPaymentAttempt(store, key)) return false;
  store.setItem(key, JSON.stringify(attempt));
  return readPaymentAttempt(store, key)?.operationId === attempt.operationId;
}

export function clearPaymentAttempt(store: Storage, key: string, attempt: PaymentAttempt) {
  if (readPaymentAttempt(store, key)?.operationId === attempt.operationId) store.removeItem(key);
}

export function confirmedPaymentResult(data: PaymentAttemptResult | null, error: unknown) {
  if (error || !data) return null;
  if (data.status === 'posted' && data.reference_number) return data;
  if (data.status === 'rejected' && data.error) return data;
  if (data.status === 'cancelled') return data;
  return null;
}
