/** Give standalone report and receipt tabs an exit without relying on browser navigation.
 * Never changes the source page. If the browser won't close the script-opened tab,
 * return that tab to the originating screen on the same origin. */
export function addPrintPreviewExit(preview: Window): void {
  if (preview.closed) return;
  const doc = preview.document;
  const styleId = 'premier-print-preview-exit-style';
  const toolbarId = 'premier-print-preview-exit';
  if (!doc.body || doc.getElementById(toolbarId)) return;
  const returnTo = window.location.href;
  const arabic = (doc.documentElement.lang || document.documentElement.lang).toLowerCase().startsWith('ar')
    || doc.documentElement.dir === 'rtl';
  if (!doc.getElementById(styleId)) {
    const style = doc.createElement('style');
    style.id = styleId;
    style.textContent = `
      #premier-print-preview-exit { position: sticky; top: 0; z-index: 1000; box-sizing: border-box;
        padding: calc(8px + env(safe-area-inset-top, 0px)) 10px 8px; background: #fff;
        border-bottom: 1px solid #d6dce4; text-align: center; }
      #premier-print-preview-exit button { min-height: 44px; min-width: 110px; border-radius: 8px;
        border: 1px solid #6b7785; background: #fff; color: #0f172a; padding: 6px 12px;
        font: 600 16px system-ui, sans-serif; cursor: pointer; }
      @media print { #premier-print-preview-exit { display: none !important; } }
    `;
    doc.head.append(style);
  }
  const toolbar = doc.createElement('div');
  toolbar.id = toolbarId;
  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = arabic ? 'إغلاق المعاينة' : 'Close preview';
  button.onclick = () => {
    preview.close();
    if (!preview.closed) preview.location.replace(returnTo);
  };
  toolbar.append(button);
  doc.body.prepend(toolbar);
}
