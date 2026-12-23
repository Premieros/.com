// Document scroll is shared by all portaled dialogs. Releasing one dialog
// must not unlock a sibling, nor restore another dialog's "hidden" value.
let depth = 0;
let restore: (() => void) | null = null;

export function acquireDocumentScrollLock(): () => void {
  if (depth === 0) {
    const body = document.body;
    const html = document.documentElement;
    const originalBodyX = body.style.overflowX;
    const originalBodyY = body.style.overflowY;
    const originalHtmlY = html.style.overflowY;
    body.style.overflowX = 'hidden';
    body.style.overflowY = 'hidden';
    html.style.overflowY = 'hidden';
    restore = () => {
      body.style.overflowX = originalBodyX;
      body.style.overflowY = originalBodyY;
      html.style.overflowY = originalHtmlY;
    };
  }
  depth++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    depth--;
    if (depth === 0) {
      restore?.();
      restore = null;
    }
  };
}
