import { describe, expect, it } from 'vitest';
import { userFacingErrorMessage } from '@/lib/userFacingError';

describe('actionable operation errors', () => {
  it('keeps the required permission when the API supplies a human or technical detail', () => {
    const failure = { error: 'PERMISSION_DENIED', permission: 'pos.send_kitchen', detail: 'not permitted' };
    expect(userFacingErrorMessage(failure)).toContain('إرسال الطلب للمطبخ');
    expect(userFacingErrorMessage(failure, 'en')).toContain('Ask your branch administrator');
  });

  it('prefers an actionable business cause over a transaction wrapper', () => {
    const failure = { error: 'TRANSACTION_FAILED', details: 'INSUFFICIENT_RAW_MATERIAL_STOCK required=5 available=1' };
    expect(userFacingErrorMessage(failure)).toContain('رصيد إحدى الخامات');
    expect(userFacingErrorMessage(failure)).not.toContain('required=');
    expect(userFacingErrorMessage({ error: 'SPLIT_PAYMENT_TOTAL_MISMATCH' })).toContain('راجع قيمة كل وسيلة دفع');
  });

  it('explains an unavailable fallback count unit without showing database details', () => {
    const failure = { error: 'TRANSACTION_FAILED', detail: 'UNIT_SALE_DEDUCTION_FAILED: POS_FALLBACK_COUNT_UNIT_NOT_CONFIGURED internal_private_marker' };
    expect(userFacingErrorMessage(failure, 'ar')).toContain('تفعيل وحدة القياس (وحدة)');
    expect(userFacingErrorMessage(failure, 'ar')).toContain('راجع حالة العملية');
    expect(userFacingErrorMessage(failure, 'en')).toContain('activate the count unit');
    expect(userFacingErrorMessage(failure, 'en')).not.toMatch(/internal_private_marker|POS_FALLBACK_COUNT_UNIT_NOT_CONFIGURED/);
  });

  it('shows the kitchen routing cause instead of the generic outcome warning', () => {
    const failure = { error: 'KITCHEN_STATION_NOT_CONFIGURED', detail: 'internal deployment detail' };
    expect(userFacingErrorMessage(failure, 'ar')).toContain('محطة تحضير صالحة');
    expect(userFacingErrorMessage(failure, 'en')).toContain('no valid prep station');
    expect(userFacingErrorMessage(failure, 'en')).not.toContain('internal deployment detail');
  });

  it('distinguishes a branch warehouse error and a print-service failure', () => {
    expect(userFacingErrorMessage({ error: 'WAREHOUSE_NOT_FOUND' }, 'en')).toContain('no active warehouse');
    expect(userFacingErrorMessage('PRINT_API_CONTEXT_HTTP_502', 'ar')).toContain('502');
    expect(userFacingErrorMessage({ code: 'P0001', detail: 'KITCHEN_PRINT_ENQUEUE_FAILED: RESTRICTED' }, 'en'))
      .toContain('print queue');
  });

  it('does not disclose unmapped kitchen database diagnostics', () => {
    const failure = { error: 'KITCHEN_SEND_FAILED', detail: 'internal_private_marker and sensitive database detail' };
    const text = userFacingErrorMessage(failure, 'en');
    expect(text).toContain('could not be confirmed');
    expect(text).not.toContain('internal_private_marker');
  });

  it('uses structured error codes even when their messages do not contain the code', () => {
    expect(userFacingErrorMessage({ code: 'PGRST202', message: 'Could not find the function', details: 'internal procedure' }))
      .toContain('حدّث الصفحة');
    expect(userFacingErrorMessage({ code: '23505', message: 'The insert failed' })).toContain('يوجد سجل بنفس البيانات');
  });

  it('does not report a rollback or repeat a payment after an unconfirmed outcome', () => {
    expect(userFacingErrorMessage(new Error('Failed to fetch'))).toContain('حالته قبل التكرار');
    const message = userFacingErrorMessage({ error: 'NEW_RUNTIME_FAILURE', details: 'internal server information' }, 'en');
    expect(message).toContain('check its status before repeating it');
    expect(message).not.toMatch(/NEW_RUNTIME_FAILURE|internal server information|No change was made/);
  });

  it('preserves instructions already written for the user', () => {
    expect(userFacingErrorMessage('أدخل مبلغ التحصيل قبل تأكيد البيع.')).toBe('أدخل مبلغ التحصيل قبل تأكيد البيع.');
    expect(userFacingErrorMessage('Enter a payment amount before confirming the sale.', 'en'))
      .toBe('Enter a payment amount before confirming the sale.');
  });
});

describe('Premier catalog, kitchen assignments and day-close guidance', () => {
  it.each([
    ['CATEGORY_NOT_FOUND', 'حدّث قائمة الفئات', 'Reload categories'],
    ['DUPLICATE_UNIT_LINK', 'احذف الربط المكرر', 'Remove the duplicate unit link'],
    ['USER_BRANCH_MISMATCH', 'أعد فتح تعيينات المحطة', 'Reopen station assignments'],
    ['ASSIGNMENT_SAVE_FAILED', 'تحقق مما تم حفظه', 'check what was saved before retrying'],
    ['BUSINESS_DAY_NOT_FINISHED', 'موعد الإغلاق التلقائي', 'business-day cutoff'],
  ])('maps %s in both languages without showing backend details', (code, ar, en) => {
    const failure = { error: 'TRANSACTION_FAILED', code, details: 'internal database details' };
    const localized = userFacingErrorMessage(failure, 'ar');
    const english = userFacingErrorMessage(failure, 'en');
    expect(localized).toContain(ar);
    expect(english).toContain(en);
    expect(english).not.toContain(failure.details);
  });
});
