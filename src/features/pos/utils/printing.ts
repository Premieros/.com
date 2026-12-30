import { addPrintPreviewExit } from '@/lib/printPreviewExit';
import type { Language, Settings } from '@/lib/types';
import type { KitchenSendItem } from '../types';
import { escapeHtml } from '@/lib/format';
import { supabase } from '@/api';
import { enqueueCloudReceiptPrint } from '../services/cloudPrint';
import { printAuthorizedDesktopReceipt, printDesktopReceipt, reserveDirectManualReceipt, snapshotTicketId, startDirectManualReceipt, supportsDesktopQueue } from '../services/desktopPrint';
import { isCloudPrintConfiguredForBranch } from '../services/printMode';
import { isPortableDesktop, portableBridge, printPortableDocument, withPortableInvoiceBarcode } from '../services/portablePrint';
import { openBrowserPrintDocument } from '../services/browserPrint';
import {
  buildFixedThermalTemplateHtml,
  buildKitchenFixedTemplate,
  executeSilentPrint,
  executeSilentPrintDetailed,
  safeThermalLogoSrc,
  supportsNativeReceiptHtml,
  getLocalPrinterRoutes,
  groupKitchenItemsByStation,
  isRunningInElectron,
  isSilentPrintEnabled,
  type FixedThermalTemplate,
} from '../services/localPrintAgent';

export const THERMAL_RECEIPT_PRESET_WIDTHS_MM = [58, 80] as const;
export const APPROVED_FIXED_THERMAL_WIDTH_MM = 80 as const;

export interface ReceiptData {
  invoice: string;
  saleId?: string;
  branchName: string;
  items: { name: string; qty: number; price: number; total: number }[];
  subtotal: number;
  discount: number;
  tax: number;
  deliveryFee?: number;
  total: number;
  paid: number;
  change: number;
  date: string;
  customerName: string;
  orderNumber?: string;
  tableName?: string;
  orderTypeLabel?: string;
  guestCount?: number | null;
  operatorName?: string | null;
  payments?: Array<{ method: string; amount: number }>;
  isOpenOrder?: boolean;
  documentTitle?: string;
  hidePaymentSummary?: boolean;
}

type PrintAuthorizationResult = {
  success?: boolean;
  error?: string;
  action?: string;
  print_number?: number;
  is_reprint?: boolean;
};

type ReceiptPrintAuthorization = {
  saleId: string;
  branchId: string;
  approvalRequestId: string | null;
  printNumber?: number;
};

type PendingReceiptPrint = {
  authorization: ReceiptPrintAuthorization;
  plainText: string;
  template: FixedThermalTemplate;
  a4Invoice?: boolean;
};

type ApprovalRow = {
  id: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'consumed';
  expires_at: string;
};

const pendingReceiptPrints = new Map<string, PendingReceiptPrint>();

export class ReceiptPrintApprovalError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ReceiptPrintApprovalError';
    this.code = code;
  }
}

async function authorizeReceiptPrint(receipt: ReceiptData): Promise<ReceiptPrintAuthorization> {
  const invoice = receipt.invoice?.trim();
  if (!invoice) {
    throw new ReceiptPrintApprovalError('INVALID_INVOICE', 'Receipt invoice number is required');
  }

  if (/^#\d+$/.test(invoice) && !receipt.saleId) {
    throw new ReceiptPrintApprovalError('SALE_ID_REQUIRED', 'Branch invoice printing requires the confirmed sale ID');
  }
  const saleQuery = supabase.from('sales').select('id,branch_id').eq('invoice_number', invoice);
  const { data: sale, error: saleError } = await (receipt.saleId
    ? saleQuery.eq('id', receipt.saleId)
    : saleQuery).maybeSingle();

  if (saleError) throw saleError;
  if (!sale?.id) {
    throw new ReceiptPrintApprovalError('SALE_NOT_FOUND', 'Sale was not found for receipt printing');
  }

  const tryAuthorize = async (approvalRequestId: string | null) => {
    const { data, error } = await supabase.rpc('authorize_sale_print', {
      p_sale_id: sale.id,
      p_approval_request_id: approvalRequestId,
    });
    if (error) throw error;
    return (data ?? {}) as PrintAuthorizationResult;
  };

  const initial = await tryAuthorize(null);
  if (initial.success) return { saleId: sale.id, branchId: sale.branch_id, approvalRequestId: null, printNumber: initial.print_number };
  if (initial.error !== 'MANAGER_APPROVAL_REQUIRED') {
    throw new ReceiptPrintApprovalError(initial.error || 'PRINT_NOT_AUTHORIZED', initial.error || 'Receipt print is not authorized');
  }

  const nowIso = new Date().toISOString();
  const { data: existing, error: existingError } = await supabase
    .from('approval_requests')
    .select('id,status,expires_at')
    .eq('action_type', 'reprint')
    .eq('entity_type', 'sale')
    .eq('entity_id', sale.id)
    .in('status', ['pending', 'approved'])
    .gt('expires_at', nowIso)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (existingError) throw existingError;
  const request = existing as ApprovalRow | null;

  if (request?.status === 'approved') {
    const authorized = await tryAuthorize(request.id);
    if (authorized.success) return { saleId: sale.id, branchId: sale.branch_id, approvalRequestId: request.id, printNumber: authorized.print_number };
    throw new ReceiptPrintApprovalError(authorized.error || 'INVALID_APPROVAL', authorized.error || 'Reprint approval is invalid');
  }

  if (request?.status === 'pending') {
    throw new ReceiptPrintApprovalError(
      'REPRINT_APPROVAL_PENDING',
      'Manager approval is pending for this receipt reprint',
    );
  }

  const { data: created, error: createError } = await supabase.rpc('request_manager_approval', {
    p_action_type: 'reprint',
    p_entity_type: 'sale',
    p_entity_id: sale.id,
    p_payload: {
      invoice_number: invoice,
      total: receipt.total,
    },
    p_reason: `Receipt reprint: ${invoice}`,
  });

  if (createError) throw createError;
  const createdResult = (created ?? {}) as { success?: boolean; error?: string };
  if (!createdResult.success) {
    throw new ReceiptPrintApprovalError(
      createdResult.error || 'APPROVAL_REQUEST_FAILED',
      createdResult.error || 'Could not create reprint approval request',
    );
  }

  throw new ReceiptPrintApprovalError(
    'REPRINT_APPROVAL_PENDING',
    'Manager approval request was sent for this receipt reprint',
  );
}

async function recordReceiptPrint(authorization: ReceiptPrintAuthorization): Promise<void> {
  const { data, error } = await supabase.rpc('record_sale_print', {
    p_sale_id: authorization.saleId,
    p_approval_request_id: authorization.approvalRequestId,
  });
  if (error) throw error;
  const result = (data ?? {}) as PrintAuthorizationResult;
  if (!result.success) {
    throw new ReceiptPrintApprovalError(
      result.error || 'PRINT_RECORD_FAILED',
      result.error || 'Receipt print could not be recorded',
    );
  }
}

function newPrintToken(): string {
  return globalThis.crypto?.randomUUID?.() || `print_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function receiptPrintToken(html: string): string | null {
  return html.match(/<meta name="johns-print-auth" content="([^"]+)">/)?.[1] || null;
}

export function customerReceiptWidthMm(settings: Settings): 58 | 80 {
  return Number(settings.customerReceiptWidthOverride ?? settings.receipt_width_mm) === 58 ? 58 : 80;
}

export async function printOpenReceiptLocally(
  receipt: ReceiptData,
  settings: Settings,
  lang: Language,
  isAr: boolean,
  scope?: { branchId: string; orderId: string },
): Promise<{ success: boolean; error?: string }> {
  const width = customerReceiptWidthMm(settings);
  if (isPortableDesktop()) {
    if (!scope?.branchId || !scope.orderId) return {success:false,error:'PRINT_CONTEXT_NOT_AUTHORIZED'};
    const template=buildReceiptFixedTemplate(receipt,settings,lang,isAr);
    const key=await snapshotTicketId(scope.orderId,{...template,meta:template.meta.filter(row=>row.label!=='Date'&&row.label!=='التاريخ')});
    return printPortableDocument({branchId:scope.branchId,station:'cashier',key,html:buildFixedThermalTemplateHtml(template)});
  }
  if (supportsDesktopQueue()) {
    if (!scope?.branchId || !scope.orderId) return { success: false, error: 'PRINT_CONTEXT_NOT_AUTHORIZED' };
    const template = buildReceiptFixedTemplate(receipt, settings, lang, isAr);
    // Date is a preview formatting detail, not an order revision.
    const digestTemplate = { ...template, meta: template.meta.filter(row => row.label !== 'Date' && row.label !== 'التاريخ') };
    const ticketId = await snapshotTicketId(scope.orderId, digestTemplate);
    return printDesktopReceipt({ branchId: scope.branchId, ticketId, html: buildFixedThermalTemplateHtml(template), paperWidthMm: width });
  }
  if (isRunningInElectron()) {
    if (!supportsNativeReceiptHtml()) return { success: false, error: 'NATIVE_PRINT_UPGRADE_REQUIRED' };
    const routes = getLocalPrinterRoutes();
    const printerName = routes.cashier || routes.receipt || '';
    if (!printerName) return { success: false, error: 'CASHIER_PRINTER_NOT_CONFIGURED' };
    return executeSilentPrintDetailed({
      printerName,
      template: buildReceiptFixedTemplate(receipt, settings, lang, isAr),
      paperWidthMm: width,
    });
  }
  const html = await buildReceiptHtml(receipt, settings, lang, isAr, { authorize: false });
  return openPrintWindow(html, width)
    ? { success: true }
    : { success: false, error: 'BROWSER_PRINT_BLOCKED' };
}

function receiptWidthMm(value: unknown): number {
  const configured = Number(value);
  if (!Number.isFinite(configured)) return 80;
  return Math.max(50, Math.min(100, configured));
}

function isCompactThermalWidth(widthMm: number): boolean {
  return widthMm <= THERMAL_RECEIPT_PRESET_WIDTHS_MM[0] + 2;
}

function safeThermalText(value: unknown): string {
  return Array.from(String(value ?? ''))
    .filter((ch) => ch === '\r' || ch === '\n' || ch === '\t' || ch >= ' ')
    .join('')
    .trim();
}

function thermalNumber(value: unknown, maxFractionDigits = 2): string {
  const n = Number(value || 0);
  if (!Number.isFinite(n)) return '0';
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxFractionDigits,
    useGrouping: true,
  }).format(n);
}

function thermalMoney(value: unknown, currency: string): string {
  return `${thermalNumber(value, 2)} ${safeThermalText(currency || 'EGP')}`;
}

function thermalDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return safeThermalText(value);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value || '';
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
}

function thermalPaymentLabel(method: string, isAr: boolean): string {
  const key = String(method || '').toLowerCase();
  const labels: Record<string, [string, string]> = {
    cash: ['نقدي', 'CASH'],
    card: ['بطاقة', 'CARD'],
    transfer: ['تحويل', 'TRANSFER'],
    bank_transfer: ['تحويل بنكي', 'BANK TRANSFER'],
    instapay: ['إنستاباي', 'INSTAPAY'],
    credit: ['آجل', 'CREDIT'],
  };
  const label = labels[key];
  return label ? (isAr ? label[0] : label[1]) : safeThermalText(method).toUpperCase();
}

function thermalCenter(value: unknown, columns: number): string {
  const text = safeThermalText(value);
  if (!text || text.length >= columns) return text;
  return `${' '.repeat(Math.max(0, Math.floor((columns - text.length) / 2)))}${text}`;
}

function thermalColumns(left: unknown, right: unknown, columns: number): string {
  const lhs = safeThermalText(left);
  const rhs = safeThermalText(right);
  if (!rhs) return lhs;
  const gap = columns - lhs.length - rhs.length;
  if (gap < 2) return `${lhs}\r\n${rhs}`;
  return `${lhs}${' '.repeat(gap)}${rhs}`;
}

/** Branch-scoped paper format. Open checks and refund previews are not sales invoices. */
export function isA4SaleInvoice(receipt: ReceiptData, settings: Settings): boolean {
  return settings.customerReceiptLayout === 'a4_invoice' && !receipt.isOpenOrder && !receipt.documentTitle;
}

/** Printable commercial invoice, not a new tax/e-invoicing submission. */
export function buildA4InvoiceHtml(receipt: ReceiptData, settings: Settings, isAr: boolean): string {
  const e = (value: unknown) => escapeHtml(String(value ?? ''));
  const tr = (ar: string, en: string) => isAr ? ar : en;
  const money = (value: number) => e(new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(value)) + ' ' + e(settings.currency || 'EGP');
  const logo = safeThermalLogoSrc(settings.receiptLogoSrc);
  const rows = receipt.items.map((item, i) => `<tr><td class="num">${i + 1}</td><td>${e(item.name)}</td><td class="num">${e(thermalNumber(item.qty, 3))}</td><td class="num">${money(item.price)}</td><td class="num">${money(item.total)}</td></tr>`).join('');
  const totals: [string, number][] = [
    [tr('الإجمالي قبل الخصم والضريبة', 'Subtotal'), receipt.subtotal],
    [tr('الخصم', 'Discount'), receipt.discount],
    [tr('الضريبة', 'Tax'), receipt.tax],
    ...(receipt.deliveryFee ? [[tr('رسوم التوصيل', 'Delivery fee'), receipt.deliveryFee] as [string, number]] : []),
    [tr('إجمالي الفاتورة', 'Invoice total'), receipt.total],
  ];
  if (!receipt.hidePaymentSummary) {
    totals.push([tr('المدفوع', 'Paid'), receipt.paid]);
    if (receipt.change > 0) totals.push([tr('الباقي للعميل', 'Change'), receipt.change]);
    totals.push([tr('المتبقي', 'Balance due'), Math.max(0, receipt.total - receipt.paid)]);
  }
  return `<!doctype html><html lang="${isAr ? 'ar' : 'en'}" dir="${isAr ? 'rtl' : 'ltr'}"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${tr('فاتورة بيع', 'Sales invoice')} — ${e(receipt.invoice)}</title>
  <style>
  @page{size:A4;margin:12mm}*{box-sizing:border-box}body{margin:0;background:#fff;color:#202328;font:13px/1.55 Arial,Tahoma,sans-serif}
  main{max-width:186mm;margin:0 auto;padding:4mm 0}header{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;border-bottom:3px solid #9a5e36;padding-bottom:12px}
  h1{font-size:24px;margin:0;color:#242426}h2{font-size:18px;margin:0 0 4px;color:#9a5e36}p{margin:3px 0;white-space:pre-wrap;overflow-wrap:anywhere}.muted{color:#61656b}
  img{max-width:120px;max-height:64px;object-fit:contain} .meta{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:12px 0}
  .meta div{border:1px solid #dadde0;padding:8px;overflow-wrap:anywhere}.meta strong{display:block;margin-bottom:2px}
  table{border-collapse:collapse;width:100%;table-layout:fixed}thead{display:table-header-group}th,td{padding:7px 6px;border:1px solid #d5d8dc;text-align:start;overflow-wrap:anywhere;vertical-align:top}
  th{background:#eee9e3;color:#282522}tr{break-inside:avoid;page-break-inside:avoid}.num{direction:ltr;text-align:end;font-variant-numeric:tabular-nums}
  .totals{width:min(100%,330px);margin-block-start:14px;margin-inline-start:auto;break-inside:avoid}.totals>div{display:flex;justify-content:space-between;gap:12px;padding:6px 8px;border-bottom:1px solid #d5d8dc}
  .grand{background:#eee9e3;font-weight:bold}.footer{margin-top:12px;border-top:1px solid #d5d8dc;padding:8px;break-inside:avoid}
  @media screen{body{padding:12px}}@media print{main{padding:0}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
  </style></head><body><main>
  <header><div><h2>${e(receipt.branchName)}</h2>${settings.receipt_header ? '<p>'+e(settings.receipt_header)+'</p>' : ''}</div><div><h1>${tr('فاتورة بيع', 'Sales invoice')}</h1><p class="muted">${e(receipt.invoice)}</p></div>${logo ? '<img alt="" src="'+e(logo)+'">' : ''}</header>
  <section class="meta"><div><strong>${tr('العميل', 'Customer')}</strong>${e(receipt.customerName || tr('غير محدد', 'Not specified'))}</div><div><strong>${tr('تاريخ الفاتورة', 'Invoice date')}</strong>${e(thermalDateTime(receipt.date))}</div></section>
  <table><colgroup><col style="width:6%"><col style="width:43%"><col style="width:11%"><col style="width:20%"><col style="width:20%"></colgroup><thead><tr><th>#</th><th>${tr('الصنف', 'Item')}</th><th>${tr('الكمية', 'Qty')}</th><th>${tr('سعر الوحدة', 'Unit price')}</th><th>${tr('الإجمالي', 'Amount')}</th></tr></thead><tbody>${rows}</tbody></table>
  <section class="totals">${totals.map(([label,value])=>`<div class="${label===tr('إجمالي الفاتورة', 'Invoice total')?'grand':''}"><span>${e(label)}</span><strong class="num">${money(value)}</strong></div>`).join('')}</section>
  ${settings.receipt_footer ? '<p class="footer">'+e(settings.receipt_footer)+'</p>' : ''}
  </main></body></html>`;
}

export function buildReceiptFixedTemplate(
  receipt: ReceiptData,
  s: Settings,
  _lang: Language,
  isAr: boolean,
): FixedThermalTemplate {
  const currency = safeThermalText(s.currency || 'EGP');
  const width = customerReceiptWidthMm(s);
  const meta: Array<{ label: string; value: string; emphasis?: boolean }> = [];
  const standardPaidReceipt = !receipt.isOpenOrder && !safeThermalText(receipt.documentTitle) && !isA4SaleInvoice(receipt,s);

  meta.push({
    label: receipt.isOpenOrder ? (isAr ? 'رقم الطلب' : 'Order') : (isAr ? 'رقم الفاتورة' : 'Invoice'),
    value: safeThermalText(receipt.invoice),
    emphasis: true,
  });
  if (standardPaidReceipt && safeThermalText(receipt.orderNumber) &&
      safeThermalText(receipt.orderNumber) !== safeThermalText(receipt.invoice)) {
    meta.push({label:isAr?'رقم الطلب':'Order',value:safeThermalText(receipt.orderNumber),emphasis:true});
  }
  if (standardPaidReceipt && safeThermalText(s.store_phone)) {
    meta.push({label:isAr?'هاتف':'Tel',value:safeThermalText(s.store_phone)});
  }
  meta.push({ label: isAr ? 'التاريخ' : 'Date', value: thermalDateTime(receipt.date) });
  if (receipt.orderTypeLabel) meta.push({ label: isAr ? 'النوع' : 'Type', value: safeThermalText(receipt.orderTypeLabel) });
  if (receipt.tableName) meta.push({ label: isAr ? 'الطاولة' : 'Table', value: safeThermalText(receipt.tableName), emphasis: true });
  if (receipt.guestCount) meta.push({ label: isAr ? 'عدد الأفراد' : 'Guests', value: String(receipt.guestCount) });
  if (receipt.customerName) meta.push({ label: isAr ? 'العميل' : 'Customer', value: safeThermalText(receipt.customerName) });
  if (receipt.operatorName) meta.push({ label: isAr ? 'المستخدم' : 'User', value: safeThermalText(receipt.operatorName) });

  const totals: Array<{ label: string; value: string; emphasis?: boolean }> = [
    { label: isAr ? 'المجموع الفرعي' : 'Subtotal', value: thermalMoney(receipt.subtotal, currency) },
  ];
  if (receipt.discount > 0) totals.push({ label: isAr ? 'الخصم' : 'Discount', value: `-${thermalMoney(receipt.discount, currency)}` });
  if (s.receipt_show_tax !== false && receipt.tax > 0) totals.push({ label: isAr ? 'الضريبة' : 'Tax', value: thermalMoney(receipt.tax, currency) });
  if (receipt.deliveryFee) totals.push({ label: isAr ? 'رسوم التوصيل' : 'Delivery fee', value: thermalMoney(receipt.deliveryFee, currency) });
  totals.push({ label: isAr ? 'الإجمالي' : 'TOTAL', value: thermalMoney(receipt.total, currency), emphasis: true });

  if (!receipt.isOpenOrder && !receipt.hidePaymentSummary) {
    for (const payment of (receipt.payments || []).filter((entry) => safeThermalText(entry.method))) {
      totals.push({ label: thermalPaymentLabel(payment.method, isAr), value: thermalMoney(payment.amount, currency) });
    }
    totals.push({ label: isAr ? 'المدفوع' : 'Paid', value: thermalMoney(receipt.paid, currency) });
    if (receipt.change > 0) totals.push({ label: isAr ? 'الباقي' : 'Change', value: thermalMoney(receipt.change, currency) });
  }

  const configuredFooter = safeThermalText(s.receipt_footer);
  const defaultThanks = isAr ? 'شكراً لزيارتكم' : 'Thank you for visiting';
  const footerLines: string[] = [];
  if (s.store_address) footerLines.push(safeThermalText(s.store_address));
  if (!standardPaidReceipt && s.store_phone) footerLines.push(`${isAr ? 'هاتف' : 'Tel'}: ${safeThermalText(s.store_phone)}`);
  if (configuredFooter && configuredFooter.toLocaleLowerCase() !== defaultThanks.toLocaleLowerCase()) {
    footerLines.push(configuredFooter);
  }
  footerLines.push(defaultThanks);

  return {
    version: 1,
    kind: 'customer',
    customerLayout: s.customerReceiptLayout === 'compact' ? 'compact' : 'standard',
    ...(standardPaidReceipt ? { presentation:'issued_customer_receipt_v2' as const } : {}),
    isAr,
    paperWidthMm: width,
    storeName: safeThermalText(receipt.branchName) || (isAr ? 'إيصال' : 'Receipt'),
    storeSubtitle: '',
    storeLogoSrc: safeThermalLogoSrc(s.receiptLogoSrc),
    title: safeThermalText(receipt.documentTitle) || (receipt.isOpenOrder
      ? (isAr ? 'الحساب المفتوح' : 'OPEN CHECK')
      : (isAr ? 'إيصال العميل' : 'CUSTOMER RECEIPT')),
    subtitle: receipt.isOpenOrder
      ? (isAr ? 'غير مدفوع' : 'NOT PAID')
      : (isAr ? 'نسخة العميل' : 'CUSTOMER COPY'),
    slogan: safeThermalText(s.receipt_header),
    meta,
    itemsHeading: isAr ? 'الأصناف' : 'ITEMS',
    items: receipt.items.map((item) => ({
      qty: thermalNumber(item.qty, 3),
      name: safeThermalText(item.name),
      price: thermalMoney(item.price, currency),
      total: thermalMoney(item.total, currency),
    })),
    totals,
    footerLines,
  };
}

export function buildReceiptThermalText(receipt: ReceiptData, s: Settings, _lang: Language, isAr: boolean): string {
  const currency = safeThermalText(s.currency || 'EGP');
  const width = customerReceiptWidthMm(s);
  const columns = isCompactThermalWidth(width) ? 32 : 42;
  const divider = '-'.repeat(isCompactThermalWidth(width) ? 32 : 42);
  const lines: string[] = [];
  const heading = (value: unknown) => (isAr ? safeThermalText(value) : thermalCenter(value, columns));
  const row = (label: string, value: unknown) => lines.push(`${label}: ${safeThermalText(value)}`);
  const moneyRow = (label: string, value: unknown) => {
    const amount = safeThermalText(value);
    lines.push(isAr ? `${label}: ${amount}` : thermalColumns(label, amount, columns));
  };

  const storeName = safeThermalText(receipt.branchName);
  if (storeName) lines.push(heading(storeName.toUpperCase()));
  lines.push(heading(safeThermalText(receipt.documentTitle) || (receipt.isOpenOrder
    ? (isAr ? 'حساب مبدئي' : 'OPEN CHECK')
    : (isAr ? 'إيصال العميل' : 'CUSTOMER RECEIPT'))));

  lines.push(divider);

  row(receipt.isOpenOrder ? (isAr ? 'الطلب' : 'Order') : (isAr ? 'الفاتورة' : 'Invoice'), receipt.invoice);
  row(isAr ? 'التاريخ' : 'Date', thermalDateTime(receipt.date));
  if (receipt.orderTypeLabel) row(isAr ? 'النوع' : 'Type', receipt.orderTypeLabel);
  if (receipt.orderNumber && receipt.orderNumber !== receipt.invoice) row(isAr ? 'الطلب' : 'Order', receipt.orderNumber);
  if (receipt.tableName) row(isAr ? 'الطاولة' : 'Table', receipt.tableName);
  if (receipt.guestCount) row(isAr ? 'الأفراد' : 'Guests', receipt.guestCount);
  if (receipt.customerName) row(isAr ? 'العميل' : 'Customer', receipt.customerName);
  if (receipt.operatorName) row(isAr ? 'المستخدم' : 'User', receipt.operatorName);

  lines.push(divider);
  lines.push(heading(isAr ? 'الأصناف' : 'ITEMS'));
  lines.push(divider);
  for (const item of receipt.items) {
    lines.push(safeThermalText(item.name));
    const qtyPrice = `${thermalNumber(item.qty, 3)} x ${thermalMoney(item.price, currency)}`;
    const itemTotal = thermalMoney(item.total, currency);
    lines.push(isAr ? `${qtyPrice} = ${itemTotal}` : thermalColumns(qtyPrice, itemTotal, columns));
  }

  lines.push(divider);
  moneyRow(isAr ? 'المجموع الفرعي' : 'SUBTOTAL', thermalMoney(receipt.subtotal, currency));
  if (receipt.discount > 0) moneyRow(isAr ? 'الخصم' : 'DISCOUNT', `-${thermalMoney(receipt.discount, currency)}`);
  if (s.receipt_show_tax !== false && receipt.tax > 0) moneyRow(isAr ? 'الضريبة' : 'TAX', thermalMoney(receipt.tax, currency));
  if (receipt.deliveryFee) moneyRow(isAr ? 'رسوم التوصيل' : 'DELIVERY FEE', thermalMoney(receipt.deliveryFee, currency));
  moneyRow(isAr ? 'الإجمالي' : 'TOTAL', thermalMoney(receipt.total, currency));

  if (!receipt.isOpenOrder && !receipt.hidePaymentSummary) {
    const payments = (receipt.payments || []).filter((payment) => String(payment.method || '').trim());
    if (payments.length > 0) {
      lines.push(divider);
      lines.push(heading(isAr ? 'الدفع' : 'PAYMENT'));
      for (const payment of payments) {
        moneyRow(thermalPaymentLabel(payment.method, isAr), thermalMoney(payment.amount, currency));
      }
    }
    moneyRow(isAr ? 'المدفوع' : 'PAID', thermalMoney(receipt.paid, currency));
    if (receipt.change > 0) moneyRow(isAr ? 'الباقي' : 'CHANGE', thermalMoney(receipt.change, currency));
  }

  lines.push(divider);
  if (s.receipt_footer) lines.push(heading(s.receipt_footer));
  lines.push(heading(isAr ? 'شكراً لزيارتكم' : 'Thank you for visiting'));
  const one = `${lines.join('\r\n')}\r\n\r\n`;
  const copies = Math.max(1, Math.min(5, s.receipt_copies || 1));
  return Array.from({ length: copies }, () => one).join('\r\n\f\r\n');
}

export const EXPLICIT_PRINT_REQUIRED = 'EXPLICIT_PRINT_REQUIRED';
type PosPrintOptions = { allowBrowserPreview?: boolean; stationCode?: string };

export async function sendAuthorizedCustomerReceipt(
  html: string, widthMm: number, { allowBrowserPreview = true }: PosPrintOptions = {},
): Promise<{ success: boolean; error?: string }> {
  const a4Token = receiptPrintToken(html);
  const a4Pending = a4Token ? pendingReceiptPrints.get(a4Token) : null;
  if (a4Pending?.a4Invoice) {
    if (!allowBrowserPreview) return { success: false, error: EXPLICIT_PRINT_REQUIRED };
    return openPrintWindow(html, 210) ? { success: true } : { success: false, error: 'BROWSER_PRINT_BLOCKED' };
  }
  if (isPortableDesktop()) {
    const token=receiptPrintToken(html);
    const pending=token?pendingReceiptPrints.get(token):null;
    if(!token||!pending) return {success:false,error:'PRINT_AUTHORIZATION_EXPIRED'};
    const a=pending.authorization;
    if(!Number.isSafeInteger(a.printNumber)||Number(a.printNumber)<1) return {success:false,error:'PRINT_AUTHORIZATION_NUMBER_REQUIRED'};
    pendingReceiptPrints.delete(token);
    return printPortableDocument({branchId:a.branchId,station:'cashier',key:'receipt:'+a.saleId+':'+a.printNumber,
      saleId:a.saleId,printNumber:Number(a.printNumber),approvalId:a.approvalRequestId,allowManualPreview:allowBrowserPreview,
      html:await withPortableInvoiceBarcode(buildFixedThermalTemplateHtml(pending.template),pending.template.meta[0]?.value||'')});
  }
  if (!isRunningInElectron()) {
    if (!allowBrowserPreview) return { success: false, error: EXPLICIT_PRINT_REQUIRED };
    return openPrintWindow(html, widthMm) ? { success: true } : { success: false, error: 'BROWSER_PRINT_BLOCKED' };
  }
  if (!supportsNativeReceiptHtml()) return { success: false, error: 'NATIVE_PRINT_UPGRADE_REQUIRED' };

  const token = receiptPrintToken(html);
  const pending = token ? pendingReceiptPrints.get(token) : null;
  if (!token || !pending) return { success: false, error: 'PRINT_AUTHORIZATION_EXPIRED' };
  if (supportsDesktopQueue()) {
    const authorization = pending.authorization;
    const printNumber = authorization.printNumber;
    if (!Number.isSafeInteger(printNumber) || Number(printNumber) < 1) {
      return { success: false, error: 'PRINT_AUTHORIZATION_NUMBER_REQUIRED' };
    }
    pendingReceiptPrints.delete(token);
    const request = {
      branchId: authorization.branchId, saleId: authorization.saleId,
      printNumber: Number(printNumber), approvalRequestId: authorization.approvalRequestId,
    };
    const native = await printAuthorizedDesktopReceipt({
      ...request, html: buildFixedThermalTemplateHtml(pending.template), paperWidthMm: widthMm,
    });
    if (!native.manualEligible) return native;
    if (!allowBrowserPreview) return { success: false, error: EXPLICIT_PRINT_REQUIRED };
    const printWindow = window.open('about:blank','_blank');
    if (!printWindow) return {success:false,error:'BROWSER_PRINT_BLOCKED'};
    try {
      const manual = await reserveDirectManualReceipt({...request,template:pending.template,text:pending.plainText});
      if (!manual.success || !manual.ticketId || !manual.payload?.template) {
        printWindow.close();
        return {success:false,error:manual.error || 'MANUAL_PRINT_RESERVE_UNCONFIRMED'};
      }
      if (printWindow.closed) return {success:false,error:'MANUAL_PRINT_RESUME_FROM_HISTORY'};
      printWindow.document.open();
      printWindow.document.write(buildFixedThermalTemplateHtml(manual.payload.template));
      printWindow.document.close();
      addPrintPreviewExit(printWindow);
      printWindow.document.title = 'Premier — ' + (manual.printerName || 'Cashier');
      if (printWindow.closed) return {success:false,error:'MANUAL_PRINT_RESUME_FROM_HISTORY'};
      const started = await startDirectManualReceipt(request.branchId,manual.ticketId);
      if (!started.success || printWindow.closed) {
        printWindow.close();
        return {success:false,error:'MANUAL_PRINT_START_UNCONFIRMED'};
      }
      printWindow.focus();
      printWindow.print();
      return {success:true};
    } catch {
      printWindow.close();
      return {success:false,error:'MANUAL_PRINT_START_UNCONFIRMED'};
    }
  }
  const routes = getLocalPrinterRoutes();
  const printerName = routes.cashier || routes.receipt || '';
  if (!printerName) return { success: false, error: 'CASHIER_PRINTER_NOT_CONFIGURED' };
  // Consume once before submitting; refusal or uncertainty must not retry or open a dialog.
  pendingReceiptPrints.delete(token);
  const result = await executeSilentPrintDetailed({ printerName, template: pending.template });
  if (!result.success) return result;
  try {
    await recordReceiptPrint(pending.authorization);
    return { success: true };
  } catch (error) {
    console.error('[receipt-print] print submitted but audit record failed', error);
    return { success: false, error: 'PRINT_SUBMITTED_RECORD_FAILED' };
  }
}

export function openPrintWindow(html: string, widthMm: number): boolean {
  const token = receiptPrintToken(html);
  const pending = token ? pendingReceiptPrints.get(token) ?? null : null;
  if (token) pendingReceiptPrints.delete(token);

  if (!pending) {
    // Do not release an expired or already-used authorized receipt token.
    if (token) return false;
    return openBrowserPrintDocument(html, widthMm);
  }

  if (!pending.a4Invoice && isCloudPrintConfiguredForBranch(pending.authorization.branchId) && !isRunningInElectron()) {
    void (async () => {
      try {
        const cloud = await enqueueCloudReceiptPrint({
          saleId: pending.authorization.saleId,
          approvalRequestId: pending.authorization.approvalRequestId,
          payload: { text: pending.plainText, template: pending.template, paperWidthMm: widthMm, copies: 1 },
          idempotencyKey: token ? `receipt-ui:${token}` : undefined,
        });
        if (!cloud.accepted) console.warn('[receipt-print] queue not accepted; check queue before retry', cloud.error);
      } catch (error) {
        // Outcome may be ambiguous; do not automatically print a second copy.
        console.error('[receipt-print] queue outcome unknown', error);
      }
    })();
    return true;
  }

  const win = window.open('', '_blank', `width=${(pending.a4Invoice ? 900 : Math.min(500, widthMm + 140))},height=600`);
  if (!win) return false;

  win.document.write(html);
  win.document.close();
  addPrintPreviewExit(win);

  if (!pending) return true;

  const runReceiptPrint = async () => {
    if (win.closed) return;
    try {
      const routes = getLocalPrinterRoutes();
      const printerName = routes.cashier || routes.receipt || '';
      let accepted = false;
      if (!pending.a4Invoice && isCloudPrintConfiguredForBranch(pending.authorization.branchId) && printerName && isSilentPrintEnabled()) {
        accepted = await executeSilentPrint({
          printerName,
          html,
          template: pending.template,
          paperWidthMm: widthMm,
        });
      }

      if (accepted) {
        await recordReceiptPrint(pending.authorization);
        if (!win.closed) win.close();
        return;
      }

      // Browser print is an execution attempt, not proof of paper output.
      // Record it for existing print-once/reprint control, even if the user cancels.
      // Do not retry silently after a submitted print request.
      win.focus();
      win.print();
      await recordReceiptPrint(pending.authorization);
    } catch (error) {
      console.error('[receipt-print] confirmed print record failed', error);
      if (!win.closed) {
        const message = error instanceof Error ? error.message : 'Receipt print could not be confirmed';
        win.document.body.innerHTML = `<pre style="white-space:pre-wrap;padding:20px;font-family:sans-serif">${escapeHtml(message)}</pre>`;
        addPrintPreviewExit(win);
      }
    }
  };

  if (win.document.readyState === 'complete') {
    window.setTimeout(() => void runReceiptPrint(), 0);
  } else {
    win.addEventListener('load', () => void runReceiptPrint(), { once: true });
  }
  return true;
}

export async function enqueueAutomaticReceiptPrint(params: {
  saleId: string;
  branchId?: string | null;
  receipt: ReceiptData;
  settings: Settings;
  lang: Language;
  isAr: boolean;
}): Promise<{ accepted: boolean; jobId?: string; error?: string }> {
  const saleId = params.saleId?.trim();
  if (!saleId) return { accepted: false, error: 'SALE_ID_REQUIRED' };

  // A4 invoices are deliberately printed only on explicit user action.
  if (isA4SaleInvoice(params.receipt, params.settings)) return { accepted: false, error: EXPLICIT_PRINT_REQUIRED };
  const cloudConfigured = isCloudPrintConfiguredForBranch(params.branchId);
  const portable = Boolean(portableBridge());
  const desktop = portable || isRunningInElectron();
  // Without a silent route, keep the original receipt available for an
  // explicit print. Do not authorize or open a browser dialog during payment.
  if (!desktop && !cloudConfigured) return { accepted: false, error: EXPLICIT_PRINT_REQUIRED };

  if (portable || supportsDesktopQueue() || !cloudConfigured) {
    const html = await buildReceiptHtml(params.receipt, params.settings, params.lang, params.isAr);
    const result = await sendAuthorizedCustomerReceipt(html, customerReceiptWidthMm(params.settings), { allowBrowserPreview: false });
    return { accepted: result.success, error: result.error };
  }
  return enqueueCloudReceiptPrint({
    saleId,
    approvalRequestId: null,
    payload: {
      text: buildReceiptThermalText(params.receipt, params.settings, params.lang, params.isAr),
      template: buildReceiptFixedTemplate(params.receipt, params.settings, params.lang, params.isAr),
      paperWidthMm: customerReceiptWidthMm(params.settings),
      copies: 1,
    },
    idempotencyKey: `receipt:auto:${saleId}:1`,
  });
}

export async function buildReceiptHtml(
  receipt: ReceiptData,
  s: Settings,
  lang: Language,
  isAr: boolean,
  options?: { authorize?: boolean },
): Promise<string> {
  let printToken: string | null = null;
  const template = buildReceiptFixedTemplate(receipt, s, lang, isAr);
  const a4Invoice = isA4SaleInvoice(receipt, s);

  if (options?.authorize !== false) {
    const authorization = await authorizeReceiptPrint(receipt);
    printToken = newPrintToken();
    pendingReceiptPrints.set(printToken, {
      authorization,
      plainText: buildReceiptThermalText(receipt, s, lang, isAr),
      template,
      a4Invoice,
    });
    const tokenToDelete = printToken;
    window.setTimeout(() => pendingReceiptPrints.delete(tokenToDelete), 60_000);
  }

  let html = a4Invoice ? buildA4InvoiceHtml(receipt, s, isAr) : buildFixedThermalTemplateHtml(template);
  if (printToken) {
    const authMeta = `<meta name="johns-print-auth" content="${escapeHtml(printToken)}">`;
    html = html.replace('<head>', `<head>\n${authMeta}`);
  }
  return html;
}
export async function printPosKitchenTicket(
  params: Parameters<typeof buildKitchenTicketHtml>[0],
  sentPrepItems?: KitchenSendItem[],
  { allowBrowserPreview = true, stationCode }: PosPrintOptions = {},
): Promise<{ success: boolean; error?: string }> {
  const native = isRunningInElectron();
  if (!native && !allowBrowserPreview) return { success: false, error: EXPLICIT_PRINT_REQUIRED };
  if (native && !supportsNativeReceiptHtml()) return { success: false, error: 'NATIVE_PRINT_UPGRADE_REQUIRED' };

  // Never infer a station from an unsent cart or print retail items. The only
  // source of station membership here is the already-confirmed kitchen send.
  const prep = sentPrepItems?.filter((item) => {
    const station = item.station_code?.trim();
    return station && station.toLowerCase() !== 'cashier';
  }) ?? [];
  if (!prep.length) return { success: false, error: 'KITCHEN_STATION_ASSIGNMENT_REQUIRED' };
  const groups = Object.entries(groupKitchenItemsByStation(prep));
  if (!groups.length) return { success: false, error: 'KITCHEN_STATION_ASSIGNMENT_REQUIRED' };
  if (!native) {
    if (!stationCode && groups.length !== 1) return { success: false, error: 'KITCHEN_STATION_SELECTION_REQUIRED' };
    const selected = stationCode ? groups.find(([station]) => station === stationCode) : groups[0];
    if (!selected) return { success: false, error: 'KITCHEN_STATION_ASSIGNMENT_REQUIRED' };
    const template = buildKitchenFixedTemplate(selected[0], selected[1], {
      isAr: params.isAr, branchName: params.branchName, orderNumber: params.orderNumber, tableName: params.tableName,
      orderType: params.orderTypeLabel, guestCount: params.guestCount, orderNote: params.orderNote,
      kitchenDesign: { width: params.s.kitchenReceiptWidthOverride, heading: params.s.kitchenReceiptHeading },
    }, receiptWidthMm(params.s.receipt_width_mm || 80));
    // A browser dialog deliberately targets only one selected station; the operator chooses the printer.
    // Never expose the cart, an inferred station, or the legacy fixed template brand.
    const html = buildFixedThermalTemplateHtml(template);
    return openBrowserPrintDocument(html, template.paperWidthMm)
      ? { success: true }
      : { success: false, error: 'BROWSER_PRINT_BLOCKED' };
  }
  const routes = getLocalPrinterRoutes();
  const missing = groups.find(([station]) => !routes[station]?.trim());
  if (missing) return { success: false, error: `PRINTER_ROUTE_MISSING:${missing[0]}` };

  for (const [station, items] of groups) {
    const template = buildKitchenFixedTemplate(station, items, {
      isAr: params.isAr, branchName: params.branchName, orderNumber: params.orderNumber, tableName: params.tableName,
      orderType: params.orderTypeLabel, guestCount: params.guestCount, orderNote: params.orderNote,
      kitchenDesign: { width: params.s.kitchenReceiptWidthOverride, heading: params.s.kitchenReceiptHeading },
    });
    const result = await executeSilentPrintDetailed({
      printerName: routes[station], template, paperWidthMm: template.paperWidthMm,
    });
    // The physical outcome may be unknown. Stop; never retry or open a dialog.
    if (!result.success) return result;
  }
  return { success: true };
}

export function buildKitchenTicketHtml(params: {
  branchName?: string;
  orderNumber: string | null;
  tableName: string | null;
  orderTypeLabel: string;
  guestCount: number | null;
  items: { name: string; qty: number; unit_name?: string | null; note?: string | null }[];
  orderNote?: string | null;
  s: Settings;
  isAr: boolean;
}): string {
  const { kitchenReceiptHeading, kitchenReceiptWidthOverride } = params.s;
  if (kitchenReceiptHeading || kitchenReceiptWidthOverride) {
    const ctx = {
      isAr: params.isAr, branchName: params.branchName, orderNumber: params.orderNumber, tableName: params.tableName,
      guestCount: params.guestCount, orderType: params.orderTypeLabel, orderNote: params.orderNote,
      kitchenDesign: { width: kitchenReceiptWidthOverride, heading: kitchenReceiptHeading },
    };
    const items = params.items.map((item, index) => ({
      send_id: String(index), order_item_id: String(index), product_id: null, product_name:
        item.unit_name && item.unit_name !== 'piece' ? `${item.name} (${item.unit_name})` : item.name,
      unit_name: item.unit_name || null, quantity: item.qty, notes: item.note || null,
      unit_price: 0, discount_amount: 0, bonus_quantity: 0, total: 0,
    }));
    return buildFixedThermalTemplateHtml(buildKitchenFixedTemplate('', items, ctx));
  }
  const width = receiptWidthMm(params.s.receipt_width_mm || 80);
  const compact = isCompactThermalWidth(width);
  const sidePaddingMm = compact ? 2 : 3;
  const bodyFontPx = compact ? 15 : 17;
  const headerFontPx = compact ? 19 : 22;
  const metaFontPx = compact ? 14 : 16;
  const itemFontPx = compact ? 19 : 22;
  const qtyFontPx = compact ? 20 : 24;
  const { orderNumber, tableName, orderTypeLabel, guestCount, items, orderNote, isAr } = params;
  const now = new Date().toLocaleString(isAr ? 'ar-EG' : 'en-US');
  const metaRows = 2 + (orderNumber ? 1 : 0) + (tableName ? 1 : 0) + (guestCount ? 1 : 0);
  const estimateLines = (value: unknown, wrapAt: number) => {
    const normalized = String(value || '').trim();
    if (!normalized) return 0;
    return normalized.split(/\r?\n/).reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / wrapAt)), 0);
  };
  const estimatedItemMm = items.reduce((sum, item) => {
    const wrapAt = compact ? 16 : 24;
    const nameLines = Math.max(1, estimateLines(item.name, wrapAt));
    const noteLines = estimateLines(item.note, compact ? 20 : 28);
    return sum + 7.5 + (nameLines * 4.8) + (noteLines * 4.2);
  }, 0);
  const orderNoteLines = estimateLines(orderNote, compact ? 22 : 30);
  const pageHeightMm = Math.max(45, Math.ceil(25 + (metaRows * 5) + (orderNoteLines * 4.2) + estimatedItemMm + 9));
  const rows = items
    .map((i) => `<section class="item-row"><div class="item-line"><strong class="qty-badge">${escapeHtml(i.qty)}×</strong><div class="item-name">${escapeHtml(i.name)}${i.unit_name && i.unit_name !== 'piece' ? ` <span class="unit">(${escapeHtml(i.unit_name)})</span>` : ''}</div></div><div class="qty-caption">${isAr ? 'الكمية' : 'Qty'}: <strong>${escapeHtml(i.qty)}</strong></div>${i.note ? `<div class="item-note"><strong>${isAr ? 'ملاحظة' : 'Note'}:</strong> ${escapeHtml(i.note)}</div>` : ''}</section>`)
    .join('');

  return `<!DOCTYPE html>
    <html lang="${isAr ? 'ar' : 'en'}" dir="${isAr ? 'rtl' : 'ltr'}">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>${isAr ? 'تذكرة المطبخ' : 'Kitchen Ticket'}</title>
      <style>
        :root { color-scheme: light only; }
        * { box-sizing: border-box; }
        html, body {
          margin: 0;
          padding: 0;
          width: ${width}mm;
          min-width: ${width}mm;
          max-width: ${width}mm;
          min-height: 0;
          height: auto;
          background: #fff;
          color: #000;
          font-family: Tahoma, Arial, "Segoe UI", sans-serif;
          font-size: ${bodyFontPx}px;
          line-height: 1.35;
          font-weight: 600;
          -webkit-print-color-adjust: exact;
          print-color-adjust: exact;
        }
        body { overflow: visible; }
        .ticket {
          width: ${width}mm;
          padding: 2.5mm ${sidePaddingMm}mm 3mm;
          background: #fff;
          color: #000;
          border: .45mm solid #000;
        }
        .center { text-align: center; }
        .header {
          font-size: ${headerFontPx}px;
          line-height: 1.2;
          font-weight: 900;
          margin-bottom: 1.5mm;
          overflow-wrap: anywhere;
        }
        .ticket-title {
          font-size: ${metaFontPx}px;
          font-weight: 900;
          margin-bottom: 1mm;
        }
        .divider {
          width: 100%;
          margin: 2mm 0;
          border: 0;
          border-top: .45mm solid #000;
        }
        .meta-row {
          display: block;
          margin: 1mm 0;
          font-size: ${metaFontPx}px;
          font-weight: 700;
          overflow-wrap: anywhere;
        }
        .item-row {
          padding: 2.2mm 0;
          border-bottom: .35mm dashed #000;
          break-inside: avoid;
          page-break-inside: avoid;
        }
        .item-row:last-child { border-bottom: 0; }
        .item-line {
          display: grid;
          grid-template-columns: auto minmax(0, 1fr);
          gap: 2.5mm;
          align-items: center;
        }
        .qty-badge {
          min-width: 12mm;
          padding: 1mm 1.5mm;
          border: .4mm solid #000;
          text-align: center;
          direction: ltr;
          unicode-bidi: isolate;
          font-size: ${qtyFontPx}px;
          line-height: 1;
          font-weight: 900;
        }
        .item-name {
          font-size: ${itemFontPx}px;
          line-height: 1.2;
          font-weight: 900;
          overflow-wrap: anywhere;
        }
        .unit { font-size: .72em; font-weight: 700; }
        .item-note { margin-top: 1.2mm; padding: 1.2mm 1.5mm; border: .3mm solid #000; font-size: ${metaFontPx}px; line-height: 1.35; font-weight: 800; white-space: pre-wrap; overflow-wrap: anywhere; }
        .order-note { margin: 1.5mm 0; padding: 1.5mm; border: .4mm solid #000; font-size: ${metaFontPx}px; line-height: 1.35; font-weight: 900; white-space: pre-wrap; overflow-wrap: anywhere; }
        .qty-caption {
          margin-top: 1.2mm;
          font-size: ${metaFontPx}px;
          font-weight: 800;
        }
        .qty-caption strong {
          direction: ltr;
          unicode-bidi: isolate;
          font-size: 1.15em;
          font-weight: 900;
        }
        .footer {
          margin-top: 2mm;
          text-align: center;
          font-size: ${metaFontPx}px;
          font-weight: 800;
        }
        @page {
          size: ${width}mm ${pageHeightMm}mm;
          margin: 0;
        }
        @media print {
          html,
          body {
            width: ${width}mm !important;
            min-width: ${width}mm !important;
            max-width: ${width}mm !important;
            min-height: 0 !important;
            height: auto !important;
            margin: 0 !important;
            padding: 0 !important;
            background: #fff !important;
            color: #000 !important;
          }
          .ticket {
            width: ${width}mm !important;
            margin: 0 !important;
            box-shadow: none !important;
          }
        }
      </style>
    </head>
    <body>
      <main class="ticket">
        <div class="center header">${escapeHtml(safeThermalText(params.branchName) || 'Premier')}</div>
        <div class="center ticket-title">${isAr ? 'تذكرة المطبخ' : 'Kitchen Ticket'}</div>
        <div class="divider"></div>
        <div class="meta-row">${isAr ? 'التاريخ' : 'Date'}: ${escapeHtml(now)}</div>
        <div class="meta-row">${isAr ? 'النوع' : 'Type'}: ${escapeHtml(orderTypeLabel)}</div>
        ${orderNumber ? `<div class="meta-row">${isAr ? 'الطلب' : 'Order'}: ${escapeHtml(orderNumber)}</div>` : ''}
        ${tableName ? `<div class="meta-row">${isAr ? 'طاولة' : 'Table'}: ${escapeHtml(tableName)}</div>` : ''}
        ${guestCount ? `<div class="meta-row">${isAr ? 'الضيوف' : 'Guests'}: ${guestCount}</div>` : ''}
        ${orderNote ? `<div class="order-note"><strong>${isAr ? 'ملاحظات الطلب' : 'Order notes'}:</strong> ${escapeHtml(orderNote)}</div>` : ''}
        <div class="divider"></div>
        ${rows}
        <div class="divider"></div>
        <div class="footer">${isAr ? 'شكراً' : 'Thank you'}</div>
      </main>
    </body>
    <script>window.onload = function() { window.print(); setTimeout(function() { window.close(); }, 500); }</script>
    </html>`;
}
