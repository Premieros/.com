// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { addPrintPreviewExit } from '@/lib/printPreviewExit';

function preview(allowClose: boolean) {
  const doc = document.implementation.createHTMLDocument('Preview');
  doc.documentElement.lang = 'ar';
  doc.body.innerHTML = '<p>Report body</p>';
  const popup = {
    document: doc, closed: false,
    close: vi.fn(() => { popup.closed = allowClose; }),
    location: { replace: vi.fn() },
  };
  return { doc, popup, win: popup as unknown as Window };
}

describe('print preview exit', () => {
  it('adds one localized close button and hides it on printed pages', () => {
    const {doc,popup,win}=preview(true);
    addPrintPreviewExit(win);
    addPrintPreviewExit(win);
    expect(doc.querySelectorAll('button')).toHaveLength(1);
    expect(doc.querySelector('button')?.textContent).toBe('إغلاق المعاينة');
    expect(doc.querySelector('style')?.textContent).toContain('@media print');
    doc.querySelector('button')?.click();
    expect(popup.close).toHaveBeenCalledOnce();
    expect(popup.location.replace).not.toHaveBeenCalled();
    expect(doc.body.textContent).toContain('Report body');
  });
  it('returns to the originating screen if the browser keeps the preview tab open', () => {
    const {doc,popup,win}=preview(false);
    addPrintPreviewExit(win);
    doc.querySelector('button')?.click();
    expect(popup.location.replace).toHaveBeenCalledExactlyOnceWith(window.location.href);
  });
});
