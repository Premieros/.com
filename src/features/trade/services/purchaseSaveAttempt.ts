export type PurchaseSaveAttempt = { operationId: string; branchId: string; invoiceNumber: string };
export const purchaseSaveKey = (actorId: string) => 'premier:purchase-save:v1:' + actorId;

export function readPurchaseSave(key: string): PurchaseSaveAttempt | null {
  const saved = window.localStorage.getItem(key);
  if (saved === null) return null;
  const attempt = JSON.parse(saved) as PurchaseSaveAttempt | null;
  if (!attempt?.operationId || !attempt.branchId || !attempt.invoiceNumber) throw new Error('Invalid purchase save marker');
  return attempt;
}

export function rememberPurchaseSave(key: string, attempt: PurchaseSaveAttempt) {
  if (readPurchaseSave(key)) return false;
  window.localStorage.setItem(key, JSON.stringify(attempt));
  return readPurchaseSave(key)?.operationId === attempt.operationId;
}

export function forgetPurchaseSave(key: string, attempt: PurchaseSaveAttempt) {
  if (readPurchaseSave(key)?.operationId === attempt.operationId) window.localStorage.removeItem(key);
}
