import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PageHeader } from '@/components/PageHeader';
import { WorkspaceScrollRow, WorkspaceTitleTarget, WorkspaceToolbarTarget } from '@/components/WorkspaceToolbar';

vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'ar' }) }));

it('places the current page title and actions in the shared header', () => {
  const toolbar = document.createElement('div');
  const title = document.createElement('div');
  const action = vi.fn();
  const view = render(<WorkspaceToolbarTarget.Provider value={toolbar}>
    <WorkspaceTitleTarget.Provider value={title}>
      <PageHeader title="المطبخ" subtitle="الطلبات" actions={<button onClick={action}>تحديث</button>} />
    </WorkspaceTitleTarget.Provider>
  </WorkspaceToolbarTarget.Provider>);
  const heading = within(title).getByRole('heading', { name: 'المطبخ', level: 1 });
  expect(heading).toHaveClass('workspace-heading');
  expect(heading).toHaveAttribute('title', 'المطبخ');
  expect(view.getByTestId('page-description')).toHaveClass('sr-only');
  fireEvent.click(within(toolbar).getByRole('button', { name: 'تحديث' }));
  expect(action).toHaveBeenCalledOnce();
  view.unmount();
  expect(title).toBeEmptyDOMElement();
  expect(toolbar).toBeEmptyDOMElement();
});

it('shows both overflow arrows and scrolls toward the logical RTL end', () => {
  render(<WorkspaceScrollRow><span>المخزون</span></WorkspaceScrollRow>);
  const viewport = screen.getByText('المخزون').parentElement!.parentElement!;
  Object.defineProperties(viewport, {
    clientWidth: { value: 200 },
    scrollWidth: { value: 500 },
    scrollBy: { value: vi.fn() },
  });
  fireEvent.scroll(viewport);
  expect(screen.getByRole('button', { name: 'تمرير نحو البداية' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'تمرير نحو النهاية' }));
  expect(viewport.scrollBy).toHaveBeenCalledWith(expect.objectContaining({ left: -160 }));
  viewport.scrollLeft = -300;
  fireEvent.scroll(viewport);
  expect(screen.getByRole('button', { name: 'تمرير نحو النهاية' })).toBeDisabled();
});
