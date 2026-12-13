import { Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { productComponentCopy, type ComponentCopyKind, type ComponentCopyRow, type ComponentCopyState } from '@/api/domains/product-component-copy';
import { useLanguage } from '@/context/LanguageContext';
import { useCan } from '@/lib/permissions';
import { supabase } from '@/api';
import { invalidatePosCatalogCache } from '@/core/offline/invalidatePosCatalogCache';

interface ProductChoice { id: string; name: string; name_en: string | null }

interface ProductDetailCompositionCopyProps {
  productId: string;
  branchId: string;
}

const formatQuantity = (value: number) => String(value);

function describeCopyError(error: { message?: string } | null, ar: boolean) {
  const message = error?.message || '';
  if (/COMPONENT_COPY_(?:REFRESH_REQUIRED|SELECTION_CHANGED)/.test(message)) return ar
    ? 'تغيّرت المكوّنات بعد العرض. حدّث البيانات واعمل معاينة جديدة.'
    : 'The components changed. Reload them and make a new preview.';
  if (/COMPONENT_COPY_YIELD_PRECISION/.test(message)) return ar
    ? 'إنتاج الوصفتين مختلف، ولا يمكن تحويل الكمية بدقة إلى أربع خانات عشرية.'
    : 'The recipe yields differ and the quantity cannot be converted exactly to four decimal places.';
  if (/COMPONENT_COPY_MIXED_LEGACY/.test(message)) return ar
    ? 'المنتج الهدف لا يقبل الجمع بين مكوّنات المنتجات القديمة والخامات أو المجموعات.'
    : 'The destination cannot mix legacy product components with raw materials or groups.';
  if (/COMPONENT_COPY_INACTIVE_TARGET_RECIPE/.test(message)) return ar
    ? 'للمنتج الهدف وصفة غير نشطة. راجع الوصفة قبل نسخ الخامات.'
    : 'The destination has an inactive recipe. Review it before copying raw materials.';
  if (/COMPONENT_COPY_CYCLE/.test(message)) return ar
    ? 'أحد المكوّنات المختارة يعتمد على المنتج الهدف. لا يمكن إنشاء اعتماد دائري.'
    : 'A selected component depends on the destination. Circular relationships are not allowed.';
  if (/COMPONENT_COPY_.*DENIED/.test(message)) return ar
    ? 'صلاحياتك لا تسمح بنسخ هذه المكوّنات.'
    : 'Your permissions do not allow copying these components.';
  return ar ? 'تعذّر نسخ أو معاينة المكوّنات. لم يتم تأكيد أي تغيير.' : 'Could not preview or copy the components. No change was confirmed.';
}

export function ProductDetailCompositionCopy(props: ProductDetailCompositionCopyProps) {
  return <CompositionCopyPanel key={props.branchId + ':' + props.productId} {...props} />;
}

function CompositionCopyPanel({ productId, branchId }: ProductDetailCompositionCopyProps) {
  const { lang } = useLanguage();
  const ar = lang === 'ar';
  const can = useCan();
  const allowed = can('products.view') && can('products.edit') && !!branchId;
  const canCopyRaw = can('recipes.manage');
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<ComponentCopyState['source']>();
  const [sourceError, setSourceError] = useState(false);
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [targets, setTargets] = useState<ProductChoice[]>([]);
  const [targetsLoaded, setTargetsLoaded] = useState(false);
  const [targetsError, setTargetsError] = useState(false);
  const [target, setTarget] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [preview, setPreview] = useState<ComponentCopyState>();
  const [busy, setBusy] = useState<'preview' | 'apply'>();
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string }>();

  useEffect(() => {
    if (!allowed || !open) return;
    let current = true;
    const loadSource = async () => {
      try {
        const result = await productComponentCopy.run({
          p_branch_id: branchId, p_source_id: productId, p_target_id: null,
          p_selection: null, p_expected_preview: null,
        });
        if (!current) return;
        if (result.error || result.data?.source?.id !== productId || !Array.isArray(result.data.source.rows)) {
          setSourceError(true);
        } else {
          setSource(result.data.source);
        }
      } catch {
        if (current) setSourceError(true);
      }
    };
    void loadSource();
    return () => { current = false; };
  }, [allowed, branchId, open, productId, reload]);

  useEffect(() => {
    if (!allowed || !open) return;
    const controller = new AbortController();
    let current = true;
    const id = window.setTimeout(async () => {
      const escaped = search.trim().replace(/[\\%_]/g, (character) => '\\' + character);
      try {
        let query = supabase.from('products').select('id,name,name_en').eq('branch_id', branchId)
          .eq('is_active', true).neq('id', productId).order('name').order('id').limit(101);
        if (escaped) query = query.ilike('name', '%' + escaped + '%');
        const result = await query.abortSignal(controller.signal);
        if (!current) return;
        if (result.error) {
          setTargetsError(true);
          return;
        }
        const rows = (result.data || []) as ProductChoice[];
        setHasMore(rows.length > 100);
        setTargets(rows.slice(0, 100));
      } catch {
        if (current) setTargetsError(true);
      } finally {
        if (current) setTargetsLoaded(true);
      }
    }, search ? 230 : 0);
    return () => { current = false; window.clearTimeout(id); controller.abort(); };
  }, [allowed, branchId, open, productId, reload, search]);

  if (!allowed) return null;

  const kindLabel: Record<ComponentCopyKind, string> = {
    raw: ar ? 'خامة مباشرة' : 'Raw material',
    group: ar ? 'مجموعة مكوّنات' : 'Component group',
    product: ar ? 'منتج مكوّن' : 'Product component',
  };

  function resetSource() {
    setSource(undefined);
    setSourceError(false);
    setSelected([]);
    setPreview(undefined);
    setMessage(undefined);
    setTargetsError(false);
    setTargetsLoaded(false);
    setReload((previous) => previous + 1);
  }

  function selectRow(row: ComponentCopyRow) {
    setMessage(undefined);
    setPreview(undefined);
    setSelected((rows) => rows.includes(row.key) ? rows.filter((k) => k !== row.key)
      : rows.length < 200 ? [...rows, row.key] : rows);
  }

  async function submit(mode: 'preview' | 'apply') {
    if (busy || !target || !selected.length) return;
    const proof = mode === 'apply' ? preview?.proof : null;
    if (mode === 'apply' && !proof) return;
    setBusy(mode);
    setMessage(undefined);
    if (mode === 'preview') setPreview(undefined);
    try {
      const result = await productComponentCopy.run({
        p_branch_id: branchId, p_source_id: productId, p_target_id: target,
        p_selection: selected, p_expected_preview: proof,
      });
      if (result.error) throw result.error;
      const data = result.data;
      if (mode === 'preview') {
        if (data?.source?.id !== productId || data.target?.id !== target || !data.proof || !Array.isArray(data.changes)) throw new Error();
        setSource(data.source);
        setPreview(data);
      } else {
        if (!data?.success || data.target_id !== target) throw new Error();
        setPreview(undefined);
        setSelected([]);
        setMessage({ kind: 'success', text: ar
          ? 'تم نسخ المكوّنات المحددة. المنتج الأصلي وباقي مكوّنات الهدف لم تتغيّر.'
          : 'Selected components copied. The source and unselected destination rows were not changed.' });
        void invalidatePosCatalogCache(branchId).catch(() => {});
      }
    } catch (error) {
      setPreview(undefined);
      setMessage({ kind: 'error', text: describeCopyError(error as { message?: string } | null, ar) });
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <section className="space-y-4 rounded-2xl border border-ui-border bg-ui-surface p-4" data-testid="product-composition-copy">
      <button type="button" aria-expanded={open} onClick={() => { if (!open) setOpen(true); else if (!busy) setOpen(false); }}
        className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-ui-primary-soft px-3 text-sm font-bold text-ui-primary">
        <Copy size={18} aria-hidden="true" />{ar ? 'نسخ مكوّنات محددة إلى منتج آخر' : 'Copy selected components to another product'}
      </button>
      {open && <div className="space-y-4">
        <p className="text-sm text-ui-muted">{ar
          ? 'حدد الصفوف المطلوبة فقط. إذا كان المكوّن موجودًا في المنتج الهدف، تستبدل كميته ولا تُجمع. لن يُعدّل المنتج الأصلي.'
          : 'Select only the rows you need. An existing destination quantity is replaced, never added to. The source product is not edited.'}</p>
        {sourceError ? <div role="alert" className="text-sm text-ui-danger">
          {ar ? 'لم نتمكن من تحميل مكوّنات هذا المنتج.' : 'Could not load this product’s components.'}{' '}
          <button type="button" onClick={resetSource} className="min-h-11 font-bold underline">{ar ? 'إعادة المحاولة' : 'Retry'}</button>
        </div> : !source ? <p role="status">{ar ? 'جارٍ تحميل المكوّنات…' : 'Loading components…'}</p>
        : source.rows.length === 0 ? <p className="text-sm text-ui-muted">{ar ? 'لا توجد مكوّنات للنسخ.' : 'There are no components to copy.'}</p>
        : <>
          {source.rows.some((row) => row.kind === 'raw') && <p className="text-sm text-ui-muted">
            {ar ? 'ناتج وصفة المصدر:' : 'Source recipe yield:'} {formatQuantity(source.yield_quantity)}
          </p>}
          <fieldset disabled={!!busy} className="max-h-72 space-y-1 overflow-auto">
            <legend className="text-sm font-semibold">{ar ? 'المكوّنات في المنتج الأصلي' : 'Source components'}</legend>
            {source.rows.map((row) => (
              <label key={row.key} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-ui-border px-3">
                <input type="checkbox" checked={selected.includes(row.key)} onChange={() => selectRow(row)}
                  disabled={!row.available || (row.kind === 'raw' && !canCopyRaw) || (!selected.includes(row.key) && selected.length >= 200)}
                  className="h-5 w-5 shrink-0 accent-ui-primary" />
                <span className="min-w-0 flex-1 break-words text-sm">{row.name} <span className="text-xs text-ui-muted">({kindLabel[row.kind]})</span></span>
                <span className="shrink-0 text-sm tabular-nums">{formatQuantity(row.quantity)} {row.unit_name}{row.kind === 'raw' && row.wastage_percent > 0 ? ' +' + row.wastage_percent + '%' : ''}</span>
              </label>
            ))}
          </fieldset>
          <fieldset disabled={!!busy} className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-sm">
              {ar ? 'ابحث باسم المنتج الهدف' : 'Search by destination product name'}
              <input value={search} onChange={(event) => {
                setSearch(event.target.value); setTarget(''); setPreview(undefined); setMessage(undefined);
                setTargetsLoaded(false); setTargetsError(false);
              }} className="min-h-11 rounded-lg border border-ui-border bg-ui-page-alt px-3" />
            </label>
            <label className="grid gap-1 text-sm">
              {ar ? 'المنتج الهدف من نفس الفرع' : 'Destination product in this branch'}
              <select value={target} disabled={!targetsLoaded || targetsError} onChange={(event) => {
                setTarget(event.target.value); setPreview(undefined); setMessage(undefined);
              }} className="min-h-11 min-w-0 rounded-lg border border-ui-border bg-ui-page-alt px-3">
                <option value="">{ar ? 'اختر منتجًا آخر' : 'Choose another product'}</option>
                {targets.map((row) => <option key={row.id} value={row.id}>{ar ? row.name : row.name_en || row.name}</option>)}
              </select>
            </label>
            {hasMore && targetsLoaded && <p className="text-sm text-ui-muted">{ar ? 'اكتب جزءًا من الاسم لإظهار منتجات أخرى.' : 'Search by name to see more products.'}</p>}
            {targetsError && <p role="alert" className="text-sm text-ui-danger">{ar ? 'تعذّر تحميل منتجات هذا الفرع.' : 'Could not load products for this branch.'}</p>}
          </fieldset>
          <button type="button" disabled={!selected.length || !target || !!busy || !targetsLoaded || targetsError}
            onClick={() => void submit('preview')} className="min-h-11 rounded-lg border border-ui-border px-3 text-sm font-bold disabled:opacity-50">
            {busy === 'preview' ? (ar ? 'جارٍ التحميل…' : 'Loading…') : (ar ? 'معاينة النسخ' : 'Preview copy')}
          </button>
          {preview?.changes && <div className="space-y-3 rounded-xl border border-ui-border bg-ui-page-alt p-3" data-testid="composition-copy-preview">
            <h3 className="text-sm font-bold">{ar ? 'معاينة المكوّنات في:' : 'Preview for:'} {preview.target?.name}</h3>
            {preview.changes.some((change) => change.kind === 'raw') && <p className="text-sm text-ui-muted">
              {ar ? 'ناتج وصفة الهدف المستخدم في حساب الكمية:' : 'Destination recipe yield used for the quantities:'} {formatQuantity(preview.proof?.target_yield ?? 1)}
            </p>}
            <ul className="space-y-2 text-sm">
              {preview.changes.map((row) => <li key={row.key} className="flex flex-wrap justify-between gap-2 border-b border-ui-border pb-2">
                <span>{row.name} · {row.operation === 'add' ? (ar ? 'إضافة' : 'Add') : row.operation === 'replace' ? (ar ? 'استبدال' : 'Replace') : (ar ? 'بدون تغيير' : 'Unchanged')}</span>
                <span className="tabular-nums">{row.old_quantity != null && row.operation === 'replace'
                  ? <>{formatQuantity(row.old_quantity)}{row.kind === 'raw' ? ' +' + row.old_wastage_percent + '%' : ''} <span aria-hidden="true">{ar ? '←' : '→'}</span> </>
                  : null}{formatQuantity(row.quantity)} {row.unit_name}{row.kind === 'raw' ? ' +' + row.wastage_percent + '%' : ''}</span>
              </li>)}
            </ul>
            <button type="button" disabled={!!busy || preview.changes.every((row) => row.operation === 'unchanged')}
              onClick={() => void submit('apply')} className="min-h-11 rounded-lg bg-ui-primary px-4 text-sm font-bold text-ui-primary-fg disabled:opacity-50">
              {busy === 'apply' ? (ar ? 'جارٍ الحفظ…' : 'Saving…') : (ar ? 'تأكيد نسخ المحدد' : 'Confirm selected copy')}
            </button>
          </div>}
        </>}
        {message && <p role={message.kind === 'error' ? 'alert' : 'status'} className={message.kind === 'error' ? 'text-sm text-ui-danger' : 'text-sm text-ui-success'}>{message.text}</p>}
      </div>}
    </section>
  );
}
