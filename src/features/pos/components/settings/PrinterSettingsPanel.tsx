import { addPrintPreviewExit } from '@/lib/printPreviewExit';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Cloud, Coffee, Copy, Printer, Receipt, RefreshCw, Save, TestTube2, UtensilsCrossed, WalletCards } from 'lucide-react';
import { supabase } from '@/api';
import { desktopStationTestFailureMessage, getDesktopConnectionState, handoffDesktopPrintJob, markDesktopPrintManualStarted, printDesktopStationTest, resolveNativeStationForTest, supportsDesktopQueue } from '../../services/desktopPrint';
import { DesktopPrintEnrollment } from './DesktopPrintEnrollment';
import { PortablePrinterSettings } from './PortablePrinterSettings';
import { isPortableDesktop, portableBridge } from '../../services/portablePrint';
import { catalog } from '@/api/domains/catalog';
import { Button } from '@/components/Button';
import { Select } from '@/components/Input';
import { useToast } from '@/components/Toast';
import { useLanguage } from '@/context/LanguageContext';
import { useBranches } from '@/hooks/useBranches';
import { useCan } from '@/lib/permissions';
import {
  applyLocalPrinterRoutes,
  buildFixedThermalTemplateHtml,
  executeCashDrawerKick,
  getAvailablePrinters,
  getLocalPrinterRoutes,
  isAutoDrawerKickEnabled,
  isRunningInElectron,
  isSilentPrintEnabled,
  saveLocalPrinterRoutes,
  setAutoDrawerKick,
  setSilentPrintEnabled,
  type DetectedPrinter,
  type FixedThermalTemplate,
  type PrinterRouteConfig,
} from '../../services/localPrintAgent';
import { filterPrintQueueJobs, printQueueDiagnostics, printQueueErrorLabel, printQueueReviewLabel, printQueueStatusLabel, isDeferredVoidReview, printQueueJobSummary, scopeVisiblePrintQueueJobs, isStalePrintJob, type PrintQueueFilter } from '../../services/printQueueDiagnostics';
import {
  getCloudPrintAgentBranchId,
  isCloudPrintAgentEnabled,
  listCloudPrintQueue,
  saveCloudPrintAgentConfig,
  type CloudPrintQueueRow,
} from '../../services/cloudPrint';

interface PrinterSettingsPanelProps {
  branchId?: string;
  branchName?: string;
  isStandalonePage?: boolean;
}

interface BranchPrintStation {
  id: string;
  code: string;
  name_ar: string;
  name_en?: string | null;
  is_active?: boolean;
  sort_order?: number;
}

interface StationOption {
  code: string;
  labelAr: string;
  labelEn: string;
  icon: typeof Receipt;
  mirrorLegacyAliases?: boolean;
}

const STATION_ROUTE_ALIASES: Record<string, string[]> = {
  cashier: ['cashier', 'receipt'],
  main: ['main', 'kitchen', 'grill', 'salad', 'dessert', 'fryer'],
  drinks: ['drinks', 'barista', 'bar'],
};

const CASHIER_STATION: StationOption = {
  code: 'cashier',
  labelAr: 'الكاشير / إيصال العميل',
  labelEn: 'Cashier / Receipt',
  icon: Receipt,
  mirrorLegacyAliases: true,
};

const LEGACY_FALLBACK_STATIONS: StationOption[] = [
  { code: 'main', labelAr: 'المطبخ الرئيسي', labelEn: 'Main Kitchen', icon: UtensilsCrossed, mirrorLegacyAliases: true },
  { code: 'drinks', labelAr: 'البار / الباريستا', labelEn: 'Bar / Barista', icon: Coffee, mirrorLegacyAliases: true },
];

function iconForStation(code: string): typeof Receipt {
  const normalized = code.toLowerCase();
  return normalized.includes('drink') || normalized.includes('bar') || normalized.includes('coffee') ? Coffee : UtensilsCrossed;
}

function friendlyPrintError(error:string,isAr:boolean):string {
  return desktopStationTestFailureMessage(error,isAr);
}

export function PrinterSettingsPanel(props: PrinterSettingsPanelProps) {
  // A Windows user-agent is not evidence that the portable bridge is installed.
  // Keep the print transport decision unchanged, but permit branch-scoped review.
  return portableBridge() ? <PortablePrinterSettings /> : <LegacyPrinterSettingsPanel {...props} reviewOnly={isPortableDesktop()} />;
}

function LegacyPrinterSettingsPanel({ branchId, branchName, reviewOnly = false }: PrinterSettingsPanelProps & { reviewOnly?: boolean }) {
  const can = useCan();
  const canManagePrinters = can('settings.manage');
  const { branches } = useBranches();
  const { lang } = useLanguage();
  const isAr = lang === 'ar';
  const { show } = useToast();

  const [printers, setPrinters] = useState<DetectedPrinter[]>([]);
  const [routes, setRoutes] = useState<PrinterRouteConfig>({});
  const [branchStations, setBranchStations] = useState<BranchPrintStation[]>([]);
  const [stationLoadFailed, setStationLoadFailed] = useState(false);
  const [silentPrint, setSilentPrint] = useState(true);
  const [autoDrawer, setAutoDrawer] = useState(true);
  const [cloudAgentEnabled, setCloudAgentEnabled] = useState(false);
  const [selectedBranchId, setSelectedBranchId] = useState('');
  const [remoteBranchPrint, setRemoteBranchPrint] = useState<{ id: string; enabled: boolean } | null>(null);
  const [savingRemoteBranchPrint, setSavingRemoteBranchPrint] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [testingStation, setTestingStation] = useState<string | null>(null);
  const [testingDrawer, setTestingDrawer] = useState(false);
  const [queueJobs, setQueueJobs] = useState<CloudPrintQueueRow[]>([]);
  const [queueJobsBranchId, setQueueJobsBranchId] = useState('');
  const [queueLoading, setQueueLoading] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [manualHandoffJobId, setManualHandoffJobId] = useState<string | null>(null);
  const [queueFilter, setQueueFilter] = useState<PrintQueueFilter>('pending');
  const [queueSearch, setQueueSearch] = useState('');

  useEffect(() => {
    if (!canManagePrinters) return;
    const allowedIds = new Set(branches.filter(branch => !reviewOnly || branch.is_active !== false).map((branch) => branch.id));
    const stored = reviewOnly ? '' : getCloudPrintAgentBranchId();
    const preferred = stored && allowedIds.has(stored)
      ? stored
      : branchId && allowedIds.has(branchId)
        ? branchId
        : allowedIds.size === 1
          ? [...allowedIds][0]
          : '';
    setSelectedBranchId((current) => current && allowedIds.has(current) ? current : preferred);
    if (!reviewOnly) setCloudAgentEnabled(isCloudPrintAgentEnabled());
  }, [branchId, branches, canManagePrinters, reviewOnly]);

  const selectedBranch = useMemo(
    () => branches.find((branch) => branch.id === selectedBranchId) ?? null,
    [branches, selectedBranchId],
  );

  const canReadQueue = canManagePrinters && (!reviewOnly || (!!selectedBranch && selectedBranch.is_active !== false));

  useEffect(() => {
    let current = true;
    setRemoteBranchPrint(null);
    if (!reviewOnly && canManagePrinters && selectedBranchId) {
      void supabase.from('branch_settings').select('remote_kitchen_print_enabled')
        .eq('branch_id', selectedBranchId).maybeSingle().then(({ data, error }) => {
          if (current && !error) setRemoteBranchPrint({
            id: selectedBranchId,
            enabled: (data as { remote_kitchen_print_enabled?: boolean } | null)?.remote_kitchen_print_enabled === true,
          });
        });
    }
    return () => { current = false; };
  }, [canManagePrinters, selectedBranchId, reviewOnly]);

  const toggleRemoteBranchKitchen = async () => {
    if (reviewOnly || !canManagePrinters || !selectedBranch?.is_active || !remoteBranchPrint
      || remoteBranchPrint.id !== selectedBranchId || savingRemoteBranchPrint) return;
    const enable = !remoteBranchPrint.enabled;
    if (enable) {
      const enabledHere = getCloudPrintAgentBranchId() === selectedBranchId
        && isCloudPrintAgentEnabled() && isSilentPrintEnabled();
      const savedRoutes = getLocalPrinterRoutes();
      if (!enabledHere || !branchStations.some((station) => station.is_active && station.code !== 'cashier'
          && printers.some((printer) => printer.name === savedRoutes[station.code]))) {
        show(isAr
          ? 'اربط جهاز ويندوز بالفرع واحفظ طابعة مطبخ متاحة أولاً.'
          : 'Bind the Windows station to the branch and save an available kitchen printer first.', 'error');
        return;
      }
    }
    setSavingRemoteBranchPrint(true);
    try {
      const { error } = await supabase.from('branch_settings')
        .upsert({ branch_id: selectedBranchId, remote_kitchen_print_enabled: enable }, { onConflict: 'branch_id' });
      if (error) throw error;
      setRemoteBranchPrint((current) => current?.id === selectedBranchId ? { id: selectedBranchId, enabled: enable } : current);
      show(isAr ? 'تم تحديث الطباعة من أجهزة الفرع.' : 'Branch kitchen printing updated.', 'success');
    } catch {
      show(isAr ? 'تعذر حفظ طباعة المطبخ لهذا الفرع.' : 'Could not save kitchen printing for this branch.', 'error');
    } finally {
      setSavingRemoteBranchPrint(false);
    }
  };

  const stationOptions = useMemo<StationOption[]>(() => {
    if (!selectedBranchId || stationLoadFailed) return [CASHIER_STATION, ...LEGACY_FALLBACK_STATIONS];
    const dynamicStations = branchStations
      .filter((station) => station.is_active !== false && station.code.trim())
      .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
      .filter((station) => station.code.toLowerCase() !== 'cashier')
      .map<StationOption>((station) => ({
        code: station.code,
        labelAr: station.name_ar || station.code,
        labelEn: station.name_en || station.name_ar || station.code,
        icon: iconForStation(station.code),
      }));
    return [CASHIER_STATION, ...dynamicStations];
  }, [branchStations, selectedBranchId, stationLoadFailed]);

  // A slow response from another branch must never overwrite the selected branch's queue.
  // Only one read per branch can run at a time, including manual refreshes.
  const queueReadRef = useRef<{ branchId: string; token: number } | null>(null);
  const queueTokenRef = useRef(0);

  const loadPrintQueue = useCallback(async () => {
    if (!canReadQueue || !selectedBranchId) {
      queueTokenRef.current += 1;
      queueReadRef.current = null;
      setQueueJobs([]);
      setQueueError(null);
      setQueueLoading(false);
      return;
    }
    if (queueReadRef.current?.branchId === selectedBranchId) return;
    const token = ++queueTokenRef.current;
    queueReadRef.current = { branchId: selectedBranchId, token };
    setQueueLoading(true);
    try {
      const jobs = await listCloudPrintQueue(selectedBranchId, 150);
      if (queueTokenRef.current !== token) return;
      setQueueJobs(jobs);
      setQueueJobsBranchId(selectedBranchId);
      setQueueError(null);
    } catch (error) {
      if (queueTokenRef.current !== token) return;
      setQueueJobs([]);
      setQueueJobsBranchId('');
      setQueueError(error instanceof Error ? error.message : String(error));
    } finally {
      if (queueTokenRef.current === token) {
        queueReadRef.current = null;
        setQueueLoading(false);
      }
    }
  }, [canReadQueue, selectedBranchId]);

  useEffect(() => {
    if (!canReadQueue || !selectedBranchId) {
      setQueueJobs([]);
      setQueueError(null);
      setQueueLoading(false);
      return;
    }
    const refreshWhenVisible = () => {
      if (!document.hidden) void loadPrintQueue();
    };
    void loadPrintQueue();
    const timer = window.setInterval(refreshWhenVisible, reviewOnly ? 15000 : 5000);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
      queueTokenRef.current += 1;
      queueReadRef.current = null;
    };
  }, [canReadQueue, loadPrintQueue, selectedBranchId, reviewOnly]);

  const scopedQueueJobs = useMemo(() => scopeVisiblePrintQueueJobs(
    queueJobs, queueJobsBranchId, selectedBranchId, canReadQueue,
  ), [queueJobs, queueJobsBranchId, selectedBranchId, canReadQueue]);

  const queueCounts = useMemo(() => {
    const counts = { pending: 0, active: 0, submitted: 0, failed: 0, manual: 0, stale: 0, review:0, superseded:0 };
    for (const job of scopedQueueJobs) {
      if (isStalePrintJob(job)) counts.stale += 1;
      if (isDeferredVoidReview(job)) counts.review += 1;
      else if (job.status === 'superseded') counts.superseded += 1;
      else if (job.status === 'pending') counts.pending += 1;
      else if (job.status === 'claimed' || job.status === 'printing') counts.active += 1;
      else if (job.status === 'submitted') counts.submitted += 1;
      else if (job.status === 'failed') counts.failed += 1;
      else if (job.status === 'manual') counts.manual += 1;
    }
    return counts;
  }, [scopedQueueJobs]);

  const visibleQueueJobs = useMemo(() => filterPrintQueueJobs(scopedQueueJobs, queueFilter, queueSearch), [queueFilter, scopedQueueJobs, queueSearch]);

  const copyQueueDiagnostics = async (job: CloudPrintQueueRow) => {
    try {
      await navigator.clipboard.writeText(printQueueDiagnostics(job));
      show(isAr ? 'تم نسخ معرف التذكرة ومعلومات التشخيص.' : 'Job identifiers and diagnostics copied.', 'success');
    } catch {
      show(isAr ? 'تعذر النسخ؛ تحقق من أذونات الحافظة.' : 'Copy failed; check clipboard permissions.', 'error');
    }
  };
  const handoffQueueJobToManual = async (job: CloudPrintQueueRow) => {
    if (reviewOnly) return;
    const isCashier = job.kind === 'receipt';
    const canResume = job.status === 'manual' && job.last_error === 'MANUAL_HANDOFF';
    const supportedKind = job.kind === 'kitchen' || isCashier;
    if (!selectedBranchId || job.branch_id !== selectedBranchId || !supportedKind
      || isDeferredVoidReview(job)
      || (job.status === 'pending' && (printQueueReviewLabel(job, isAr) || job.last_error === 'KITCHEN_VOID_NATIVE_BIND_DEFERRED'))
      || !(canResume || ['pending','failed'].includes(job.status))) {
      show(isAr ? 'هذه العملية غير متاحة للتحويل أو الاستئناف اليدوي.' : 'This job is not eligible for manual handoff or resume.', 'error');
      return;
    }
    const printPermission = isCashier ? 'pos.receipt.print' : 'pos.print_kitchen';
    if (!can('pos.view') || !can(printPermission)) {
      show(isAr ? 'لا تملك صلاحية طباعة هذا المستند لهذا الفرع.' : 'You do not have permission to print this document for this branch.', 'error');
      return;
    }
    const connection = getDesktopConnectionState();
    if (!canResume && job.status === 'pending' && connection.kind === 'ready' && connection.branchId === selectedBranchId) {
      show(isAr ? 'F2 متصل؛ اتركه يستلم التذكرة. لا تحوّلها يدويًا الآن.' : 'F2 is connected; let it claim this ticket instead of switching paths.', 'info');
      return;
    }
    if (job.status === 'manual' && job.last_error === 'MANUAL_PRINT_STARTED') {
      show(isAr ? 'راجع الطابعة وسجل الطباعة قبل أي إعادة.' : 'Check the printer and print log before any retry.', 'error');
      return;
    }
    const printWindow = window.open('about:blank', '_blank');
    if (!printWindow) {
      show(isAr ? 'اسمح بفتح نافذة الطباعة اليدوية ثم أعد المحاولة.' : 'Allow the manual print window, then retry.', 'error');
      return;
    }
    setManualHandoffJobId(job.id);
    try {
      const result = await handoffDesktopPrintJob(selectedBranchId, job.id);
      if (!result.success || !result.payload?.template) {
        printWindow.close();
        const uncertain = result.error === 'DESKTOP_PRINT_MANUAL_OUTCOME_UNKNOWN' || result.error === 'MANUAL_HANDOFF_RESULT_UNKNOWN';
        const message = uncertain
          ? (isAr ? 'لم تُفتح الطباعة اليدوية: قد يكون F2 استلم التذكرة أو تغيّرت حالتها. راجع الطابعة وسجل الطباعة قبل أي إعادة طباعة.' : 'Manual printing did not open: F2 may have claimed the ticket or its state changed. Check the printer and print log before any retry.')
          : (isAr ? 'تعذر سحب التذكرة من F2؛ لم تُفتح نافذة الطباعة.' : 'Could not withdraw the ticket from F2; the print window was not opened.');
        show(result.traceId ? message + ' (' + result.traceId + ')' : message, 'error');
        await loadPrintQueue();
        return;
      }
      const html = buildFixedThermalTemplateHtml(result.payload.template as FixedThermalTemplate);
      printWindow.document.open();
      printWindow.document.write(html);
      printWindow.document.close();
      addPrintPreviewExit(printWindow);
      printWindow.document.title = 'Premier — ' + job.station_code + ' — ' + (result.printerName || '');
      window.setTimeout(() => {
        if (printWindow.closed) return;
        void markDesktopPrintManualStarted(selectedBranchId, job.id).then((started) => {
          if (!started.success) {
            printWindow.close();
            show(
              isAr ? 'لم أفتح نافذة الطباعة لأن بدايتها غير مؤكدة. راجع الطابعة والسجل قبل أي إعادة.'
                : 'The print dialog was not opened because its start could not be confirmed. Check the printer and print log before retrying.',
              'error',
            );
            void loadPrintQueue();
            return;
          }
          if (!printWindow.closed) {
            printWindow.focus();
            printWindow.print();
          }
        });
      }, 300);
      show(
        isAr
          ? 'سُحبت التذكرة من طابور F2. اختر ' + (result.printerName || 'طابعة المحطة') + ' في نافذة المتصفح وتحقق من خروج الورقة.'
          : 'Ticket withdrawn from F2. Select ' + (result.printerName || 'the station printer') + ' in the browser dialog and verify the paper.',
        'info',
      );
      await loadPrintQueue();
    } catch {
      printWindow.close();
      show(isAr ? 'تعذر تأكيد تحويل التذكرة؛ راجع سجل الطباعة قبل أي إعادة محاولة.' : 'The handoff result could not be confirmed; check the print log before retrying.', 'error');
      await loadPrintQueue();
    } finally {
      setManualHandoffJobId(null);
    }
  };

  const loadBranchStations = useCallback(async () => {
    if (!selectedBranchId) {
      setBranchStations([]);
      setStationLoadFailed(false);
      return;
    }
    if (!branches.some((branch) => branch.id === selectedBranchId)) {
      setBranchStations([]);
      setStationLoadFailed(true);
      return;
    }
    try {
      const { data, error } = await catalog.getKitchenStationAssignments(selectedBranchId);
      if (error) throw error;
      const response = data as { success?: boolean; error?: string; stations?: BranchPrintStation[] } | null;
      if (!response?.success) throw new Error(response?.error || 'STATIONS_LOAD_FAILED');
      setBranchStations(response.stations || []);
      setStationLoadFailed(false);
    } catch {
      setBranchStations([]);
      setStationLoadFailed(true);
    }
  }, [branches, selectedBranchId]);

  const load = useCallback(async () => {
    if (reviewOnly || !canManagePrinters) return;
    setLoading(true);
    try {
      setRoutes(getLocalPrinterRoutes());
      setSilentPrint(isSilentPrintEnabled());
      setAutoDrawer(isAutoDrawerKickEnabled());
      const [detectedPrinters] = await Promise.all([getAvailablePrinters(), loadBranchStations()]);
      setPrinters(detectedPrinters);
    } finally {
      setLoading(false);
    }
  }, [canManagePrinters, loadBranchStations, reviewOnly]);

  useEffect(() => { void load(); }, [load]);
  if (!canManagePrinters) return null;

  const refresh = async () => {
    if (reviewOnly) return;
    setRefreshing(true);
    try {
      const [next] = await Promise.all([getAvailablePrinters(), loadBranchStations(), loadPrintQueue()]);
      setPrinters(next);
      show(isAr ? `تم اكتشاف ${next.length} طابعة على هذا الجهاز` : `Detected ${next.length} printers on this device`, next.length > 0 ? 'success' : 'info');
    } finally {
      setRefreshing(false);
    }
  };

  const save = async () => {
    if (reviewOnly) return;
    if (cloudAgentEnabled) {
      if (!selectedBranchId || !branches.some((branch) => branch.id === selectedBranchId && branch.is_active !== false)) {
        show(isAr ? 'اختر فرعًا مسموحًا لهذا المستخدم أولاً' : 'Choose an allowed branch first', 'error');
        return;
      }
      if (!silentPrint) {
        show(isAr ? 'فعّل الطباعة الصامتة أولًا قبل تشغيل وكيل الطباعة السحابية.' : 'Enable silent printing before enabling the cloud print agent.', 'error');
        return;
      }
    }
    setSilentPrintEnabled(silentPrint);
    setAutoDrawerKick(autoDrawer);
    saveLocalPrinterRoutes(routes);
    // Both Electron and browser/localhost transports are supported by CloudPrintAgent.
    // Persist only the operator's explicit selection; the agent independently checks transport availability.
    saveCloudPrintAgentConfig({ enabled: cloudAgentEnabled, branchId: selectedBranchId });
    const agentSynced = await applyLocalPrinterRoutes(routes);
    show(
      agentSynced
        ? (isAr ? 'تم حفظ الفرع ومسارات الطابعات لهذا الجهاز' : 'Branch and printer routes saved for this device')
        : (isAr ? 'تم الحفظ محليًا، لكن Local Print Agent غير متصل حاليًا' : 'Saved locally, but the Local Print Agent is not currently connected'),
      agentSynced ? 'success' : 'warning',
    );
  };

  const setRoute = (station: StationOption, printerName: string) => {
    setRoutes((previous) => {
      const next = { ...previous };
      const routeCodes = station.mirrorLegacyAliases ? (STATION_ROUTE_ALIASES[station.code] || [station.code]) : [station.code];
      for (const routeCode of routeCodes) {
        if (printerName) next[routeCode] = printerName;
        else delete next[routeCode];
      }
      return next;
    });
  };

  const testStation = async (station: string) => {
    if (reviewOnly) return;
    const printerName = routes[station];
    if (!printerName) {
      show(isAr ? 'اختر طابعة لهذه المحطة أولاً' : 'Choose a printer for this station first', 'error');
      return;
    }
    setTestingStation(station);
    try {
      const text = [
        '================================',
        'PREMIER F2 - TEST',
        `Station: ${station}`,
        `Printer: ${printerName}`,
        selectedBranch?.name ? `Branch: ${selectedBranch.name}` : branchName ? `Branch: ${branchName}` : '',
        new Date().toLocaleString(isAr ? 'ar-EG' : 'en-US'),
        '================================', '', '',
      ].filter(Boolean).join('\r\n');

      if (supportsDesktopQueue()) {
        if (!selectedBranchId) {
          show(isAr ? 'اختر الفرع قبل اختبار طابعة المحطة.' : 'Select the branch before testing its station printer.', 'error');
          return;
        }
        if (!resolveNativeStationForTest(station)) {
          show(isAr
            ? 'نوع محطة F2 لهذا الرمز غير محدد. اختبرها من تسجيل محطة ويندوز.'
            : 'This station code has no F2 route type. Test it from Windows station enrollment.', 'error');
          return;
        }
        const testId = globalThis.crypto?.randomUUID?.()
          || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const result = await printDesktopStationTest({
          branchId: selectedBranchId, stationCode: station, printerName, text, paperWidthMm: 80, testId,
        });
        show(
          result.success
            ? (isAr ? `قَبِل F2 إرسال ورقة اختبار إلى ${printerName}. تحقّق من خروج الورقة.` : `F2 accepted the test sheet for ${printerName}. Check the paper.`)
            : friendlyPrintError(result.error || 'PRINT_FAILED', isAr),
          result.success ? 'success' : 'error',
        );
        return;
      }

      show(
        isAr ? 'افتح Premier Desktop F2 لاختبار طابعة المحطة.' : 'Open Premier Desktop F2 to test the station printer.',
        'error',
      );
    } finally {
      setTestingStation(null);
    }
  };

  const testDrawer = async () => {
    if (reviewOnly) return;
    setTestingDrawer(true);
    try {
      const ok = await executeCashDrawerKick(routes.cashier);
      show(ok ? (isAr ? 'تم إرسال نبضة فتح درج النقدية' : 'Cash drawer pulse sent') : (isAr ? 'تعذر فتح الدرج' : 'Could not open cash drawer'), ok ? 'success' : 'error');
    } finally {
      setTestingDrawer(false);
    }
  };

  return (
    <div className="space-y-5">
      {reviewOnly ? (
        <div className="rounded-2xl border border-ui-border bg-ui-surface p-4" data-testid="windows-browser-print-review">
          <h2 className="font-bold text-ui-text">{isAr ? 'مراجعة طابور الطباعة من المتصفح' : 'Browser print queue review'}</h2>
          <p className="mt-1 text-xs text-ui-muted">{isAr ? 'عرض ومتابعة فقط من هذا الجهاز. إعداد طابعات ويندوز وإجراءات الطابور تتطلب اتصال برنامج الطباعة. طريقة طباعة البيع الحالية لم تتغير.' : 'Read-only review on this device. Windows printer setup and queue actions require a connected print agent. Existing POS printing is unchanged.'}</p>
          <label className="mt-3 block text-xs font-semibold text-ui-muted" htmlFor="windows-review-branch">{isAr ? 'فرع الطابور' : 'Queue branch'}</label>
          <Select id="windows-review-branch" value={selectedBranchId} onChange={event => setSelectedBranchId(event.target.value)}>
            <option value="">{isAr ? 'اختر الفرع المسموح' : 'Choose an allowed branch'}</option>
            {branches.filter(branch => branch.is_active !== false).map(branch => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
          </Select>
        </div>
      ) : <>
      <div className="rounded-2xl border border-ui-border bg-ui-surface p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2 text-ui-text"><Printer className="h-5 w-5 text-brand-600" /><h2 className="font-bold">{isAr ? 'Premier Print Agent' : 'Premier Print Agent'}</h2></div>
            <p className="mt-1 text-xs text-ui-subtle">{isAr ? 'الفروع تظهر حسب صلاحيات المستخدم وRLS، ومحطات الطباعة تُحمّل من إعدادات الفرع الحالية.' : 'Branches are limited by user access/RLS and print stations come from the current branch configuration.'}</p>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={refresh} disabled={refreshing}><RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} /><span>{isAr ? 'تحديث' : 'Refresh'}</span></Button>
            <Button size="sm" onClick={() => void save()}><Save className="h-4 w-4" /><span>{isAr ? 'حفظ' : 'Save'}</span></Button>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-2 text-xs">
          <span className="rounded-full border border-ui-border bg-ui-page px-2.5 py-1 text-ui-muted">{isRunningInElectron() ? (isAr ? 'Windows Agent متصل' : 'Windows Agent connected') : (isAr ? 'Browser / Local Agent' : 'Browser / Local Agent')}</span>
          <span className="rounded-full border border-ui-border bg-ui-page px-2.5 py-1 text-ui-muted">{isAr ? `${printers.length} طابعة` : `${printers.length} printers`}</span>
          {selectedBranch?.name ? <span className="rounded-full border border-ui-border bg-ui-page px-2.5 py-1 text-ui-muted">{isAr ? `الفرع: ${selectedBranch.name}` : `Branch: ${selectedBranch.name}`}</span> : null}
          {stationLoadFailed ? <span className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-amber-700">{isAr ? 'Fallback للمسارات القديمة مؤقتًا' : 'Temporary legacy route fallback'}</span> : null}
        </div>
      </div>

      <DesktopPrintEnrollment branchId={selectedBranchId} printers={printers} stations={branchStations} />

      <div className="rounded-2xl border border-ui-border bg-ui-surface p-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-500/10 text-brand-600"><Cloud className="h-5 w-5" /></div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-ui-text">{isAr ? 'ربط هذا الجهاز بالفرع' : 'Bind this device to a branch'}</p>
              <p className="mt-1 text-xs text-ui-subtle">{isAr ? 'يمكن تغيير الفرع من هذه الشاشة فقط لمن يملك settings.manage.' : 'Branch changes are available here only to users with settings.manage.'}</p>
            </div>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-[auto_minmax(220px,1fr)] sm:items-center">
            <label className="flex items-center gap-2 text-sm font-bold text-ui-text"><input type="checkbox" className="h-4 w-4" checked={cloudAgentEnabled} onChange={(event) => setCloudAgentEnabled(event.target.checked)} /><span>{isAr ? 'تفعيل الطباعة السحابية' : 'Enable cloud printing'}</span></label>
            <Select value={selectedBranchId} onChange={(event) => setSelectedBranchId(event.target.value)} disabled={!cloudAgentEnabled && !supportsDesktopQueue()}>
              <option value="">{isAr ? 'اختر الفرع المسموح' : 'Choose an allowed branch'}</option>
              {branches.filter((branch) => branch.is_active !== false).map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
            </Select>
          </div>
          <p className="mt-3 text-xs text-ui-subtle">{isAr ? 'يعمل الوكيل عبر تطبيق Windows أو خدمة Local Print Agent من المتصفح. يجب أن تبقى خدمة الطباعة والجلسة متصلتين؛ لن يستلم الوكيل مهامًا دون اكتشاف طابعة.' : 'The agent supports Windows desktop or browser with the Local Print Agent. Keep the session and print service available; no jobs are claimed without a detected printer.'}</p>
          {cloudAgentEnabled && <p role="status" className="mt-2 text-xs text-ui-warning">{isAr ? 'قبل الحفظ، راجع التذاكر المعلقة لهذا الفرع. عند اتصال الوكيل يمكن إرسال التذاكر القديمة الموجودة في الطابور؛ لا تفعّل الجهاز قبل مراجعتها.' : 'Before saving, review this branch’s pending tickets. Connecting the agent may submit old queued tickets; do not enable until they have been reviewed.'}</p>}
          {remoteBranchPrint?.id === selectedBranchId && <div className="mt-3 border-t border-ui-border pt-3">
            <p className="text-sm font-bold">{isAr ? 'طباعة طلبات المطبخ من هاتف الموظف' : 'Kitchen tickets from staff phones'}</p>
            <p className="mt-1 text-xs text-ui-subtle">{isAr
              ? 'بعد «إرسال للمطبخ»، يطبع جهاز الفرع المتصل تلقائيًا. طلب QR ينتظر قبول الموظف وإرساله للمطبخ.'
              : 'After Send to kitchen, the connected branch station prints automatically. QR orders still require staff acceptance and send.'}</p>
            <Button type="button" className="mt-2" disabled={savingRemoteBranchPrint} onClick={() => void toggleRemoteBranchKitchen()}>
              {remoteBranchPrint.enabled
                ? (isAr ? 'إيقاف الطباعة من أجهزة الفرع' : 'Turn off printing from branch devices')
                : (isAr ? 'تفعيل الطباعة من أجهزة الفرع' : 'Enable printing from branch devices')}
            </Button>
          </div>}

        </div>
      </>}

      <div className="rounded-2xl border border-ui-border bg-ui-surface p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-2 text-ui-text">
              <Cloud className="h-5 w-5 text-brand-600" />
              <h3 className="font-bold">{isAr ? 'طابور الطباعة السحابي' : 'Cloud print queue'}</h3>
            </div>
            <p className="mt-1 text-xs text-ui-subtle">
              {isAr ? `يعرض أوامر الطباعة لهذا الفرع مباشرة من قاعدة البيانات ويتحدث تلقائيًا كل ${reviewOnly ? 15 : 5} ثانية.` : `Shows this branch print jobs directly from the database and refreshes every ${reviewOnly ? 15 : 5} seconds.`}
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => void loadPrintQueue()} disabled={!selectedBranchId || queueLoading}>
            <RefreshCw className={`h-4 w-4 ${queueLoading ? 'animate-spin' : ''}`} />
            <span>{isAr ? 'تحديث الطابور' : 'Refresh queue'}</span>
          </Button>
        </div>

        <div className="mt-4 grid gap-2 sm:grid-cols-4">
          {[
            { key: 'pending' as const, ar: 'معلق', en: 'Pending', count: queueCounts.pending },
            { key: 'active' as const, ar: 'قيد التنفيذ', en: 'Active', count: queueCounts.active },
            { key: 'submitted' as const, ar: 'تم الإرسال', en: 'Submitted', count: queueCounts.submitted },
            { key: 'failed' as const, ar: 'فشل', en: 'Failed', count: queueCounts.failed },
          ].map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setQueueFilter(item.key)}
              className={`rounded-xl border px-3 py-2 text-start transition ${queueFilter === item.key ? 'border-brand-500 bg-brand-500/10' : 'border-ui-border bg-ui-page'}`}
            >
              <span className="block text-[11px] font-semibold text-ui-subtle">{isAr ? item.ar : item.en}</span>
              <span className="text-xl font-black text-ui-text">{item.count}</span>
            </button>
          ))}
        </div>

        {queueCounts.stale > 0 && <div className="mt-3 rounded-xl border border-ui-warning/30 bg-ui-warning-soft p-3 text-xs text-ui-warning" role="status">{isAr ? 'توجد تذاكر طباعة نشطة منذ أكثر من 10 دقائق. تحقق من اتصال وكيل الطباعة والطابعة قبل اتخاذ إجراء؛ لا تعِد إرسال الطلب تلقائيًا.' : 'Active print jobs older than ten minutes. Check the print agent and printer before taking action; do not resend automatically.'}</div>}
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => setQueueFilter('stale')} className={`rounded-full border px-3 py-1 text-xs font-bold ${queueFilter === 'stale' ? 'border-brand-500 bg-brand-500/10' : 'border-ui-border text-ui-muted'}`}>{isAr ? 'متأخرة' : 'Stale'} ({queueCounts.stale})</button>
          <button type="button" onClick={() => setQueueFilter('manual')} className={`rounded-full border px-3 py-1 text-xs font-bold ${queueFilter === 'manual' ? 'border-brand-500 bg-brand-500/10' : 'border-ui-border text-ui-muted'}`}>{isAr ? 'يدوي' : 'Manual'} ({queueCounts.manual})</button>
          <button type="button" onClick={() => setQueueFilter('review')} className={`rounded-full border px-3 py-1 text-xs font-bold ${queueFilter === 'review' ? 'border-brand-500 bg-brand-500/10' : 'border-ui-border text-ui-muted'}`}>{isAr ? 'مراجعة الإلغاء' : 'Void review'} ({queueCounts.review})</button>
          <button type="button" onClick={() => setQueueFilter('superseded')} className={`rounded-full border px-3 py-1 text-xs font-bold ${queueFilter === 'superseded' ? 'border-brand-500 bg-brand-500/10' : 'border-ui-border text-ui-muted'}`}>{isAr ? 'أُلغي قبل الطباعة' : 'Cancelled before printing'} ({queueCounts.superseded})</button>
          <button type="button" onClick={() => setQueueFilter('all')} className={`rounded-full border px-3 py-1 text-xs font-bold ${queueFilter === 'all' ? 'border-brand-500 bg-brand-500/10 text-brand-700' : 'border-ui-border text-ui-muted'}`}>
            {isAr ? 'الكل' : 'All'} ({scopedQueueJobs.length})
          </button>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <label className="flex min-w-[220px] flex-1 flex-col gap-1 text-xs font-semibold text-ui-muted">
            {isAr ? 'بحث في التذاكر المحملة' : 'Search loaded tickets'}
            <input type="search" value={queueSearch} onChange={(event) => setQueueSearch(event.target.value)}
              placeholder={isAr ? 'رقم الطلب، المحطة أو معرف التذكرة' : 'Order, station, or job ID'}
              data-testid="print-queue-search"
              className="h-9 rounded-lg border border-ui-border bg-ui-page px-3 text-sm text-ui-text" />
          </label>
          <span className="text-xs text-ui-muted">{isAr ? `المعروض: ${visibleQueueJobs.length} من ${scopedQueueJobs.length} تذكرة محملة` : `Showing ${visibleQueueJobs.length} of ${scopedQueueJobs.length} loaded jobs`}</span>
        </div>

        {queueError ? (
          <div className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{isAr ? 'تعذر قراءة طابور الطباعة: ' : 'Could not read print queue: '}{printQueueErrorLabel(queueError,isAr)}</span>
          </div>
        ) : null}

        <div className="mt-4 overflow-x-auto rounded-xl border border-ui-border">
          <table className="min-w-[900px] w-full text-xs">
            <thead className="bg-ui-page text-ui-muted">
              <tr>
                <th className="px-3 py-2 text-start">{isAr ? 'الوقت' : 'Time'}</th>
                <th className="px-3 py-2 text-start">{isAr ? 'الطلب' : 'Order'}</th>
                <th className="px-3 py-2 text-start">{isAr ? 'الطاولة' : 'Table'}</th>
                <th className="px-3 py-2 text-start">{isAr ? 'المحطة' : 'Station'}</th>
                <th className="px-3 py-2 text-start">{isAr ? 'الحالة' : 'Status'}</th>
                <th className="px-3 py-2 text-start">{isAr ? 'المحاولات' : 'Attempts'}</th>
                <th className="px-3 py-2 text-start">{isAr ? 'آخر خطأ' : 'Last error'}</th>
                <th className="px-3 py-2 text-start">{isAr ? 'التشخيص' : 'Diagnostics'}</th>
                <th className="px-3 py-2 text-start">{isAr ? 'إجراء' : 'Action'}</th>
              </tr>
            </thead>
            <tbody>
              {visibleQueueJobs.map((job) => {
                const label = printQueueJobSummary(job);
                const review = printQueueReviewLabel(job, isAr);
                return (
                  <tr key={job.id} className="border-t border-ui-border text-ui-text">
                    <td className="whitespace-nowrap px-3 py-2">{new Date(job.created_at).toLocaleString(isAr ? 'ar-EG' : 'en-US')}</td>
                    <td className="px-3 py-2 font-bold">{label.order}</td>
                    <td className="px-3 py-2">{label.table}</td>
                    <td className="px-3 py-2 font-mono">{job.station_code || '—'}</td>
                    <td className="px-3 py-2">
                      <span className="rounded-full border border-ui-border bg-ui-page px-2 py-1 font-bold">{printQueueStatusLabel(job, isAr)}{review && !isDeferredVoidReview(job) ? (isAr ? ' · مراجعة قديمة' : ' · Legacy review') : ''}</span>
                    </td>
                    <td className="px-3 py-2">{job.attempts}</td>
                    <td className="max-w-[280px] px-3 py-2 text-ui-muted" title={job.last_error || ''}>{review ? <><span>{review}</span>{job.last_error && <div className="mt-1">{printQueueErrorLabel(job.last_error, isAr)}</div>}</> : printQueueErrorLabel(job.last_error, isAr)}</td>
                    <td className="px-3 py-2"><button type="button" onClick={() => void copyQueueDiagnostics(job)}
                      className="inline-flex items-center gap-1 rounded-lg border border-ui-border px-2 py-1 text-ui-primary"
                      aria-label={isAr ? 'نسخ معلومات التذكرة' : 'Copy job diagnostics'}>
                      <Copy className="h-3.5 w-3.5" />{isAr ? 'نسخ' : 'Copy'}
                    </button></td>
                    <td className="px-3 py-2">
                      {reviewOnly ? '—' : (job.kind === 'kitchen' && can('pos.print_kitchen') || job.kind === 'receipt' && can('pos.receipt.print')) && job.status === 'manual' && job.last_error === 'MANUAL_PRINT_STARTED' ? (
                        <span className="inline-flex max-w-[220px] items-center gap-1 text-amber-800" role="status">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          {isAr ? 'راجع الطابعة والسجل قبل أي إعادة.' : 'Check printer and log before retrying.'}
                        </span>
                      ) : (job.kind === 'kitchen' && can('pos.print_kitchen') || job.kind === 'receipt' && can('pos.receipt.print')) && !isDeferredVoidReview(job) && (job.status === 'manual' && job.last_error === 'MANUAL_HANDOFF' || job.status === 'failed' || (job.status === 'pending' && !review && job.last_error !== 'KITCHEN_VOID_NATIVE_BIND_DEFERRED' && getDesktopConnectionState().kind !== 'ready')) ? (
                        <button type="button" disabled={manualHandoffJobId === job.id} onClick={() => void handoffQueueJobToManual(job)}
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-300 px-2 py-1 font-bold text-amber-800 disabled:opacity-50">
                          <Printer className="h-3.5 w-3.5" />{manualHandoffJobId === job.id ? (isAr ? 'جارٍ السحب...' : 'Withdrawing...') : (job.status === 'manual' ? (isAr ? 'استئناف نفس الطباعة' : 'Resume same print') : (isAr ? 'طباعة يدوية' : 'Manual print'))}
                        </button>
                      ) : '—'}
                    </td>
                  </tr>
                );
              })}
              {!queueLoading && visibleQueueJobs.length === 0 ? (
                <tr><td colSpan={9} className="px-3 py-8 text-center text-ui-muted">{isAr ? 'لا توجد أوامر في هذه الحالة.' : 'No jobs in this status.'}</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>

      {!reviewOnly && <>
      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-ui-border bg-ui-surface p-10 text-sm text-ui-muted"><RefreshCw className="h-4 w-4 animate-spin" /><span>{isAr ? 'جاري تحميل الطابعات والمحطات...' : 'Loading printers and stations...'}</span></div>
      ) : (
        <div className="grid gap-3">
          {stationOptions.map((station) => {
            const Icon = station.icon;
            return (
              <div key={station.code} className="rounded-2xl border border-ui-border bg-ui-surface p-4">
                <div className="grid gap-3 lg:grid-cols-[minmax(180px,0.8fr)_minmax(260px,1.4fr)_auto] lg:items-end">
                  <div className="flex items-center gap-3"><div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-500/10 text-brand-600"><Icon className="h-5 w-5" /></div><div><p className="text-sm font-bold text-ui-text">{isAr ? station.labelAr : station.labelEn}</p><p className="text-[11px] font-mono text-ui-subtle">{station.code}</p></div></div>
                  <Select value={routes[station.code] || ''} onChange={(event) => setRoute(station, event.target.value)}>
                    <option value="">{isAr ? 'بدون طابعة محددة' : 'No printer selected'}</option>
                    {printers.map((printer) => <option key={printer.name} value={printer.name}>{printer.displayName || printer.name}{printer.isDefault ? (isAr ? ' — الافتراضية' : ' — default') : ''}</option>)}
                  </Select>
                  <Button variant="outline" size="sm" onClick={() => void testStation(station.code)} disabled={!routes[station.code] || testingStation === station.code}><TestTube2 className="h-4 w-4" /><span>{isAr ? 'اختبار' : 'Test'}</span></Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-ui-border bg-ui-surface p-4"><input type="checkbox" className="mt-1 h-4 w-4" checked={silentPrint} onChange={(event) => setSilentPrint(event.target.checked)} /><div><p className="text-sm font-bold text-ui-text">{isAr ? 'الطباعة الصامتة' : 'Silent printing'}</p><p className="text-xs text-ui-subtle">{isAr ? 'تستخدم Premier Print Agent عند توفره.' : 'Uses Premier Print Agent when available.'}</p></div></label>
        <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-ui-border bg-ui-surface p-4"><input type="checkbox" className="mt-1 h-4 w-4" checked={autoDrawer} onChange={(event) => setAutoDrawer(event.target.checked)} /><div><p className="flex items-center gap-2 text-sm font-bold text-ui-text"><WalletCards className="h-4 w-4" />{isAr ? 'فتح درج النقدية تلقائيًا' : 'Automatic cash drawer'}</p><p className="text-xs text-ui-subtle">{isAr ? 'يستخدم طابعة الكاشير المحددة.' : 'Uses the selected cashier printer.'}</p></div></label>
      </div>
      <div className="flex justify-end"><Button variant="outline" onClick={() => void testDrawer()} disabled={!routes.cashier || testingDrawer}><WalletCards className="h-4 w-4" /><span>{isAr ? 'اختبار درج النقدية' : 'Test Cash Drawer'}</span></Button></div>
      </>}
    </div>
  );
}