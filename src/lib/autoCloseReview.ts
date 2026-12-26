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
