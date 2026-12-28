import { ProcurementRegisterTools } from '../components/ProcurementRegisterTools';
import { renderPremierDesktopTable } from '@/components/design/renderPremierDesktopTable';
import { useMovementActors } from '@/hooks/useMovementActors';
import { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PackageOpen, Save, History, Trophy } from 'lucide-react';
import * as api from '@/api';
import { useLanguage } from '@/context/LanguageContext';
import { useBranchFilter } from '@/lib/useBranchFilter';
import { useBranchScope } from '@/lib/branchScope';
import { useToast } from '@/components/Toast';
import { DesignSurface, DesignPageHeader, DesignPanel } from '@/components/design';
import { DataTable, type Column } from '@/components/DataTable';
import { Button } from '@/components/Button';
import { Modal } from '@/components/Modal';
import { BranchBadge } from '@/components/BranchBadge';
import { formatDate, formatCurrency } from '@/lib/format';
import { useCan } from '@/lib/permissions';
import { useSettings } from '@/context/SettingsContext';
import { useBranches } from '@/hooks/useBranches';
import type { RpcResult, PurchaseBackorderRow, PurchaseReceiptRow, SupplierEvaluationRow, ReceiveLineInput } from '@/lib/types';
import { purchaseReceiptFailureMessage } from '@/features/trade/utils/purchaseReceiptErrors';

interface ReceivingLine {
  purchase_item_id: string;
  name: string;
  unit_name: string;
  ordered: number;
  received: number;
  unit_cost: number;
  qty: string;
}

type Tab = 'backorders' | 'receipts' | 'evaluation';

export function ReceivingPage() {
  const { t, lang } = useLanguage();
  const branchFilter = useBranchFilter();
  const branchScope = useBranchScope();
  const scopedBranchIds = branchScope.selectedBranchIds;
  const [searchParams, setSearchParams] = useSearchParams();
  const { show } = useToast();
  const can = useCan();
  const { branches } = useBranches();
  const { effectiveSettings } = useSettings();
  const currency = effectiveSettings(branchFilter)?.currency || 'EGP';
  const [tab, setTab] = useState<Tab>('backorders');

  const [backorders, setBackorders] = useState<PurchaseBackorderRow[]>([]);
  const [boLoading, setBoLoading] = useState(false);
  const [receipts, setReceipts] = useState<PurchaseReceiptRow[]>([]);
  const [rLoading, setRLoading] = useState(false);
  const [evaluation, setEvaluation] = useState<SupplierEvaluationRow[]>([]);
  const [evLoading, setEvLoading] = useState(false);

  const [receiveModal, setReceiveModal] = useState<PurchaseBackorderRow | null>(null);
  const [lines, setLines] = useState<ReceivingLine[]>([]);
  const [saving, setSaving] = useState(false);
  const receiptLock = useRef(false);

  const branchName = useCallback((branchId: string | null | undefined) => branches.find((b) => b.id === branchId)?.name || '-', [branches]);

  const loadBackorders = useCallback(async () => {
    setBoLoading(true);
    try {
      const results = await Promise.all(
        scopedBranchIds.map((branchId) => api.procurement.getPurchaseBackorders({ p_branch_id: branchId })),
      );
      const rows = results.flatMap((result) => ((result.data as PurchaseBackorderRow[]) || []));
      setBackorders(rows.map((r) => ({ ...r, id: r.purchase_item_id })));
    } finally {
      setBoLoading(false);
    }
  }, [branchScope.scopeKey]);

  const loadReceipts = useCallback(async () => {
    setRLoading(true);
    try {
      const results = await Promise.all(
        scopedBranchIds.map((branchId) => api.procurement.getPurchaseReceipts({ p_branch_id: branchId })),
      );
      const rows = results.flatMap((result) => ((result.data as PurchaseReceiptRow[]) || []));
      setReceipts(rows.map((r) => ({ ...r, id: r.receipt_id })));
    } finally {
      setRLoading(false);
    }
  }, [branchScope.scopeKey]);

  const loadEvaluation = useCallback(async () => {
    setEvLoading(true);
    try {
      const results = await Promise.all(
        scopedBranchIds.map(async (branchId) => {
          const result = await api.procurement.getSupplierEvaluation({ p_branch_id: branchId });
          return { branchId, rows: ((result.data as SupplierEvaluationRow[]) || []) };
        }),
      );
      const rows = results.flatMap(({ branchId, rows }) =>
        rows.map((row) => ({ ...row, id: `${branchId}:${row.supplier_id}`, branch_id: branchId } as SupplierEvaluationRow & { id: string; branch_id: string })),
      );
      setEvaluation(rows as SupplierEvaluationRow[]);
    } finally {
      setEvLoading(false);
    }
  }, [branchScope.scopeKey]);

  useEffect(() => {
    loadBackorders();
    loadReceipts();
  }, [loadBackorders, loadReceipts]);

  const openTab = (next: Tab) => {
    setTab(next);
    if (next === 'evaluation') loadEvaluation();
    if (next === 'receipts') loadReceipts();
    if (next === 'backorders') loadBackorders();
  };

  const openReceive = useCallback((row: PurchaseBackorderRow) => {
    const purchaseRows = backorders.filter((candidate) => candidate.purchase_id === row.purchase_id);
    const rows = purchaseRows.length > 0 ? purchaseRows : [row];
    setReceiveModal(row);
    setLines(rows.map((line) => ({
      purchase_item_id: line.purchase_item_id,
      name: line.item_name,
      unit_name: line.unit_name,
      ordered: line.ordered_quantity,
      received: line.received_quantity,
      unit_cost: line.unit_cost,
      qty: '',
    })));
  }, [backorders]);

  useEffect(() => {
    const purchaseId = searchParams.get('purchaseId');
    if (!purchaseId || boLoading || backorders.length === 0) return;
    const target = backorders.find((row) => row.purchase_id === purchaseId);
    if (target) {
      openReceive(target);
    } else {
      show(
        lang === 'ar'
          ? 'لا توجد بنود متبقية قابلة للاستلام لهذا أمر الشراء.'
          : 'No remaining receivable items were found for this purchase order.',
        'error',
      );
    }
    const next = new URLSearchParams(searchParams);
    next.delete('purchaseId');
    setSearchParams(next, { replace: true });
  }, [backorders, boLoading, lang, openReceive, searchParams, setSearchParams, show]);

  const updateQty = (i: number, qty: string) => setLines(lines.map((l, idx) => idx === i ? { ...l, qty } : l));

  const saveReceipt = async () => {
    if (!receiveModal || receiptLock.current || !can('purchases.receiving')) return;
    if (lines.some(line => line.qty.trim() !== '' && (!Number.isFinite(Number(line.qty)) || Number(line.qty) < 0))) { show(lang === 'ar' ? 'كمية الاستلام غير صالحة.' : 'Invalid receipt quantity.', 'error'); return; }

    const overRemaining = lines.find((l) => {
      const qty = parseFloat(l.qty);
      return Number.isFinite(qty) && qty > l.ordered - l.received;
    });
    if (overRemaining) {
      show(
        lang === 'ar'
          ? `كمية استلام ${overRemaining.name} أكبر من المتبقي (${overRemaining.ordered - overRemaining.received}).`
          : `Receipt quantity for ${overRemaining.name} exceeds the remaining quantity (${overRemaining.ordered - overRemaining.received}).`,
        'error',
      );
      return;
    }

    const items = lines
      .filter((l) => parseFloat(l.qty) > 0)
      .map((l): ReceiveLineInput => ({ purchase_item_id: l.purchase_item_id, quantity_received: parseFloat(l.qty) }));
    if (items.length === 0) { show(t('required') + ': ' + t('receiveItems'), 'error'); return; }

    receiptLock.current = true;
    setSaving(true);
    try {
      const { data, error: err } = await api.procurement.receivePurchaseOrder({
        p_purchase_id: receiveModal.purchase_id,
        p_receipt_items: items,
      });
      if (err) {
        show(purchaseReceiptFailureMessage(
          { error: err.message, detail: err.details },
          lang === 'ar' ? 'ar' : 'en',
        ) || err.message, 'error');
        return;
      }
      const result = data as (RpcResult & { fully_received?: boolean; detail?: string }) | null;
      if (!result?.success) {
        show(purchaseReceiptFailureMessage(result, lang === 'ar' ? 'ar' : 'en')
          || result?.detail || result?.error || t('error'), 'error');
        return;
      }
      show(result.fully_received ? t('fullyReceived') : t('partiallyReceived'), 'success');
      setReceiveModal(null);
      loadBackorders();
      loadReceipts();
    } catch {
      // A dropped connection may occur AFTER the server commits a GRN.
      // Never claim the receipt failed or automatically repeat it.
      show(lang === 'ar'
        ? 'تعذر التأكد من نتيجة الاستلام بسبب الاتصال. راجع سندات الاستلام قبل إعادة الإرسال لتجنب التكرار.'
        : 'Could not confirm the receipt outcome due to a connection error. Check saved receipts before submitting again to avoid duplicates.',
      'error');
      setReceiveModal(null);
      loadBackorders();
      loadReceipts();
    } finally {
      receiptLock.current = false;
      setSaving(false);
    }
  };

  const boColumns: Column<PurchaseBackorderRow>[] = [
    { key: 'invoice_number', header: t('purchaseOrder'), render: (r) => <span className="font-medium text-ui-text">{r.invoice_number}</span> },
    { key: 'supplier_name', header: t('supplier'), render: (r) => r.supplier_name },
    { key: 'branch', header: t('branch'), render: (r) => <BranchBadge name={branchName(r.branch_id)} /> },
    { key: 'item_name', header: t('item'), render: (r) => r.item_name },
    { key: 'unit_name', header: lang === 'ar' ? 'الوحدة' : 'Unit', render: (r) => r.unit_name || '-' },
    { key: 'ordered_quantity', header: t('orderedQty'), render: (r) => r.ordered_quantity },
    { key: 'received_quantity', header: t('receivedQty'), render: (r) => r.received_quantity },
    { key: 'remaining', header: t('remainingQty'), render: (r) => <span className="font-semibold text-ui-danger">{r.remaining}</span> },
    { key: 'unit_cost', header: t('unitCost'), render: (r) => formatCurrency(r.unit_cost, currency, lang) },
    { key: 'remaining_value', header: lang === 'ar' ? 'قيمة المتبقي' : 'Remaining Value', render: (r) => formatCurrency(Number(r.remaining || 0) * Number(r.unit_cost || 0), currency, lang) },
    { key: 'actions', header: t('actions'), render: (r) => can('purchases.receiving') ? (
      <Button size="sm" onClick={() => openReceive(r)}><PackageOpen className="w-4 h-4" /> {t('receive')}</Button>
    ) : null },
  ];

  const actors = useMovementActors('purchase_receipts', receipts, row => row.receipt_id);
  const rColumns: Column<PurchaseReceiptRow>[] = [
    actors.column('received_by', lang === 'ar' ? 'استلم بواسطة' : 'Received by', lang === 'ar'),
    { key: 'receipt_number', header: t('receiptNumber'), render: (r) => <span className="font-medium text-ui-text">{r.receipt_number}</span> },
    { key: 'invoice_number', header: t('purchaseOrder'), render: (r) => r.invoice_number },
    { key: 'supplier_name', header: t('supplier'), render: (r) => r.supplier_name },
    { key: 'branch', header: t('branch'), render: (r) => <BranchBadge name={branchName(r.branch_id)} /> },
    { key: 'item_count', header: t('itemsReceived'), render: (r) => r.item_count },
    { key: 'total_quantity', header: t('receivedQty'), render: (r) => r.total_quantity },
    { key: 'received_at', header: t('receivedAt'), render: (r) => formatDate(r.received_at, lang) },
  ];

  const evColumns: Column<SupplierEvaluationRow & { branch_id?: string }>[] = [
    { key: 'branch_id', header: t('branch'), render: (r) => <BranchBadge name={branchName(r.branch_id)} /> },
    { key: 'supplier_name', header: t('supplier'), render: (r) => <span className="font-medium text-ui-text">{r.supplier_name}</span> },
    { key: 'orders_count', header: t('ordersCount'), render: (r) => r.orders_count },
    { key: 'total_purchased', header: t('totalPurchases'), render: (r) => <span className="font-semibold">{formatCurrency(r.total_purchased, currency, lang)}</span> },
    { key: 'total_returned', header: t('totalReturned'), render: (r) => formatCurrency(r.total_returned, currency, lang) },
    { key: 'return_rate', header: t('returnRate'), render: (r) => `${r.return_rate}%` },
    { key: 'avg_order_value', header: t('avgOrderValue'), render: (r) => formatCurrency(r.avg_order_value, currency, lang) },
    { key: 'quotations_count', header: t('quotationsCount'), render: (r) => r.quotations_count },
    { key: 'last_purchase_at', header: t('lastPurchaseAt'), render: (r) => (r.last_purchase_at ? formatDate(r.last_purchase_at, lang) : '-') },
  ];

  return (
    <DesignSurface testId="receiving-page">
      <DesignPageHeader title={t('receiving')} />
      <ProcurementRegisterTools testId="receiving-register-tools" inlineClassName="flex gap-2 mb-4">
        <Button size="sm" variant={tab === 'backorders' ? 'primary' : 'outline'} onClick={() => openTab('backorders')}><PackageOpen className="w-4 h-4" /> {t('backorders')}</Button>
        <Button size="sm" variant={tab === 'receipts' ? 'primary' : 'outline'} onClick={() => openTab('receipts')}><History className="w-4 h-4" /> {t('receipts')}</Button>
        <Button size="sm" variant={tab === 'evaluation' ? 'primary' : 'outline'} onClick={() => openTab('evaluation')}><Trophy className="w-4 h-4" /> {t('supplierEvaluation')}</Button>
      </ProcurementRegisterTools>

      {tab === 'backorders' && (
        <DesignPanel testId="backorders-panel">
          <DataTable renderDesktopTable={renderPremierDesktopTable} columns={boColumns} data={backorders} loading={boLoading} emptyMessage={t('noData')} />
        </DesignPanel>
      )}
      {tab === 'receipts' && (
        <DesignPanel testId="receipts-panel">
          <DataTable renderDesktopTable={renderPremierDesktopTable} columns={rColumns} data={receipts} loading={rLoading} emptyMessage={t('noData')} />
        </DesignPanel>
      )}
      {tab === 'evaluation' && (
        <DesignPanel testId="evaluation-panel">
          <DataTable renderDesktopTable={renderPremierDesktopTable} columns={evColumns} data={evaluation as Array<SupplierEvaluationRow & { branch_id?: string }>} loading={evLoading} emptyMessage={t('noData')} />
        </DesignPanel>
      )}

      <Modal open={!!receiveModal} onClose={() => setReceiveModal(null)} title={t('receiveItems')} size="lg">
        {receiveModal && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div><span className="text-ui-subtle">{t('purchaseOrder')}: </span><span className="font-medium">{receiveModal.invoice_number}</span></div>
              <div><span className="text-ui-subtle">{t('supplier')}: </span><span className="font-medium">{receiveModal.supplier_name}</span></div>
              <div className="col-span-2 flex items-center gap-2"><span className="text-ui-subtle">{t('branch')}: </span><BranchBadge name={branchName(receiveModal.branch_id)} /></div>
            </div>
            <table className="w-full text-sm">
              <thead><tr className="border-b border-ui-border">
                <th className="text-start py-2 font-semibold text-ui-muted">{t('item')}</th>
                <th className="text-center py-2 font-semibold text-ui-muted">{lang === 'ar' ? 'الوحدة' : 'Unit'}</th>
                <th className="text-center py-2 font-semibold text-ui-muted">{t('orderedQty')}</th>
                <th className="text-center py-2 font-semibold text-ui-muted">{t('receivedQty')}</th>
                <th className="text-center py-2 font-semibold text-ui-muted">{t('remainingQty')}</th>
                <th className="text-center py-2 font-semibold text-ui-muted">{t('unitCost')}</th>
                <th className="text-center py-2 font-semibold text-ui-muted">{t('receive')}</th>
                <th className="text-end py-2 font-semibold text-ui-muted">{lang === 'ar' ? 'قيمة الاستلام' : 'Receipt Value'}</th>
              </tr></thead>
              <tbody>
                {lines.map((l, i) => {
                  const receiptQty = parseFloat(l.qty) || 0;
                  return (
                    <tr key={l.purchase_item_id} className="border-b border-ui-border">
                      <td className="py-2 text-ui-text">{l.name}</td>
                      <td className="py-2 text-center text-ui-text">{l.unit_name || '-'}</td>
                      <td className="py-2 text-center text-ui-text">{l.ordered}</td>
                      <td className="py-2 text-center text-ui-text">{l.received}</td>
                      <td className="py-2 text-center font-semibold text-ui-danger">{l.ordered - l.received}</td>
                      <td className="py-2 text-center text-ui-text">{formatCurrency(l.unit_cost, currency, lang)}</td>
                      <td className="py-2 text-center">
                        <input type="number" min="0" max={l.ordered - l.received} step="0.01" value={l.qty} placeholder="0" onChange={(e) => updateQty(i, e.target.value)} className="w-24 rounded-md border border-ui-border bg-ui-surface px-2 py-1 text-sm" />
                      </td>
                      <td className="py-2 text-end font-medium text-ui-text">{formatCurrency(receiptQty * Number(l.unit_cost || 0), currency, lang)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="flex justify-end gap-2 pt-2 border-t border-ui-border">
              <Button variant="secondary" onClick={() => setReceiveModal(null)}>{t('cancel')}</Button>
              <Button onClick={saveReceipt} disabled={saving}><Save className="w-4 h-4" /> {saving ? t('loading') : t('save')}</Button>
            </div>
          </div>
        )}
      </Modal>
    </DesignSurface>
  );
}
