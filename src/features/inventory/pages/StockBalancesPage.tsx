import '@/components/design/premierNativeRegister.css';
import { WorkspaceControls } from '@/components/WorkspaceToolbar';
import { useDirectInventoryToolbar } from '../components/InventoryRegisterTools';
import { RecordFocus, useRecordFocus } from '@/components/RecordFocus';
import { useSearchParams } from 'react-router-dom';
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import { supabase } from '@/api';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { useBranchScope } from '@/lib/branchScope';
import { useBranchFilter } from '@/lib/useBranchFilter';
import { useBranches } from '@/hooks/useBranches';
import { DesignSurface, DesignPageHeader } from '@/components/design';

type Balance = { key: string; itemId: string; kind: 'product' | 'raw' | 'manufactured'; name: string; branch: string; warehouse: string; quantity: number; unitCost: number; salePrice: number; costSource: string };


const PAGE_SIZE = 1000;
async function allRows(table: string, columns: string, branchIds: string[], item?: string): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  for (let start = 0; ; start += PAGE_SIZE) {
    let query = supabase.from(table).select(columns).in('branch_id', branchIds);
    if (item) query = query.eq('item_id', item);
    query = table === 'v_current_stock_position'
      ? query.order('branch_id').order('item_type').order('item_id').order('warehouse_id')
      : query.order('id');
    const { data, error } = await query.range(start, start + PAGE_SIZE - 1);
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error('تعذّر التحقق من أرصدة المخزون / Could not confirm stock balances');
    const page = data as unknown as Record<string, unknown>[];
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
  }
}
export function StockBalancesPage() {
  const { lang } = useLanguage();
  const { user, session, loading: authLoading } = useAuth();
  const actorId = !authLoading && user?.is_active === true && session?.user.id === user.id ? user.id : null;
  const record = useRecordFocus();
  const direct = useDirectInventoryToolbar();
  const [params] = useSearchParams();
  const fromDashboard = params.get('scope') === 'selected';
  const { selectedBranchIds } = useBranchScope();
  const ar = lang === 'ar';
  const fixedBranch = useBranchFilter();
  const { branches, loading: branchesLoading } = useBranches();
  const [branch, setBranch] = useState('');
  const [warehouse, setWarehouse] = useState('');
  const [kind, setKind] = useState('all');
  const [status, setStatus] = useState('all');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<Balance[]>([]);
  const [warehouses, setWarehouses] = useState<{ id: string; branch_id: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const ids = record.id ? selectedBranchIds
    : fromDashboard ? (branch && selectedBranchIds.includes(branch) ? [branch] : selectedBranchIds)
      : fixedBranch ? [fixedBranch] : branch ? [branch] : branches.map(b => b.id);
  const scopeKey = JSON.stringify([actorId, ids, record.id || null]);
  const [settledScope, setSettledScope] = useState<string | null>(null);
  // The warehouse filter belongs to the branch selection, not a previous scope.
  useLayoutEffect(() => { setWarehouse(''); }, [scopeKey]);
  useEffect(() => {
    if (authLoading || branchesLoading) return;
    const [requestedActor, requestedIds, requestedItem] = JSON.parse(scopeKey) as [string | null, string[], string | null];
    if (!requestedActor || !requestedIds.length) {
      setRows([]); setWarehouses([]); setError(''); setBusy(false); setSettledScope(scopeKey);
      return;
    }
    let cancelled = false;
    setBusy(true); setError(''); setRows([]); setWarehouses([]);
    (async () => {
      try {
        const [balanceRows, warehouseRows] = await Promise.all([
          allRows('v_current_stock_position', 'item_type,item_id,item_name,branch_id,warehouse_id,quantity,unit_cost,sale_price,cost_source', requestedIds, requestedItem || undefined),
          allRows('warehouses', 'id,branch_id,name', requestedIds),
        ]);
        if (cancelled) return;
        const whs = warehouseRows as { id: string; branch_id: string; name: string }[];
        setWarehouses(whs);
        setWarehouse(previous => previous && !whs.some(w => w.id === previous) ? '' : previous);
        setRows(balanceRows.map(row => ({
          key: [row.item_type,row.branch_id,row.warehouse_id,row.item_id].join(':'),
          itemId: String(row.item_id),
          kind: row.item_type as Balance['kind'],
          name: String(row.item_name),
          branch: String(row.branch_id),
          warehouse: String(row.warehouse_id),
          quantity: Number(row.quantity),
          unitCost: Number(row.unit_cost ?? 0),
          salePrice: Number(row.sale_price ?? 0),
          costSource: String(row.cost_source ?? ''),
        })));
      } catch (e) { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); }
      finally { if (!cancelled) { setBusy(false); setSettledScope(scopeKey); } }
    })();
    return () => { cancelled = true; };
  }, [scopeKey, authLoading, branchesLoading, revision]);
  const scopePending = authLoading || branchesLoading || busy || settledScope !== scopeKey;
  const currentRows = !scopePending && !error ? rows : [];
  const currentWarehouses = !scopePending && !error ? warehouses : [];
  const result = useMemo(() => currentRows.filter(r => record.id ? r.itemId === record.id :
    (!warehouse || r.warehouse === warehouse) &&
    (kind === 'all' || r.kind === kind) &&
    (status === 'all' || (status === 'negative' ? r.quantity < 0 : status === 'positive' ? r.quantity > 0 : r.quantity === 0)) &&
    r.name.toLowerCase().includes(search.trim().toLowerCase())
  ).sort((a, b) => a.name.localeCompare(b.name, ar ? 'ar' : 'en')), [currentRows, warehouse, kind, status, search, ar, record.id]);
  const filterBranches = fromDashboard ? branches.filter(b => selectedBranchIds.includes(b.id)) : branches;
  const warehouseName = new Map(currentWarehouses.map(w => [w.id, w.name]));
  const branchName = new Map(branches.map(b => [b.id, b.name]));
  const label = (k: Balance['kind']) => k === 'raw' ? (ar ? 'خام' : 'Raw') : k === 'manufactured' ? (ar ? 'مصنّع' : 'Manufactured') : (ar ? 'منتج' : 'Product');
  const searchControl = (
    <div className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-ui-border bg-ui-page-alt px-3 sm:max-w-sm">
      <Search size={16} className="shrink-0 text-ui-muted" />
      <input aria-label={ar ? 'بحث' : 'Search'} placeholder={ar ? 'بحث بالاسم' : 'Search by name'} value={search} onChange={e=>setSearch(e.target.value)} className="h-10 w-full min-w-0 bg-transparent text-sm text-ui-text outline-none"/>
    </div>
  );
  return <DesignSurface testId="stock-balances-page" className="premier-native-register">
    {record.id && <RecordFocus onClear={record.clear} />}
    <DesignPageHeader title={ar ? 'الأرصدة المتاحة' : 'Available stock balances'} subtitle={ar ? 'المنتجات والخامات والمصنّعات — بما فيها الأرصدة الموجبة والسالبة والصفرية' : 'Products, raw materials and manufactured units — including positive, negative and zero balances'} actions={
<button type="button" onClick={()=>setRevision(n=>n+1)} className="rounded-lg border border-ui-border p-2 flex items-center gap-2"><RefreshCw size={16}/>{ar ? 'تحديث' : 'Refresh'}</button>
    } />
    {!record.id && direct && <WorkspaceControls><div data-inventory-register-search="">{searchControl}</div></WorkspaceControls>}
    {!record.id && (
      <WorkspaceControls filters active={!!branch || !!warehouse || kind !== 'all' || status !== 'all'}>
        <div className="grid gap-2 sm:grid-cols-2">
        {(!fixedBranch || fromDashboard && filterBranches.length > 1) && <select aria-label={ar ? 'الفرع' : 'Branch'} className="rounded-lg border border-ui-border bg-ui-surface p-2" value={branch} onChange={e => {setBranch(e.target.value);setWarehouse('');}}><option value="">{fromDashboard ? (ar ? 'الفروع المختارة' : 'Selected branches') : (ar ? 'كل الفروع' : 'All branches')}</option>{filterBranches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}
        <select aria-label={ar ? 'المخزن' : 'Warehouse'} className="rounded-lg border border-ui-border bg-ui-surface p-2" value={warehouse} onChange={e => setWarehouse(e.target.value)}><option value="">{ar ? 'كل المخازن' : 'All warehouses'}</option>{currentWarehouses.filter(w => ids.includes(w.branch_id)).map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
        <select aria-label={ar ? 'النوع' : 'Type'} className="rounded-lg border border-ui-border bg-ui-surface p-2" value={kind} onChange={e=>setKind(e.target.value)}><option value="all">{ar ? 'كل الأنواع' : 'All types'}</option><option value="product">{ar ? 'المنتجات' : 'Products'}</option><option value="raw">{ar ? 'الخامات' : 'Raw materials'}</option><option value="manufactured">{ar ? 'المصنّعات' : 'Manufactured'}</option></select>
        <select aria-label={ar ? 'حالة الرصيد' : 'Balance status'} className="rounded-lg border border-ui-border bg-ui-surface p-2" value={status} onChange={e=>setStatus(e.target.value)}><option value="all">{ar ? 'كل الأرصدة' : 'All balances'}</option><option value="positive">{ar ? 'موجب' : 'Positive'}</option><option value="negative">{ar ? 'سالب' : 'Negative'}</option><option value="zero">{ar ? 'صفر' : 'Zero'}</option></select>
        </div>
      </WorkspaceControls>
    )}
    <div className="space-y-3 rounded-2xl border border-ui-border bg-ui-surface p-3 sm:p-4">
      {!record.id && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {!direct && searchControl}
          <div className="text-xs font-medium text-ui-muted sm:text-sm">{ar ? 'عدد الأرصدة المعروضة:' : 'Shown balances:'} {scopePending || error ? '—' : result.length} · {ar ? 'السالبة:' : 'Negative:'} {scopePending || error ? '—' : result.filter(r=>r.quantity<0).length} · {ar ? 'الموجبة:' : 'Positive:'} {scopePending || error ? '—' : result.filter(r=>r.quantity>0).length}</div>
        </div>
      )}
      {record.id && <div className="text-sm text-ui-muted">{ar ? 'عدد الأرصدة المعروضة:' : 'Shown balances:'} {scopePending || error ? '—' : result.length} · {ar ? 'السالبة:' : 'Negative:'} {scopePending || error ? '—' : result.filter(r=>r.quantity<0).length} · {ar ? 'الموجبة:' : 'Positive:'} {scopePending || error ? '—' : result.filter(r=>r.quantity>0).length}</div>}
      {!scopePending && error && <p role="alert" className="text-red-600">{error}</p>}
      {scopePending ? <p role="status">{ar ? 'جاري تحميل الأرصدة...' : 'Loading balances...'}</p> : error ? null : <div className="overflow-x-auto"><table className="w-full text-sm text-start"><thead><tr className="border-b border-ui-border"><th className="p-3 text-start">{ar ? 'الصنف' : 'Item'}</th><th className="p-3 text-start">{ar ? 'النوع' : 'Type'}</th><th className="p-3 text-start">{ar ? 'الفرع' : 'Branch'}</th><th className="p-3 text-start">{ar ? 'المخزن' : 'Warehouse'}</th><th className="p-3 text-end">{ar ? 'الرصيد' : 'Balance'}</th><th className="p-3 text-end">{ar ? 'التكلفة الحالية للوحدة' : 'Current unit cost'}</th><th className="p-3 text-end">{ar ? 'قيمة الرصيد' : 'Stock value'}</th><th className="p-3 text-end">{ar ? 'سعر البيع الحالي' : 'Current sale price'}</th></tr></thead><tbody>{result.map(r=><tr key={r.key} className="border-b border-ui-border"><td className="p-3">{r.name}</td><td className="p-3">{label(r.kind)}</td><td className="p-3">{branchName.get(r.branch) || r.branch}</td><td className="p-3">{warehouseName.get(r.warehouse) || r.warehouse}</td><td dir="ltr" className={`p-3 text-end font-semibold tabular-nums ${r.quantity < 0 ? 'text-red-600' : r.quantity > 0 ? 'text-green-600' : 'text-ui-muted'}`}>{r.quantity.toLocaleString(undefined,{ maximumFractionDigits:4 })}</td><td className="p-3 text-end tabular-nums" title={r.costSource}>{r.costSource === 'unknown' && r.quantity !== 0 ? '—' : r.unitCost.toLocaleString(undefined,{maximumFractionDigits:4})}</td><td className="p-3 text-end tabular-nums"><bdi>{r.costSource === 'unknown' && r.quantity !== 0 ? '—' : (r.quantity * r.unitCost).toLocaleString(undefined, { maximumFractionDigits: 2 })}</bdi></td><td className="p-3 text-end tabular-nums">{r.kind === 'raw' ? '—' : r.salePrice.toLocaleString(undefined,{maximumFractionDigits:4})}</td></tr>)}</tbody></table>{!result.length && <p className="p-6 text-center text-ui-muted">{ar ? 'لا توجد أرصدة مطابقة' : 'No matching balances'}</p>}</div>}
      <p className="text-xs text-ui-muted">{ar ? 'يتم عرض الأرصدة المسجلة حسب المخزن. العناصر التي لم تُسجل لها أي حركة مخزنية بعد لا تظهر.' : 'Shows recorded warehouse balances. Items without any warehouse movement are not shown.'}</p>
    </div>
  </DesignSurface>;
}
