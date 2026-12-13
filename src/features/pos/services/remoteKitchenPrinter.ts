import { buildFixedThermalTemplateHtml, type FixedThermalTemplate, type SilentPrintResult } from './localPrintAgent';

const definiteRejection = /^(?:PRINTER_NOT_FOUND(?::|$)|PRINTER_NAME_REQUIRED$|INVALID_PRINT_REQUEST$|UNTRUSTED_PRINT_SOURCE$|PRINT_CONTENT_TOO_LARGE$|NO_CONTENT_TO_PRINT$|PRINT_QUEUE_FULL$)/;

/** Only the logged-in Premier branch agent can reach this path. F2 still
 * validates the top-level origin, exact installed name and isolated print HTML.
 * A queued kitchen job MUST NOT reach both the legacy service and F2.
 */
export async function tryNativeKitchenPrint(options: {
  printerName: string;
  template: FixedThermalTemplate;
  copies: number;
  paperWidthMm: number;
}): Promise<SilentPrintResult | undefined> {
  const electron = typeof window === 'undefined' ? undefined : window.electronAPI;
  if (!electron?.isElectron || !('supportsReceiptHtml' in electron)
    || electron.supportsReceiptHtml !== true || options.template.kind !== 'kitchen') return undefined;
  try {
    const reply = await electron.printSilent({
      html: buildFixedThermalTemplateHtml(options.template),
      printerName: options.printerName,
      copies: options.copies,
      paperWidthMm: options.paperWidthMm,
    });
    if (reply?.success) return { success: true };
    const error = reply?.error?.trim() || '';
    return { success: false, error: definiteRejection.test(error) ? error : 'PRINT_OUTCOME_UNKNOWN' };
  } catch {
    return { success: false, error: 'PRINT_OUTCOME_UNKNOWN' };
  }
}
