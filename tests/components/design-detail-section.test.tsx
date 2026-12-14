import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { DesignDetailSection } from '@/components/design/DesignDetailSection';
import { needsListViewport } from '@/components/design/designListViewport';

it('labels detail groups semantically and keeps caller-owned values/actions intact', () => {
  const edit = vi.fn();
  render(<div dir="rtl"><DesignDetailSection title="بيانات المنتج" fields={[
    { key: 'code', label: 'الكود', value: <bdi>ABC-123</bdi> },
    { key: 'count', label: 'الكمية', value: 0 },
  ]} actions={<button onClick={edit}>تعديل</button>} /></div>);
  const region = screen.getByRole('region', { name: 'بيانات المنتج' });
  expect(region.closest('[dir]')?.getAttribute('dir')).toBe('rtl');
  expect(screen.getByText('ABC-123').tagName).toBe('BDI');
  expect(screen.getByText('0').tagName).toBe('DD');
  fireEvent.click(screen.getByRole('button', { name: 'تعديل' }));
  expect(edit).toHaveBeenCalledOnce();
});

it('only compacts small, complete lists and preserves the viewport on large/incomplete/loading lists', () => {
  const check = (rowCount: number, hasMore = false, busy = false) => needsListViewport({ rowCount, hasMore, busy });
  expect([check(0), check(1), check(6), check(7), check(1, true), check(0, false, true)])
    .toEqual([false, false, false, true, true, true]);
});
