import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { DesignListPanel } from '@/components/design/DesignListPanel';

it('preserves the list and interactive footer across busy and RTL states', () => {
  const loadMore = vi.fn();
  const page = (busy: boolean) => (
    <div dir="rtl">
      <DesignListPanel testId="fixture-list" busy={busy} footer={<button onClick={loadMore}>المزيد</button>}>
        <table aria-label="Categories"><tbody><tr><td>مشروبات</td></tr></tbody></table>
      </DesignListPanel>
    </div>
  );
  const view = render(page(true));
  expect(screen.getByRole('table').parentElement?.getAttribute('aria-busy')).toBe('true');
  expect(screen.getByRole('table').closest('[dir]')?.getAttribute('dir')).toBe('rtl');
  view.rerender(page(false));
  expect(screen.getByRole('table').parentElement?.getAttribute('aria-busy')).toBe('false');
  fireEvent.click(screen.getByRole('button', { name: 'المزيد' }));
  expect(loadMore).toHaveBeenCalledOnce();
});
