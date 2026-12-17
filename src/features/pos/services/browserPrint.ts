import { addPrintPreviewExit } from '@/lib/printPreviewExit';
/** Open a print document without claiming physical printer success.
 * A blocked popup is observable; leave the document available for manual print.
 * Only call with trusted, escaped application print templates.
 */
export function openBrowserPrintDocument(html: string, widthMm = 80): boolean {
  if (typeof window === 'undefined') return false;
  const win = window.open('', '_blank', `width=${Math.min(900, widthMm + 140)},height=700`);
  if (!win) return false;
  win.document.write(html);
  win.document.close();
  addPrintPreviewExit(win);
  win.focus();
  // Report templates already invoke print on load; do not invoke it twice.
  if (!/window\.print\s*\(/.test(html)) {
    const print = () => { if (!win.closed) win.print(); };
    if (win.document.readyState === 'complete') print();
    else win.addEventListener('load', print, { once: true });
  }
  return true;
}
