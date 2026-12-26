import { nextCairoClockInstant } from './businessTime';
// Only explicit, known DB review guards are non-transient. Never infer a
// completed shift, or turn an arbitrary database error into a benign result.
export type AutoCloseReviewCode =
  | 'HISTORICAL_SHIFT_CUTOFF_REQUIRES_REVIEW'
  | 'SHIFT_POST_CUTOFF_OPERATIONS_REVIEW_REQUIRED';

export interface AutoCloseReview {
  code: AutoCloseReviewCode;
  checkedAt: string;
  retryAt: number;
  settingsKey: string;
}

export function autoCloseReviewCode(error: { code?: string; message?: string } | null): AutoCloseReviewCode | null {
  if (error?.code !== 'P0001') return null;
  if (error.message === 'HISTORICAL_SHIFT_CUTOFF_REQUIRES_REVIEW' || error.message === 'SHIFT_POST_CUTOFF_OPERATIONS_REVIEW_REQUIRED') return error.message;
  return null;
}

export function describeAutoCloseReview(code: AutoCloseReviewCode, isAr: boolean): string {
  if (code === 'HISTORICAL_SHIFT_CUTOFF_REQUIRES_REVIEW') return isAr
    ? 'الوردية تجاوزت موعد الإغلاق بأكثر من يوم. لم تُغلق بأثر رجعي حفاظًا على السجلات المالية.'
    : 'The shift is overdue by more than a day. It was not closed retroactively to protect financial records.';
  return isAr
    ? 'توجد حركات بعد موعد الإغلاق. لم تُغلق الوردية بأثر رجعي حفاظًا على السجلات المالية.'
    : 'Transactions exist after the cutoff. The shift was not closed retroactively to protect financial records.';
}

interface ReviewSettings {
  branch_id: string;
  business_day_mode: string;
  business_day_start: string;
  business_day_end: string;
  auto_close_shift_at_day_end: boolean;
}

export const autoCloseSettingsKey = (row: ReviewSettings) =>
  [row.business_day_mode, row.business_day_start, row.business_day_end, row.auto_close_shift_at_day_end].join('|');

const storageKey = (userId: string, branchId: string) =>
  `premier:auto-close-review:v1:${encodeURIComponent(userId)}:${encodeURIComponent(branchId)}`;

// A persisted review is only a bounded negative diagnostic hint. Never
// interpret it as a close result or trust it without verified branch settings.
export function validAutoCloseReview(value: unknown, row: ReviewSettings, now = Date.now()): value is AutoCloseReview {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<AutoCloseReview>;
  if (!autoCloseReviewCode({ code: 'P0001', message: item.code }) ||
      item.settingsKey !== autoCloseSettingsKey(row) || typeof item.checkedAt !== 'string' ||
      typeof item.retryAt !== 'number' || !Number.isFinite(item.retryAt) || item.retryAt <= now) return false;
  const checked = Date.parse(item.checkedAt);
  if (!Number.isFinite(checked) || checked > now || item.retryAt - checked > 26 * 60 * 60_000) return false;
  try {
    return item.retryAt === nextCairoClockInstant(row.business_day_end, new Date(checked)).getTime();
  } catch { return false; }
}

export function clearAutoCloseReview(userId: string, branchId: string) {
  try { localStorage.removeItem(storageKey(userId, branchId)); } catch { /* unavailable storage */ }
}
export function readAutoCloseReview(userId: string, row: ReviewSettings): AutoCloseReview | null {
  try {
    const raw = localStorage.getItem(storageKey(userId, row.branch_id));
    if (!raw) return null;
    const value: unknown = raw.length <= 1000 ? JSON.parse(raw) : null;
    if (validAutoCloseReview(value, row)) {
      // Do not allow arbitrary additional keys to reach the UI.
      return { code: value.code, checkedAt: value.checkedAt, retryAt: value.retryAt, settingsKey: value.settingsKey };
    }
    clearAutoCloseReview(userId, row.branch_id);
  } catch { clearAutoCloseReview(userId, row.branch_id); }
  return null;
}
export function persistAutoCloseReview(userId: string, row: ReviewSettings, review: AutoCloseReview) {
  if (!validAutoCloseReview(review, row)) return;
  try {
    const { code, checkedAt, retryAt, settingsKey } = review;
    localStorage.setItem(storageKey(userId, row.branch_id), JSON.stringify({ code, checkedAt, retryAt, settingsKey }));
  } catch { /* in-memory review still available */ }
}

// Only a stable session ID partitions in-flight reads across provider
// instances. It is not an authorization assertion or a persisted credential.
export function autoCloseSessionId(token: string | undefined, userId: string | null): string | null {
  if (!token || !userId) return null;
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
    return payload.sub === userId && typeof payload.session_id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(payload.session_id)
      ? payload.session_id : null;
  } catch { return null; }
}
type AutoCloseCheckResult = { data: unknown; error: {code?: string; message?: string} | null };
export type AutoCloseChecks = Map<string, Promise<AutoCloseCheckResult>>;
export const sharedSessionAutoCloseChecks: AutoCloseChecks = new Map();
export function coalesceAutoCloseCheck(checks: AutoCloseChecks, key: string, request: () => PromiseLike<AutoCloseCheckResult>): Promise<AutoCloseCheckResult> {
  const pending = checks.get(key);
  if (pending) return pending;
  // Invoke while the caller's current-config check is still synchronous.
  // Supabase's thenable resolves asynchronously; the map shares that result.
  let started: PromiseLike<AutoCloseCheckResult>;
  try { started = request(); }
  catch { started = Promise.resolve({ data: null, error: { code: 'CLIENT_TRANSPORT_FAILURE' } }); }
  const next = Promise.resolve(started).catch(() => ({ data: null, error: { code: 'CLIENT_TRANSPORT_FAILURE' } }))
    .finally(() => { if (checks.get(key) === next) checks.delete(key); });
  checks.set(key, next);
  return next;
}
