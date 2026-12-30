import { describe, expect, it } from 'vitest';
import {
  filterPrintQueueJobs, printQueueDiagnostics, printQueueErrorLabel, isLegacyTextOnlyVoidNotice, printQueueReviewLabel, printQueueStatusLabel, isDeferredVoidReview, printQueueJobSummary, isStalePrintJob,
} from '../../src/features/pos/services/printQueueDiagnostics';
import type { CloudPrintQueueRow } from '../../src/features/pos/services/cloudPrint';

const make = (overrides: Partial<CloudPrintQueueRow> = {}): CloudPrintQueueRow => ({
  id: 'job-1', branch_id: 'branch-a', kind: 'kitchen', station_code: 'main',
  payload: { text: 'طلب: 102\nطاولة: 7\nSecret line: do not copy' },
  status: 'failed', sale_id: 'sale-1', attempts: 2, created_at: '2026-11-15T09:00:00Z',
  last_error: 'Backend error: token=secret',
  ...overrides,
});

describe('print queue read-only diagnostics', () => {
  it('searches order, table, station, ticket ID without changing queue rows', () => {
    const failed = make();
    const active = make({ id: 'job-2', status: 'printing', station_code: 'bar', payload: { text: 'Order: 55\nTable: 2' } });
    const data = [failed, active];
    expect(filterPrintQueueJobs(data, 'failed', '102')).toEqual([failed]);
    expect(filterPrintQueueJobs(data, 'all', 'table')).toEqual([]);
    expect(filterPrintQueueJobs(data, 'active', 'bar')).toEqual([active]);
    expect(filterPrintQueueJobs(data, 'all', 'job-2')).toEqual([active]);
    expect(data).toEqual([failed, active]);
  });

  it('extracts English and Arabic order labels', () => {
    expect(printQueueJobSummary(make())).toEqual({ order: '102', table: '7' });
    expect(printQueueJobSummary(make({ payload: { text: 'Order: 55\nTable: 2' } })))
      .toEqual({ order: '55', table: '2' });
  });

  it('copies metadata but excludes ticket contents, customer details and backend errors', () => {
    const text = printQueueDiagnostics(make());
    expect(text).toContain('job_id: job-1');
    expect(text).toContain('branch_id: branch-a');
    expect(text).not.toContain('Secret line');
    expect(text).not.toContain('token=secret');
    expect(text).not.toContain('sale-1');
  });

  it('never mixes data from another branch supplied to the helper', () => {
    const local = make();
    expect(filterPrintQueueJobs([local], 'pending', '')).toEqual([]);
  });
});

it('flags only active jobs older than ten minutes without reprinting', () => {
  const now = Date.parse('2026-11-15T09:15:00Z');
  const pending = make({status:'pending'});
  const fresh = make({id:'fresh',status:'pending',created_at:'2026-11-15T09:10:00Z'});
  const submitted = make({id:'submitted',status:'submitted'});
  expect(isStalePrintJob(pending, now)).toBe(true);
  expect(filterPrintQueueJobs([pending,fresh,submitted], 'stale', '', now)).toEqual([pending]);
  expect(isStalePrintJob(make({status:'pending',created_at:'invalid'}),now)).toBe(false);
});

it('describes deferred VOID binding without claiming a printed outcome', () => {
  expect(printQueueErrorLabel('KITCHEN_VOID_NATIVE_BIND_DEFERRED', true)).toContain('تنتظر');
  expect(printQueueErrorLabel('KITCHEN_VOID_NATIVE_BIND_DEFERRED', false)).toContain('awaiting');
  expect(printQueueErrorLabel('PRINT_OUTCOME_UNKNOWN', false)).toBe('PRINT_OUTCOME_UNKNOWN');
  expect(printQueueErrorLabel(null, true)).toBe('—');
});

it('marks only actual legacy text-only VOID formats for review and never hides them from pending filters', () => {
  const old = make({kind:'kitchen',station_code:'bar',status:'pending',idempotency_key:'kitchen-void:synthetic-void:bar',payload:{event:'kitchen_void',void_id:'synthetic-void',text:'VOID'}});
  expect(isLegacyTextOnlyVoidNotice(old)).toBe(true);
  expect(printQueueReviewLabel(old,true)).toContain('محفوظة');
  expect(printQueueReviewLabel(old,false)).toContain('retained');
  expect(filterPrintQueueJobs([old], 'pending', '')).toEqual([old]);
  expect(isLegacyTextOnlyVoidNotice({...old,idempotency_key:'unrelated'})).toBe(false);
  expect(isLegacyTextOnlyVoidNotice({...old,payload:{text:'generic'}})).toBe(false);
  expect(isLegacyTextOnlyVoidNotice({...old,payload:{...old.payload,template:undefined}})).toBe(false);
  expect(printQueueReviewLabel({...old,status:'printed'},true)).toBe(null);
});

it('shows terminal cancellation and review without treating them as stale or pending dispatch', () => {
  const superseded = make({status:'superseded'});
  const held = make({status:'pending',void_review_state:'deferred_native_busy'});
  expect(isDeferredVoidReview(held)).toBe(true);
  expect(printQueueStatusLabel(superseded,true)).toBe('أُلغي قبل الطباعة');
  expect(printQueueStatusLabel(held,false)).toBe('Void review');
  expect(printQueueReviewLabel(held,true)).toContain('منع أي إرسال جديد');
  expect(isStalePrintJob(held,Date.now())).toBe(false);
  expect(filterPrintQueueJobs([superseded,held], 'pending','')).toEqual([]);
  expect(filterPrintQueueJobs([superseded,held], 'review','')).toEqual([held]);
  expect(filterPrintQueueJobs([superseded,held], 'superseded','')).toEqual([superseded]);
  expect(filterPrintQueueJobs([superseded,held], 'all','')).toHaveLength(2);
});

 it('describes failed review reads without implying print success',()=>{
  expect(printQueueErrorLabel('PRINT_REVIEW_READ_FAILED',false)).toContain('unavailable until refresh');
  expect(printQueueErrorLabel('PRINT_REVIEW_RESPONSE_INVALID',true)).toContain('حتى نجاح التحديث');
});
