// Premier Print Agent - Windows desktop shell and local thermal print bridge.
// Every physical printer owns an independent FIFO queue and hidden print worker.

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');
const { PerPrinterQueue, withTimeout } = require('./printerQueue.cjs');

const DEFAULT_URL = 'https://premieros.pages.dev/#/pos';
const TRUSTED_ORIGIN = 'https://premieros.pages.dev';
const DEFAULT_THERMAL_WIDTH_MM = 80;
const PRINT_LOAD_TIMEOUT_MS = 6000;
const PRINT_CALLBACK_TIMEOUT_MS = 12000;

let mainWindow = null;
let allowQuit = false;
const printerQueue = new PerPrinterQueue();
const printWorkerWindows = new Map();

function isTrustedAppUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return false;
    if (parsed.origin === TRUSTED_ORIGIN && parsed.pathname === '/') return true;
    return !app.isPackaged && parsed.protocol === 'http:' &&
      ['127.0.0.1', 'localhost'].includes(parsed.hostname);
  } catch {
    return false;
  }
}

function resolveTargetUrl() {
  const candidate = process.env.ELECTRON_START_URL || process.env.POS_APP_URL;
  return !app.isPackaged && isTrustedAppUrl(candidate) ? candidate : DEFAULT_URL;
}

function isTrustedPrinterRequest(event) {
  const frame = event?.senderFrame;
  return Boolean(mainWindow && frame && event.sender === mainWindow.webContents &&
    frame === mainWindow.webContents.mainFrame && isTrustedAppUrl(frame.url) &&
    new URL(frame.url).origin === new URL(resolveTargetUrl()).origin);
}

function workerKey(printerName) {
  return String(printerName || '').trim().toLocaleLowerCase();
}

function destroyPrintWorker(printerName) {
  const key = workerKey(printerName);
  const worker = printWorkerWindows.get(key);
  if (worker && !worker.isDestroyed()) worker.destroy();
  printWorkerWindows.delete(key);
}

function destroyAllPrintWorkers() {
  for (const worker of printWorkerWindows.values()) {
    if (worker && !worker.isDestroyed()) worker.destroy();
  }
  printWorkerWindows.clear();
  printerQueue.clear();
}

function createPrintWorker(printerName) {
  const key = workerKey(printerName);
  const existing = printWorkerWindows.get(key);
  if (existing && !existing.isDestroyed()) return existing;

  const worker = new BrowserWindow({
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });
  printWorkerWindows.set(key, worker);
  worker.on('closed', () => {
    if (printWorkerWindows.get(key) === worker) printWorkerWindows.delete(key);
  });
  return worker;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function normalizeThermalWidthMm(value) {
  const width = Number(value);
  return width === 58 ? 58 : DEFAULT_THERMAL_WIDTH_MM;
}

function thermalCss(widthMm) {
  return `
<style id="premier-thermal-page">
  @page { margin: 0; }
  html, body {
    width: ${widthMm}mm !important;
    min-width: ${widthMm}mm !important;
    max-width: ${widthMm}mm !important;
    margin: 0 !important;
    padding: 0 !important;
    background: #fff !important;
    color: #000 !important;
    overflow: visible !important;
  }
  body { box-sizing: border-box !important; }
  *, *::before, *::after { box-sizing: border-box; }
</style>`;
}

function applyThermalLayout(html, widthMm) {
  const css = thermalCss(widthMm);
  const title = '<title>Premier POS Thermal</title>';
  let normalized = String(html || '');
  if (/<head[\s>]/i.test(normalized)) {
    normalized = normalized.replace(/<head([^>]*)>/i, `<head$1>${title}${css}`);
  } else if (/<html[\s>]/i.test(normalized)) {
    normalized = normalized.replace(/<html([^>]*)>/i, `<html$1><head>${title}${css}</head>`);
  } else {
    normalized = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">${title}${css}</head><body>${normalized}</body></html>`;
  }
  return normalized;
}

function textToPrintableHtml(text, widthMm) {
  const safe = escapeHtml(text);
  return applyThermalLayout(`<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<style>
  body { font-family: "Segoe UI", Tahoma, Arial, sans-serif; }
  pre {
    width: 100%;
    margin: 0;
    padding: 2mm;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    direction: rtl;
    text-align: right;
    font-family: "Segoe UI", Tahoma, Arial, sans-serif;
    font-size: 13px;
    line-height: 1.3;
  }
</style>
</head>
<body><pre>${safe}</pre></body>
</html>`, widthMm);
}

function driverCompatiblePrintOptions(printerName, options) {
  return {
    silent: true,
    printBackground: true,
    deviceName: printerName,
    copies: options.copies,
    margins: { marginType: 'none' },
  };
}

function minimalDriverPrintOptions(printerName) {
  return {
    silent: true,
    printBackground: true,
    deviceName: printerName,
  };
}

async function printOnPhysicalPrinter(printerName, options) {
  const worker = createPrintWorker(printerName);
  const printableHtml = options.html
    ? applyThermalLayout(options.html, options.paperWidthMm)
    : textToPrintableHtml(options.text, options.paperWidthMm);

  const attemptPrint = (printOptions) => withTimeout(new Promise((resolve) => {
    worker.webContents.print(
      printOptions,
      (success, failureReason) => {
        resolve(success
          ? { success: true, printerName }
          : { success: false, error: failureReason || 'PRINT_FAILED' });
      },
    );
  }), PRINT_CALLBACK_TIMEOUT_MS, 'PRINT_CALLBACK_TIMEOUT');

  try {
    await withTimeout(
      worker.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(printableHtml)}`),
      PRINT_LOAD_TIMEOUT_MS,
      'PRINT_LOAD_TIMEOUT',
    );

    let result = await attemptPrint(driverCompatiblePrintOptions(printerName, options));
    if (!result.success && /invalid printer settings/i.test(String(result.error || ''))) {
      result = await attemptPrint(minimalDriverPrintOptions(printerName));
      if (!result.success) {
        result.error = `INVALID_PRINTER_SETTINGS: ${result.error || 'PRINT_FAILED'}`;
      }
    }

    if (!result.success) destroyPrintWorker(printerName);
    return result;
  } catch (error) {
    destroyPrintWorker(printerName);
    throw error;
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 700,
    title: 'Premier POS',
    autoHideMenuBar: true,
    backgroundColor: '#0f172a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  // Never load a popup or navigation target into the window that hosts the print bridge.
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const targetUrl = resolveTargetUrl();
  const pinnedOrigin = new URL(targetUrl).origin;
  const guardNavigation = (event, url) => {
    if (!isTrustedAppUrl(url) || new URL(url).origin !== pinnedOrigin) event.preventDefault();
  };
  mainWindow.webContents.on('will-navigate', guardNavigation);
  mainWindow.webContents.on('will-redirect', guardNavigation);
  mainWindow.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  mainWindow.webContents.session.setPermissionCheckHandler(() => false);

  mainWindow.loadURL(targetUrl).catch((error) => {
    // Do not load a stale bundled copy with production credentials on network failure.
    console.error('[Premier POS] Failed to load Premier:', error);
  });

  mainWindow.on('close', (event) => {
    if (!allowQuit) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('pos:get-printers', async (event) => {
  if (!isTrustedPrinterRequest(event)) return [];
  try {
    if (!mainWindow) return [];
    const printers = await mainWindow.webContents.getPrintersAsync();
    return printers.map((printer) => ({
      name: printer.name,
      displayName: printer.displayName || printer.name,
      description: printer.description || '',
      status: printer.status,
      isDefault: printer.isDefault,
    }));
  } catch (error) {
    console.error('[Printer] Failed to enumerate printers:', error);
    return [];
  }
});

ipcMain.handle('pos:print-silent', async (event, options = {}) => {
  if (!isTrustedPrinterRequest(event)) return { success: false, error: 'UNTRUSTED_PRINT_ORIGIN' };
  if (!options || typeof options !== 'object') return { success: false, error: 'INVALID_PRINT_REQUEST' };
  const printerName = typeof options.printerName === 'string' ? options.printerName.trim() : '';
  const html = typeof options.html === 'string' ? options.html : '';
  const text = typeof options.text === 'string' ? options.text : '';
  const copies = Math.max(1, Math.min(5, Number(options.copies || 1)));
  const paperWidthMm = normalizeThermalWidthMm(options.paperWidthMm);

  if (!printerName) return { success: false, error: 'PRINTER_NAME_REQUIRED' };
  if (!html && !text) return { success: false, error: 'NO_CONTENT_TO_PRINT' };

  try {
    if (!mainWindow) return { success: false, error: 'AGENT_WINDOW_UNAVAILABLE' };
    const availablePrinters = await mainWindow.webContents.getPrintersAsync();
    if (!availablePrinters.some((printer) => printer.name === printerName)) {
      return { success: false, error: `PRINTER_NOT_FOUND: ${printerName}` };
    }

    return await printerQueue.enqueue(printerName, () => printOnPhysicalPrinter(printerName, {
      html,
      text,
      copies,
      paperWidthMm,
    }));
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'PRINT_ERROR' };
  }
});

ipcMain.handle('pos:kick-drawer', async (event, requestedPrinterName) => {
  if (!isTrustedPrinterRequest(event)) return { success: false, error: 'UNTRUSTED_PRINT_ORIGIN' };
  const printerName = typeof requestedPrinterName === 'string' ? requestedPrinterName.trim() : '';
  if (!printerName) return { success: false, error: 'PRINTER_NAME_REQUIRED' };

  const tempFile = path.join(os.tmpdir(), `premier-drawer-${Date.now()}.bin`);
  fs.writeFileSync(tempFile, Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa]));

  return await new Promise((resolve) => {
    const script = '$p=$args[0];$f=$args[1];Get-Content -LiteralPath $f -Encoding Byte -Raw | Out-Printer -Name $p';
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script, printerName, tempFile],
      { windowsHide: true, timeout: PRINT_CALLBACK_TIMEOUT_MS },
      (error, _stdout, stderr) => {
        try { fs.unlinkSync(tempFile); } catch { /* best effort cleanup */ }
        resolve(error ? { success: false, error: String(stderr || error.message || '').trim() } : { success: true });
      },
    );
  });
});

ipcMain.handle('pos:get-system-info', async (event) => isTrustedPrinterRequest(event) ? ({
  isElectron: true,
  platform: process.platform,
  hostname: os.hostname(),
  arch: process.arch,
  version: app.getVersion(),
}) : null);

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) createWindow();
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    if (process.platform === 'win32' && app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: true, path: process.execPath });
    }
    createWindow();
    app.on('activate', () => {
      if (!mainWindow) createWindow();
      else {
        mainWindow.show();
        mainWindow.focus();
      }
    });
  });
}

app.on('before-quit', () => {
  allowQuit = true;
  destroyAllPrintWorkers();
});

app.on('window-all-closed', () => {});
