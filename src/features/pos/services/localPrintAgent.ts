import type { KitchenSendItem } from '../types';

export const PRINT_AGENT_URL = 'http://127.0.0.1:17654';
const PRINT_TIMEOUT_MS = 1800;
const TEMPLATE_PRINT_TIMEOUT_MS = 12_000;
const STORAGE_ROUTING_KEY = 'johns_pos_printer_routes';
const STORAGE_DRAWER_KICK_KEY = 'johns_pos_auto_drawer_kick';
const STORAGE_SILENT_PRINT_KEY = 'johns_pos_silent_print_enabled';

export interface PrinterRouteConfig {
  [stationCode: string]: string;
}

export interface KitchenPrintDesign {
  width?: 58 | 80 | null;
  heading?: string | null;
}

export interface LocalKitchenPrintContext {
  branchName?: string | null;
  kitchenDesign?: KitchenPrintDesign;
  orderNote?: string | null;
  orderNumber?: string | null;
  tableName?: string | null;
  orderType?: string | null;
  guestCount?: number | null;
  isAr: boolean;
}

export interface DetectedPrinter {
  name: string;
  displayName?: string;
  isDefault?: boolean;
  status?: number;
}

export interface SilentPrintResult {
  success: boolean;
  error?: string;
}

export interface FixedThermalTemplateItem {
  qty: string;
  name: string;
  price?: string;
  total?: string;
  modifiers?: string[];
  notes?: string;
}

export interface FixedThermalTemplateRow {
  label: string;
  value: string;
  emphasis?: boolean;
}

export interface FixedThermalTemplate {
  version: 1;
  kind: 'customer' | 'kitchen';
  customerLayout?: 'standard' | 'compact';
  // Optional versioned presentation marker; older queued templates keep their layout.
  presentation?: 'issued_customer_receipt_v2';
  isAr: boolean;
  paperWidthMm: number;
  storeName: string;
  storeSubtitle: string;
  storeLogoSrc?: string;
  title: string;
  subtitle?: string;
  slogan?: string;
  branchName?: string;
  station?: string;
  meta: FixedThermalTemplateRow[];
  itemsHeading: string;
  items: FixedThermalTemplateItem[];
  totals?: FixedThermalTemplateRow[];
  footerLines?: string[];
}

declare global {
  interface Window {
    electronAPI?: {
      isElectron: boolean;
      supportsReceiptHtml?: boolean;
      supportsPrintQueue?: boolean;
      startPrintQueue?: (input: { branchId: string; accessToken: string }) => Promise<{ success: boolean; error?: string }>;
      stopPrintQueue?: () => Promise<{ success: boolean; error?: string }>;
      getPrintQueueStatus?: () => Promise<{ active: boolean; branchId: string | null; deviceId: string; lastError?: string } | null>;
      getPrinters: () => Promise<Array<{ name: string; displayName?: string; isDefault?: boolean; status?: number }>>;
      printStationTest?: (input: { branchId: string; station: 'cashier' | 'kitchen' | 'bar'; printerName: string; paperWidthMm: number; text: string; testId: string }) => Promise<{ success: boolean; state?: 'accepted' | 'failed' | 'unknown'; error?: string; duplicate?: boolean }>;
      printSilent: (options: { html?: string; text?: string; printerName?: string; copies?: number; paperWidthMm?: number; branchId?: string; station?: 'cashier' | 'kitchen' | 'bar'; ticketId?: string }) => Promise<{ success: boolean; error?: string; state?: 'accepted' | 'failed' | 'unknown'; duplicate?: boolean }>;
      kickDrawer: (printerName?: string) => Promise<{ success: boolean; error?: string }>;
      getSystemInfo: () => Promise<{ isElectron: boolean; platform: string; hostname: string }>;
    };
  }
}

function safeText(value: unknown): string {
  return Array.from(String(value ?? ''))
    .filter((ch) => ch === '\n' || ch === '\r' || ch === '\t' || ch >= ' ')
    .join('')
    .trim();
}

function escapeTemplateHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export const MAX_THERMAL_LOGO_LENGTH = 96 * 1024;
export function safeThermalLogoSrc(value: unknown): string {
  const src = typeof value === 'string' ? value.trim() : '';
  return src.length <= MAX_THERMAL_LOGO_LENGTH
    && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/i.test(src) ? src : '';
}

export function supportsNativeReceiptHtml(): boolean {
  return typeof window !== 'undefined' && isRunningInElectron()
    && window.electronAPI?.supportsReceiptHtml === true;
}

export function buildFixedThermalTemplateHtml(template: FixedThermalTemplate): string {
  const ar = Boolean(template.isAr);
  const kitchen = template.kind === 'kitchen';
  const compactCustomer = !kitchen && template.customerLayout === 'compact';
  // Only issued customer receipts adopt this layout; unpaid checks, custom
  // documents and prep tickets keep their existing presentation.
  const paidCustomer = !kitchen && template.presentation === 'issued_customer_receipt_v2';
  const dir = ar ? 'rtl' : 'ltr';
  const e = escapeTemplateHtml;
  const meta = Array.isArray(template.meta) ? template.meta : [];
  const items = Array.isArray(template.items) ? template.items : [];
  const totals = Array.isArray(template.totals) ? template.totals : [];
  const footerLines = Array.isArray(template.footerLines) ? template.footerLines : [];
  const identityRow = paidCustomer
    ? meta.find(row => row.label === (ar ? 'رقم الطلب' : 'Order')) ?? meta[0]
    : undefined;
  // This label is emitted exclusively for configured contact by the template builder.
  const contactRow = paidCustomer ? meta.find(row => row.label === (ar ? 'هاتف' : 'Tel')) : undefined;
  const printableMeta = meta.filter(row => row !== identityRow && row !== contactRow);

  const metaRows = printableMeta.map((row) => `
    <div class="meta-row ${row.emphasis ? 'emphasis' : ''}">
      <div class="meta-label">${e(row.label)}:</div>
      <div class="meta-value">${e(row.value)}</div>
    </div>`).join('');

  const stationBlock = kitchen && template.station
    ? `<div class="station-card"><div class="station-label">${ar ? 'المحطة' : 'STATION'}</div><div class="station-name">${e(template.station)}</div></div>`
    : '';

  const customerItems = items.map((item) => `
    <div class="item-row customer-item">
      <div class="qty"><span class="item-field-label">${ar ? 'الكمية' : 'Qty'}</span><bdi dir="ltr">${e(item.qty)}</bdi></div>
      <div class="item-name">${e(item.name)}</div>
      <div class="unit-price"><span class="item-field-label">${ar ? 'السعر' : 'Unit'}</span><bdi dir="ltr">${e(item.price || '')}</bdi></div>
      <div class="line-total"><span class="item-field-label">${ar ? 'القيمة' : 'Total'}</span><bdi dir="ltr">${e(item.total || item.price || '')}</bdi></div>
    </div>`).join('');

  const kitchenItems = items.map((item) => {
    const modifiers = (item.modifiers || [])
      .map((modifier) => `<div class="modifier">+ ${e(modifier)}</div>`)
      .join('');
    const note = item.notes
      ? `<div class="note">${ar ? 'ملاحظة' : 'Note'}: ${e(item.notes)}</div>`
      : '';
    return `
      <div class="kitchen-item">
        <div class="kitchen-main"><span class="qty-badge">${e(item.qty)}×</span><span class="item-name">${e(item.name)}</span></div>
        ${modifiers}
        ${note}
      </div>`;
  }).join('');

  const totalRows = totals.map((row) => `
    <div class="total-row ${row.emphasis ? 'grand-total' : ''}">
      <span>${e(row.label)}:</span>
      <span>${e(row.value)}</span>
    </div>`).join('');

  const footer = footerLines.map((line, index) => `
    <div class="footer-line ${kitchen && index === 0 ? 'kitchen-end' : ''}">${e(line)}</div>`
  ).join('');

  const width = kitchen
    ? (Number(template.paperWidthMm) || 80)
    : Number(template.paperWidthMm) === 58 ? 58 : 80;
  // Reserve the non-printable roller margins; actual driver media still wins.
  const printableWidth = width === 58 ? 48 : 72;
  const compactKitchen = kitchen && width === 58;
  const logo = kitchen ? '' : safeThermalLogoSrc(template.storeLogoSrc);
  return `<!doctype html>
<html lang="${ar ? 'ar' : 'en'}" dir="${dir}">
<head>
<meta charset="utf-8">
<style>
  @page { ${kitchen && !compactKitchen ? `size: ${width}mm auto;` : ''} margin: 0; }
  * { box-sizing: border-box; }
  html, body {
    ${kitchen && !compactKitchen ? `width:${width}mm;min-width:${width}mm;max-width:${width}mm;` : 'width:100%;'}
    margin: 0;
    padding: 0;
    background: #fff;
    color: #000;
    font-family: "Arial Narrow", "Segoe UI", Tahoma, Arial, sans-serif;
    direction: ${dir};
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .receipt {
    width: 100%;
    ${kitchen && !compactKitchen ? '' : `max-width: ${printableWidth}mm; margin-inline: auto;`}
    padding: ${compactKitchen ? '3mm 2mm 3mm' : kitchen ? '3.4mm 4mm 3.2mm' : compactCustomer ? '2mm 2mm 2mm' : '3mm 2mm 3mm'};
    font-size: ${kitchen ? '11pt' : '12pt'};
    line-height: ${compactCustomer ? '1.1' : '1.26'};
  }
  .brand-logo { display:block; margin:0 auto 1mm; max-width:85%; max-height:18mm; object-fit:contain; }
  .brand {
    text-align: center;
    font-family: Arial, "Segoe UI", sans-serif;
    font-size: ${kitchen ? '26pt' : compactCustomer ? '24pt' : '30pt'};
    line-height: 1;
    font-weight: 900;
    letter-spacing: -.5px;
    ${kitchen ? '' : 'overflow-wrap:anywhere;'}
    margin: 0 0 1.2mm;
  }
  .brand-sub {
    text-align: center;
    font-family: Arial, "Segoe UI", sans-serif;
    font-size: ${kitchen ? '8.5pt' : '9.5pt'};
    font-weight: 600;
    letter-spacing: 3.2px;
    margin-bottom: ${kitchen ? '3mm' : '4mm'};
  }
  .title-row {
    display: block;
    border: .35mm solid #000;
    padding: ${kitchen ? '1.2mm 2mm' : '1.6mm 2.4mm'};
    margin-bottom: ${kitchen ? '1.5mm' : '2mm'};
  }
  .title-rule { display: none; }
  .title {
    font-size: ${kitchen ? '16.5pt' : '18pt'};
    font-weight: 900;
    white-space: normal;
    overflow-wrap: anywhere;
    text-align: center;
    letter-spacing: .2px;
  }
  .subtitle, .slogan, .branch {
    text-align: center;
    font-size: ${kitchen ? '9.5pt' : '10.5pt'};
    margin-top: .8mm;
  }
  .subtitle { font-weight: 700; letter-spacing: 2px; }
  .slogan { font-weight: 500; }
  .branch { font-weight: 600; }
  .station-card {
    border: .45mm solid #000;
    margin: 2.2mm 0 2.8mm;
    padding: 1.6mm 2mm;
    text-align: center;
  }
  .station-label { font-size: 9pt; font-weight: 800; letter-spacing: 1.8px; }
  .station-name { font-size: 17pt; font-weight: 900; margin-top: .6mm; overflow-wrap: anywhere; }
  .meta {
    margin-top: ${kitchen ? '2.2mm' : '3.5mm'};
    margin-bottom: ${kitchen ? '3mm' : '4mm'};
    border: .22mm solid #000;
    padding: ${kitchen ? '1.4mm 2mm' : '2mm 2.4mm'};
  }
  .meta-row {
    display: grid;
    grid-template-columns: ${kitchen && !compactKitchen ? (ar ? '1fr 23mm' : '23mm 1fr') : 'minmax(0, 42%) minmax(0, 1fr)'};
    gap: 2mm;
    align-items: baseline;
    margin: .75mm 0;
    min-height: ${kitchen ? '5.2mm' : '5.6mm'};
  }
  .meta-label { font-weight: 700; ${kitchen && !compactKitchen ? (ar ? 'grid-column:2;text-align:right;' : 'text-align:left;') : 'text-align:start;'} }
  .meta-value { font-weight: 500; overflow-wrap: anywhere; ${kitchen && !compactKitchen ? (ar ? 'grid-column:1;grid-row:1;text-align:right;' : 'text-align:left;') : 'text-align:end;'} }
  .meta-row.emphasis .meta-label, .meta-row.emphasis .meta-value { font-weight: 800; }
  .section {
    border-top: .25mm solid #111;
    padding-top: ${kitchen ? '2.5mm' : '3.2mm'};
    margin-top: ${kitchen ? '2mm' : '2.5mm'};
  }
  .items-title {
    font-size: ${kitchen ? '16.5pt' : '18pt'};
    font-weight: 900;
    margin-bottom: ${kitchen ? '2mm' : '2.5mm'};
  }
  .items-head, .customer-item {
    display: grid;
    grid-template-columns: 19% minmax(0, 1fr) 32% 35%;
    gap: .8mm;
    align-items: start;
  }
  .items-head {
    font-size: 9.5pt;
    font-weight: 900;
    padding: 1.4mm 0 1.2mm;
    margin-bottom: 0;
    border-top: .3mm solid #000;
    border-bottom: .3mm solid #000;
  }
  .items-head .unit-price, .items-head .line-total,
  .customer-item .unit-price, .customer-item .line-total {
    text-align: ${ar ? 'left' : 'right'};
    direction: ltr;
    unicode-bidi: isolate;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .items-head > div, .customer-item > div { min-width:0; }
  .items-head .qty, .customer-item .qty { text-align: center; }
  .items-head { display:none; }
  .customer-item { grid-template-columns: 1fr 1.25fr 1.35fr; gap: 1mm; }
  .customer-item .item-name { grid-row: 1; grid-column: 1 / -1; }
  .customer-item > :is(.qty,.unit-price,.line-total) { white-space: normal; overflow-wrap: anywhere; font-size: 9pt; }
  .item-field-label { display:block; font: 700 8pt Arial,sans-serif; }
  .customer-item bdi { direction:ltr; unicode-bidi:isolate; }
  .customer-item {
    min-height: ${compactCustomer ? '6mm' : '9.5mm'};
    padding: ${compactCustomer ? '1mm 0' : '1.8mm 0'};
    font-size: 11.8pt;
    border-bottom: .16mm dotted #777;
  }
  .customer-item:last-child { border-bottom: 0; }
  .customer-item .item-name { font-weight: 800; overflow-wrap: anywhere; line-height: 1.18; }
  .customer-item .qty { font-weight: 800; }
  .customer-item .unit-price { font-weight: 700; font-size: 9.4pt; }
  .customer-item .line-total { font-weight: 900; font-size: 10.5pt; }
  .kitchen-item { padding: 2mm 0; border-bottom: .3mm dashed #000; }
  .kitchen-item:last-child { border-bottom: 0; }
  .kitchen-main {
    display: grid;
    grid-template-columns: 14mm minmax(0, 1fr);
    gap: 2mm;
    font-size: 15pt;
    font-weight: 900;
    align-items: center;
  }
  .qty-badge {
    border: .4mm solid #000;
    padding: 1mm .8mm;
    text-align: center;
    direction: ltr;
    unicode-bidi: isolate;
    font-size: 17pt;
    line-height: 1;
    font-weight: 900;
  }
  .kitchen-main .item-name { overflow-wrap: anywhere; line-height: 1.18; }
  .modifier, .note {
    margin-top: 1mm;
    ${ar ? 'margin-right:16mm' : 'margin-left:16mm'};
    font-size: 11.3pt;
    line-height: 1.25;
  }
  .modifier { font-weight: 800; }
  .note { font-weight: 900; border: .28mm solid #000; padding: 1mm 1.2mm; }
  .totals {
    border: .3mm solid #000;
    margin-top: 3.2mm;
    padding: 2mm 2.2mm;
  }
  .total-row {
    ${kitchen ? 'display:flex;justify-content:space-between;gap:2mm;' : 'display:grid;grid-template-columns:minmax(0,1fr) minmax(0,55%);gap:1mm;align-items:baseline;'}
    margin: 1mm 0;
    font-size: 12.5pt;
  }
  .total-row > span:first-child { min-width: 0; overflow-wrap: ${kitchen ? 'anywhere' : 'normal'}; }
  .total-row > span:last-child {
    ${kitchen ? 'flex:0 0 auto;' : 'min-width:0;'}
    direction: ltr;
    unicode-bidi: isolate;
    ${kitchen ? 'white-space:nowrap;' : 'overflow-wrap:anywhere;'}
    font-variant-numeric: tabular-nums;
    text-align: ${!kitchen && ar ? 'left' : 'right'};
  }
  .grand-total { font-size: ${kitchen ? '17.5pt' : width === 58 ? '11pt' : '13pt'}; font-weight: 900; margin-top: 1.8mm; padding-top: 1.8mm; border-top: .45mm solid #000; }
  .footer { text-align: center; margin-top: ${kitchen ? '3mm' : '5mm'}; }
  .footer-line { font-size: ${kitchen ? '11.5pt' : '12pt'}; margin: 1mm 0; }
  .kitchen-end { font-size: 13.5pt; font-weight: 900; margin-top: 1.2mm; }
  .heart { font-size: 16pt; line-height: 1; margin-top: 2mm; }
  ${kitchen ? `
  /* Compact prep tickets: retain every field and the existing printer-media
     contract. Reduce decorative vertical space, not order information. */
  .receipt { max-width:${printableWidth}mm; margin-inline:auto; padding:1.5mm 2mm; font-size:10.5pt; line-height:1.15; }
  .brand { font-size:18pt; margin:0 0 .5mm; overflow-wrap:anywhere; }
  .brand-sub { font-size:8pt; letter-spacing:1px; margin-bottom:1mm; overflow-wrap:anywhere; }
  .title-row { padding:.6mm 1mm; margin-bottom:.8mm; }
  .title { font-size:13pt; line-height:1.15; }
  .subtitle,.slogan,.branch { margin-top:.4mm; overflow-wrap:anywhere; }
  .station-card { margin:1mm 0; padding:.6mm 1mm; }
  .station-label { font-size:8pt; letter-spacing:.5px; }
  .station-name { font-size:13.5pt; line-height:1.15; margin-top:.3mm; }
  .meta { margin:1mm 0; padding:.6mm 1mm; }
  .meta-row { grid-template-columns:minmax(0,42%) minmax(0,1fr); gap:1mm; margin:.4mm 0; min-height:0; }
  .meta-label,.meta-value { min-width:0; grid-column:auto; grid-row:auto; overflow-wrap:anywhere; text-align:start; }
  .section { margin-top:1mm; padding-top:1mm; }
  .items-title { font-size:13pt; margin-bottom:.7mm; }
  .kitchen-item { padding:1mm 0; }
  .kitchen-main { grid-template-columns:minmax(0,12mm) minmax(0,1fr); gap:1.2mm; font-size:14pt; align-items:start; }
  .qty-badge { padding:.6mm .4mm; font-size:14pt; overflow-wrap:anywhere; }
  .modifier,.note { margin-top:.55mm; margin-inline-start:13.2mm; font-size:10.5pt; line-height:1.2; overflow-wrap:anywhere; white-space:pre-wrap; }
  .note { padding:.5mm .8mm; }
  .footer { margin-top:1.1mm; }
  .footer-line { font-size:10pt; margin:.45mm 0; overflow-wrap:anywhere; }
  .kitchen-end { font-size:11pt; margin-top:.5mm; }
  ` : ''}
  ${paidCustomer ? `
  .receipt { padding:2mm; font-size:10pt; line-height:1.2; }
  .brand-logo { max-height:16mm; max-width:65%; margin-bottom:.8mm; }
  .brand { font-size:19pt; margin:0 0 .8mm; overflow-wrap:anywhere; }
  .brand-sub,.slogan,.branch,.receipt-contact { text-align:center; font-size:9pt; margin:.6mm 0; overflow-wrap:anywhere; }
  .title-row { border:0; padding:0; margin:1mm 0 .5mm; }
  .title { font-size:11pt; line-height:1.1; }
  .subtitle { font-size:8pt; margin-top:.4mm; letter-spacing:.4px; }
  .receipt-identity { text-align:center; border:.45mm solid #000; padding:1mm; margin:1.5mm 0 1mm; overflow-wrap:anywhere; }
  .identity-label { font-weight:bold; font-size:9pt; }
  .identity-number { font-weight:900; font-size:19pt; line-height:1.1; display:block; }
  .meta { border:0; padding:0; margin:1mm 0; }
  .meta-row { gap:1mm; min-height:0; margin:.55mm 0; }
  .meta-label,.meta-value { min-width:0; overflow-wrap:anywhere; }
  .section { margin:1mm 0; padding:0; border:0; }
  .items-title { font-size:10pt; margin:0 0 .6mm; }
  .items-head,.customer-item { grid-template-columns:minmax(0,16%) minmax(0,1fr) minmax(0,39%); gap:.6mm; }
  .items-head { display:grid; font-size:8pt; border-top:.3mm solid #000; border-bottom:.3mm solid #000; padding:.7mm 0; }
  .items-head .line-total { white-space:normal; overflow-wrap:anywhere; }
  .customer-item { font-size:10pt; min-height:0; padding:.9mm 0; }
  .customer-item .qty { grid-column:1; grid-row:1; font-size:10pt; overflow-wrap:anywhere; }
  .customer-item .item-name { grid-column:2; grid-row:1; min-width:0; line-height:1.15; overflow-wrap:anywhere; }
  .customer-item .line-total { grid-column:3; grid-row:1; min-width:0; font-size:10pt; line-height:1.15; overflow-wrap:anywhere; text-align:end; }
  .customer-item .unit-price { grid-column:2 / -1; grid-row:2; text-align:end; min-width:0; font-size:8.5pt; overflow-wrap:anywhere; }
  .customer-item .item-field-label { display:inline; font-size:8pt; margin-inline-end:.7mm; }
  .customer-item :is(.qty,.line-total) .item-field-label { display:none; }
  .customer-item bdi { overflow-wrap:anywhere; white-space:normal; }
  .totals { border:0; border-top:.3mm solid #000; margin-top:1mm; padding:1mm 0 0; }
  .total-row { margin:.7mm 0; font-size:10pt; grid-template-columns:minmax(0,1fr) minmax(0,58%); }
  .total-row > span { min-width:0; overflow-wrap:anywhere; }
  .grand-total { font-size:13pt; border-top:.35mm solid #000; margin-top:1mm; padding-top:1mm; }
  .receipt-count { border-top:.2mm dashed #000; margin-top:1mm; padding-top:1mm; text-align:center; font-size:9pt; }
  .footer { margin-top:1mm; }
  .footer-line { font-size:9pt; line-height:1.2; margin:.5mm 0; overflow-wrap:anywhere; }
  ` : ''}
</style>
</head>
<body>
  <main class="receipt">
    ${logo ? `<img class="brand-logo" src="${e(logo)}" alt="">` : ''}
    <div class="brand">${e(template.storeName || (kitchen ? 'Premier' : ''))}</div>
    ${(template.storeSubtitle || kitchen) ? `<div class="brand-sub">${e(template.storeSubtitle || 'RESTAURANT')}</div>` : ''}
    <div class="title-row"><div class="title-rule"></div><div class="title">${e(template.title)}</div><div class="title-rule"></div></div>
    ${template.subtitle ? `<div class="subtitle">${e(template.subtitle)}</div>` : ''}
    ${template.slogan ? `<div class="slogan">${e(template.slogan)}</div>` : ''}
    ${template.branchName ? `<div class="branch">${e(template.branchName)}</div>` : ''}
    ${contactRow ? `<div class="receipt-contact">${e(contactRow.label)}: ${e(contactRow.value)}</div>` : ''}
    ${identityRow ? `<section class="receipt-identity"><span class="identity-label">${e(identityRow.label)}</span><bdi dir="ltr" class="identity-number">${e(identityRow.value)}</bdi></section>` : ''}
    ${stationBlock}
    <section class="meta">${metaRows}</section>
    <section class="section">
      <div class="items-title">${e(template.itemsHeading)}</div>
      ${kitchen
        ? kitchenItems
        : `<div class="items-head"><div class="qty">${ar ? 'الكمية' : 'QTY'}</div><div>${ar ? 'الصنف' : 'ITEM'}</div>${paidCustomer ? '' : `<div class="unit-price">${ar ? 'السعر' : 'UNIT'}</div>`}<div class="line-total">${ar ? 'القيمة' : 'TOTAL'}</div></div>${customerItems}`}
    </section>
    ${!kitchen && totals.length ? `<section class="totals">${totalRows}</section>` : ''}
    ${paidCustomer ? `<div class="receipt-count">${ar ? 'عدد بنود المنتجات' : 'Product lines'}: ${items.length}</div>` : ''}
    <footer class="footer">${footer}${!kitchen && !paidCustomer ? '<div class="heart">♥</div>' : ''}</footer>
  </main>
</body>
</html>`;
}

function htmlToThermalText(html: string): string {
  if (typeof window === 'undefined' || !html.trim()) return '';
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('style,script,noscript,svg').forEach((node) => node.remove());
    return safeText(doc.body?.innerText || doc.body?.textContent || '')
      .replace(/[ \t]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } catch {
    return '';
  }
}

function modifierNames(item: KitchenSendItem, isAr: boolean): string[] {
  return (item.modifiers || [])
    .map((m) => safeText(isAr ? (m.option_name || m.option_name_en) : (m.option_name_en || m.option_name)))
    .filter(Boolean);
}

function kitchenOrderTypeLabel(value: unknown, isAr: boolean): string {
  const key = safeText(value).toLowerCase().replace(/[ -]+/g, '_');
  const labels: Record<string, [string, string]> = {
    dine_in: ['داخل الصالة', 'Dine In'],
    takeaway: ['تيك أواي', 'Take Away'],
    take_away: ['تيك أواي', 'Take Away'],
    drive_thru: ['درايف ثرو', 'Drive Thru'],
    delivery: ['توصيل', 'Delivery'],
    quick_order: ['طلب سريع', 'Quick Order'],
  };
  const label = labels[key];
  return label ? (isAr ? label[0] : label[1]) : safeText(value);
}

function kitchenTime(isAr: boolean): string {
  return new Intl.DateTimeFormat(isAr ? 'ar-EG' : 'en-GB', {
    timeZone: 'Africa/Cairo',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());
}

function kitchenDateTime(): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value || '';
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
}

function readBoolean(key: string, defaultValue: boolean): boolean {
  if (typeof window === 'undefined') return defaultValue;
  const value = window.localStorage.getItem(key);
  if (value == null) return defaultValue;
  return value === 'true';
}

function writeBoolean(key: string, enabled: boolean): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(key, enabled ? 'true' : 'false');
}

export function getLocalPrinterRoutes(): PrinterRouteConfig {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_ROUTING_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>)
        .map(([station, printer]) => [safeText(station), safeText(printer)] as const)
        .filter(([station, printer]) => Boolean(station && printer)),
    );
  } catch {
    return {};
  }
}

export function saveLocalPrinterRoutes(routes: PrinterRouteConfig): void {
  if (typeof window === 'undefined') return;
  const normalized = Object.fromEntries(
    Object.entries(routes)
      .map(([station, printer]) => [safeText(station), safeText(printer)] as const)
      .filter(([station, printer]) => Boolean(station && printer)),
  );
  window.localStorage.setItem(STORAGE_ROUTING_KEY, JSON.stringify(normalized));
}

export async function applyLocalPrinterRoutes(routes: PrinterRouteConfig): Promise<boolean> {
  saveLocalPrinterRoutes(routes);
  if (typeof window === 'undefined') return false;
  if (isRunningInElectron()) return true;

  try {
    const health = await fetchWithTimeout(`${PRINT_AGENT_URL}/health`);
    if (!health.ok) return false;
    const response = await fetchWithTimeout(`${PRINT_AGENT_URL}/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ routes }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export function isAutoDrawerKickEnabled(): boolean {
  return readBoolean(STORAGE_DRAWER_KICK_KEY, true);
}

export function setAutoDrawerKick(enabled: boolean): void {
  writeBoolean(STORAGE_DRAWER_KICK_KEY, enabled);
}

export function isSilentPrintEnabled(): boolean {
  return readBoolean(STORAGE_SILENT_PRINT_KEY, true);
}

export function setSilentPrintEnabled(enabled: boolean): void {
  writeBoolean(STORAGE_SILENT_PRINT_KEY, enabled);
}

export function isRunningInElectron(): boolean {
  return typeof window !== 'undefined' && Boolean(window.electronAPI?.isElectron);
}

export function groupKitchenItemsByStation(items: KitchenSendItem[]): Record<string, KitchenSendItem[]> {
  const groups: Record<string, KitchenSendItem[]> = {};
  for (const item of items) {
    const station = safeText(item.station_code);
    if (!station) continue;
    (groups[station] ||= []).push(item);
  }
  return groups;
}

export function normalizeKitchenHeading(value: unknown): string {
  return safeText(value).replace(/\s+/g, ' ').slice(0, 80);
}

export function applyKitchenPrintDesign(
  template: FixedThermalTemplate,
  design?: KitchenPrintDesign | null,
): FixedThermalTemplate {
  if (template.kind !== 'kitchen' || !design) return template;
  const paperWidthMm = design.width === 58 || design.width === 80 ? design.width : template.paperWidthMm;
  const title = normalizeKitchenHeading(design.heading) || template.title;
  return { ...template, paperWidthMm, title };
}

export function buildKitchenFixedTemplate(
  station: string,
  items: KitchenSendItem[],
  ctx: LocalKitchenPrintContext,
  paperWidthMm = 80,
): FixedThermalTemplate {
  const ar = ctx.isAr;
  const meta: FixedThermalTemplateRow[] = [];
  if (ctx.orderNumber) meta.push({ label: ar ? 'رقم الطلب' : 'Order', value: safeText(ctx.orderNumber), emphasis: true });
  meta.push({ label: ar ? 'التاريخ' : 'Date', value: kitchenDateTime() });
  if (ctx.orderType) meta.push({ label: ar ? 'النوع' : 'Type', value: kitchenOrderTypeLabel(ctx.orderType, ar) });
  if (ctx.tableName) meta.push({ label: ar ? 'الطاولة' : 'Table', value: safeText(ctx.tableName), emphasis: true });
  if (ctx.guestCount) meta.push({ label: ar ? 'عدد الأفراد' : 'Guests', value: String(ctx.guestCount) });

  if (ctx.orderNote) meta.push({ label: ar ? 'ملاحظة الطلب' : 'Order note', value: safeText(ctx.orderNote) });

  return applyKitchenPrintDesign({
    version: 1,
    kind: 'kitchen',
    isAr: ar,
    paperWidthMm: Number(paperWidthMm || 80),
    storeName: safeText(ctx.branchName) || 'Premier',
    storeSubtitle: 'RESTAURANT',
    title: ar ? 'تذكرة المطبخ' : 'KITCHEN TICKET',
    subtitle: ar ? 'نسخة المطبخ' : 'KITCHEN COPY',
    station: safeText(station),
    meta,
    itemsHeading: ar ? 'الأصناف' : 'ITEMS',
    items: items.map((item) => ({
      qty: String(Number(item.quantity || 0)),
      name: safeText(item.product_name || '—'),
      modifiers: modifierNames(item, ar),
      notes: item.notes?.trim() ? safeText(item.notes) : undefined,
    })),
    footerLines: [ar ? 'نهاية الطلب' : 'END OF ORDER'],
  }, ctx.kitchenDesign);
}

export function buildStationTicketText(
  station: string,
  items: KitchenSendItem[],
  ctx: LocalKitchenPrintContext,
): string {
  const ar = ctx.isAr;
  const divider = '--------------------------------';
  const lines: string[] = [];

  lines.push(safeText(ctx.branchName) || 'Premier');
  lines.push(normalizeKitchenHeading(ctx.kitchenDesign?.heading) || (ar ? 'تذكرة المطبخ' : 'KITCHEN TICKET'));
  lines.push(ar ? 'المحطة' : 'STATION');
  lines.push(safeText(station));
  lines.push(divider);

  if (ctx.orderNumber) lines.push(`${ar ? 'الطلب' : 'Order'}: ${safeText(ctx.orderNumber)}`);
  if (ctx.tableName) lines.push(`${ar ? 'الطاولة' : 'Table'}: ${safeText(ctx.tableName)}`);
  if (ctx.orderType) lines.push(`${ar ? 'النوع' : 'Type'}: ${kitchenOrderTypeLabel(ctx.orderType, ar)}`);
  lines.push(`${ar ? 'الوقت' : 'Time'}: ${kitchenTime(ar)}`);
  if (ctx.guestCount) lines.push(`${ar ? 'الأفراد' : 'Guests'}: ${ctx.guestCount}`);

  lines.push(divider);
  lines.push(ar ? 'الأصناف' : 'ITEMS');

  for (const item of items) {
    const qty = Number(item.quantity || 0);
    lines.push(`${qty} x ${safeText(item.product_name || '—')}`);
    for (const modifier of modifierNames(item, ar)) {
      lines.push(`+ ${modifier}`);
    }
    if (item.notes?.trim()) {
      lines.push(`${ar ? 'ملاحظة' : 'Note'}: ${safeText(item.notes)}`);
    }
  }

  lines.push(divider);
  lines.push('');
  return lines.join('\r\n');
}

async function fetchWithTimeout(input: string, init?: RequestInit, timeoutMs = PRINT_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal, cache: 'no-store' });
  } finally {
    window.clearTimeout(timer);
  }
}

export async function getAvailablePrinters(): Promise<DetectedPrinter[]> {
  if (typeof window === 'undefined') return [];

  if (isRunningInElectron() && window.electronAPI) {
    try {
      const printers = await window.electronAPI.getPrinters();
      if (Array.isArray(printers)) {
        return printers
          .filter((printer) => safeText(printer.name))
          .map((printer) => ({
            name: safeText(printer.name),
            displayName: safeText(printer.displayName || printer.name),
            isDefault: Boolean(printer.isDefault),
            status: printer.status,
          }));
      }
    } catch {
      // Fall through to the existing Windows local agent.
    }
  }

  try {
    const response = await fetchWithTimeout(`${PRINT_AGENT_URL}/printers`);
    if (!response.ok) return [];
    const data = await response.json() as { printers?: Array<string | { name?: string; displayName?: string; isDefault?: boolean; status?: number }> };
    const detected: DetectedPrinter[] = [];
    for (const [index, printer] of (data.printers || []).entries()) {
      if (typeof printer === 'string') {
        const name = safeText(printer);
        if (name) detected.push({ name, displayName: name, isDefault: index === 0 });
        continue;
      }
      const name = safeText(printer?.name);
      if (!name) continue;
      detected.push({
        name,
        displayName: safeText(printer.displayName || name),
        isDefault: Boolean(printer.isDefault),
        status: printer.status,
      });
    }
    return detected;
  } catch (error) {
    if (typeof window !== 'undefined' && window.location?.protocol === 'https:') {
      console.warn('[local-print-agent] Browser blocked local HTTP print agent on HTTPS (Mixed Content).', error);
    }
    return [];
  }
}

export async function executeSilentPrintDetailed(options: {
  printerName: string;
  text?: string;
  html?: string;
  template?: FixedThermalTemplate;
  copies?: number;
  paperWidthMm?: number;
}): Promise<SilentPrintResult> {
  if (typeof window === 'undefined') return { success: false, error: 'WINDOW_UNAVAILABLE' };
  const printerName = safeText(options.printerName);
  if (!printerName) return { success: false, error: 'PRINTER_NAME_REQUIRED' };

  if (isRunningInElectron() && window.electronAPI) {
    if (supportsNativeReceiptHtml() && (options.template?.kind === 'customer' || options.template?.kind === 'kitchen')) {
      try {
        const result = await window.electronAPI.printSilent({
          printerName,
          html: buildFixedThermalTemplateHtml(options.template),
          copies: Math.max(1, Math.min(5, Number(options.copies || 1))),
          paperWidthMm: options.template?.paperWidthMm || Number(options.paperWidthMm || 80),
        });
        return result?.success
          ? { success: true }
          : { success: false, error: safeText(result?.error) || 'NATIVE_RECEIPT_PRINT_FAILED' };
      } catch {
        return { success: false, error: 'NATIVE_RECEIPT_PRINT_UNCONFIRMED' };
      }
    }
    // Prefer the installed localhost renderer for fixed thermal templates.
    // That renderer consumes structured template v1 and produces the approved
    // receipt/kitchen form without ever exposing HTML/CSS to the printer.
    if (options.template) {
      let localTemplateServiceAvailable = false;
      try {
        const health = await fetchWithTimeout(`${PRINT_AGENT_URL}/health`);
        localTemplateServiceAvailable = health.ok;
      } catch {
        localTemplateServiceAvailable = false;
      }

      if (localTemplateServiceAvailable) {
        try {
          const response = await fetchWithTimeout(`${PRINT_AGENT_URL}/print`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              station: 'custom',
              printer: printerName,
              text: options.text || htmlToThermalText(buildFixedThermalTemplateHtml(options.template)),
              template: options.template,
            }),
          }, TEMPLATE_PRINT_TIMEOUT_MS);
          if (!response.ok) {
            return { success: false, error: `LOCAL_TEMPLATE_HTTP_${response.status}` };
          }
          const localResult = await response.json() as { success?: boolean; error?: string };
          return localResult.success
            ? { success: true }
            : { success: false, error: safeText(localResult.error) || 'LOCAL_TEMPLATE_PRINT_FAILED' };
        } catch (error) {
          // Once the localhost renderer accepted a template request, an unknown
          // transport failure is ambiguous. Do not also send the same job through
          // Electron because that could duplicate a physical ticket.
          return {
            success: false,
            error: error instanceof Error
              ? `LOCAL_TEMPLATE_PRINT_UNCONFIRMED:${error.message}`
              : 'LOCAL_TEMPLATE_PRINT_UNCONFIRMED',
          };
        }
      }
    }

    try {
      // Compatibility fallback for installations without the localhost template
      // renderer. Template-backed jobs may fall back to thermal text, but never
      // to HTML, so CSS/raw markup cannot reach paper.
      const templateText = options.template
        ? htmlToThermalText(buildFixedThermalTemplateHtml(options.template))
        : '';
      const result = await window.electronAPI.printSilent({
        printerName,
        text: options.template ? (options.text || templateText) : options.text,
        html: options.template ? undefined : options.html,
        copies: Math.max(1, Math.min(5, Number(options.copies || 1))),
        paperWidthMm: Number(options.paperWidthMm || 80),
      });
      return result?.success
        ? { success: true }
        : { success: false, error: safeText(result?.error) || 'PRINT_FAILED' };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'PRINT_ERROR' };
    }
  }

  try {
    const response = await fetchWithTimeout(`${PRINT_AGENT_URL}/print`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        station: 'custom',
        printer: printerName,
        text: options.text || (options.html ? htmlToThermalText(options.html) : ''),
        template: options.template,
      }),
    });
    if (!response.ok) return { success: false, error: `LOCAL_AGENT_HTTP_${response.status}` };
    const result = await response.json() as { success?: boolean; error?: string };
    return result.success
      ? { success: true }
      : { success: false, error: safeText(result.error) || 'PRINT_FAILED' };
  } catch (error) {
    const isHttps = typeof window !== 'undefined' && window.location?.protocol === 'https:';
    const message = error instanceof Error ? error.message : 'LOCAL_AGENT_ERROR';
    const errorDetail = isHttps && (message === 'Failed to fetch' || message.includes('fetch') || message.includes('NetworkError'))
      ? 'HTTPS_MIXED_CONTENT_BLOCKED: Browser blocked local HTTP print agent. Use Electron or configure HTTPS.'
      : (message || 'LOCAL_AGENT_ERROR');
    return { success: false, error: errorDetail };
  }
}

export async function executeSilentPrint(options: {
  printerName: string;
  text?: string;
  html?: string;
  template?: FixedThermalTemplate;
  copies?: number;
  paperWidthMm?: number;
}): Promise<boolean> {
  return (await executeSilentPrintDetailed(options)).success;
}

export async function executeCashDrawerKick(printerName?: string): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const routes = getLocalPrinterRoutes();
  const targetPrinter = safeText(printerName || routes.cashier || routes.receipt || routes.main);
  if (!targetPrinter) return false;

  if (isRunningInElectron() && window.electronAPI) {
    try {
      const result = await window.electronAPI.kickDrawer(targetPrinter);
      return Boolean(result?.success);
    } catch {
      return false;
    }
  }

  try {
    const response = await fetchWithTimeout(`${PRINT_AGENT_URL}/drawer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ printer: targetPrinter }),
    });
    if (!response.ok) return false;
    const result = await response.json() as { success?: boolean };
    return Boolean(result.success);
  } catch {
    return false;
  }
}

export async function printKitchenStationsLocally(
  items: KitchenSendItem[],
  ctx: LocalKitchenPrintContext,
): Promise<boolean> {
  if (typeof window === 'undefined' || items.length === 0) return false;
  if (!isSilentPrintEnabled()) return false;
  if (items.some((item) => !safeText(item.station_code))) return false;

  const groups = groupKitchenItemsByStation(items);
  const stations = Object.keys(groups);
  if (stations.length === 0) return false;

  if (isRunningInElectron()) {
    const routes = getLocalPrinterRoutes();
    if (stations.some((station) => !safeText(routes[station]))) return false;
    const results = await Promise.all(Object.entries(groups).map(([station, stationItems]) => executeSilentPrint({
      printerName: routes[station],
      text: buildStationTicketText(station, stationItems, ctx),
      template: buildKitchenFixedTemplate(station, stationItems, ctx),
    })));
    return results.every(Boolean);
  }

  try {
    const health = await fetchWithTimeout(`${PRINT_AGENT_URL}/health`);
    if (!health.ok) return false;
    const configResponse = await fetchWithTimeout(`${PRINT_AGENT_URL}/config`);
    if (!configResponse.ok) return false;
    const config = await configResponse.json() as { routes?: Record<string, string> };
    const routes = config.routes || {};
    if (stations.some((station) => !safeText(routes[station]))) return false;

    const results = await Promise.all(Object.entries(groups).map(async ([station, stationItems]) => {
      try {
        const response = await fetchWithTimeout(`${PRINT_AGENT_URL}/print`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            station,
            text: buildStationTicketText(station, stationItems, ctx),
            template: buildKitchenFixedTemplate(station, stationItems, ctx),
          }),
        });
        if (!response.ok) return false;
        const result = await response.json() as { success?: boolean };
        return Boolean(result.success);
      } catch {
        return false;
      }
    }));
    return results.every(Boolean);
  } catch {
    return false;
  }
}

export function suppressNextKitchenBrowserPopup(): void {
  if (typeof window === 'undefined') return;
  const original = window.open;
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    window.open = original;
  };
  window.open = (() => {
    restore();
    return null;
  }) as typeof window.open;
  window.setTimeout(restore, 1200);
}
