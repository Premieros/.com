import { useEffect, useRef, useState } from 'react';
import { Camera, Plus, X } from 'lucide-react';
import { Button } from '@/components/Button';
import { normalizeInvoiceText, readPurchaseInvoiceImage, reviewInvoiceText, type ReviewLine } from '../services/purchaseInvoiceOcr';

export type ScanCatalogItem = { key: string; name: string; type: 'product' | 'raw'; id: string; units: readonly string[] };
export type ScannedPurchaseLine = { line_type: 'product' | 'raw'; product_id: string; raw_material_id: string; quantity: number; unit_cost: number; unit_name: string };

export function PurchaseInvoiceImageDraft({ catalog, lang, onAppend }: {
  catalog: readonly ScanCatalogItem[];
  lang: string;
  onAppend: (line: ScannedPurchaseLine) => boolean;
}) {
  const ar = lang === 'ar';
  const tr = (a: string, e: string) => ar ? a : e;
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState('');
  const [confidence, setConfidence] = useState<number | null>(null);
  const [lines, setLines] = useState<ReviewLine[]>([]);
  const [source, setSource] = useState('');
  const [sourceKey, setSourceKey] = useState('');
  const [usedSources, setUsedSources] = useState<string[]>([]);
  const usedRef = useRef(new Set<string>());
  const [selected, setSelected] = useState('');
  const [quantity, setQuantity] = useState('');
  const [price, setPrice] = useState('');
  const [unit, setUnit] = useState('');
  const [search, setSearch] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const controller = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const matched = catalog.find(item => item.key === selected);
  const filtered = catalog.filter(item => !search.trim() || normalizeInvoiceText(item.name).includes(normalizeInvoiceText(search)));
  const validQuantity = quantity.trim() !== '' && Number.isFinite(Number(quantity)) && Number(quantity) > 0;
  const validPrice = price.trim() !== '' && Number.isFinite(Number(price)) && Number(price) >= 0;
  const validUnit = !!unit.trim() && unit.length <= 50 && (matched?.type === 'product' || !!matched?.units.includes(unit));
  useEffect(() => () => { controller.current?.abort(); controller.current = null; }, []);
  function resetLine() {
    setSource(''); setSourceKey(''); setSelected(''); setQuantity(''); setPrice(''); setUnit(''); setSearch('');
  }
  function reset() {
    controller.current?.abort(); controller.current = null;
    setFile(null); setText(''); setConfidence(null); setLines([]); setBusy(false); setProgress(null); setFeedback(''); resetLine();
    if (fileInput.current) fileInput.current.value = '';
  }
  async function scan() {
    if (!file || controller.current) return;
    const scanController = new AbortController();
    controller.current = scanController;
    setBusy(true); setProgress(null); setText(''); setLines([]); setConfidence(null); setFeedback(''); resetLine();
    try {
      const result = await readPurchaseInvoiceImage(file, scanController.signal, p => { if (controller.current === scanController) setProgress(p); });
      if (controller.current !== scanController) return;
      setText(result.text); setConfidence(result.confidence); setLines(reviewInvoiceText(result.text));
    } catch (error) {
      if (controller.current !== scanController) return;
      const reason = error instanceof Error ? error.message : '';
      setFeedback(reason === 'OCR_INVALID_IMAGE' ? tr('اختر صورة JPG أو PNG أو WebP حتى 8 MB.', 'Select a JPG, PNG or WebP image up to 8 MB.')
        : reason === 'OCR_CANCELLED' ? tr('تم إلغاء القراءة.', 'Scan cancelled.')
        : reason === 'OCR_NO_TEXT' ? tr('لم يظهر نص واضح. جرّب صورة أوضح.', 'No readable text found. Try a clearer image.')
        : tr('تعذرت قراءة الصورة على هذا الجهاز. جرّب صورة أوضح أو استكمل الإدخال اليدوي.', 'Could not read this image locally. Try a clearer image or enter the lines manually.'));
    } finally {
      if (controller.current === scanController) { controller.current = null; setBusy(false); setProgress(null); }
    }
  }
  function selectLine(line: ReviewLine, index: number) {
    const key = normalizeInvoiceText(line.source) + ':' + index;
    if (usedRef.current.has(key)) return;
    setSourceKey(key); setSource(line.source); setQuantity(line.quantity); setPrice(line.price); setSelected(''); setUnit(''); setSearch(line.name);
    // Never auto-map to a record, even if one name matches.
    setFeedback('');
  }
  function append() {
    if (!matched || !sourceKey || usedRef.current.has(sourceKey) || !validQuantity || !validPrice || !validUnit) return;
    const ok = onAppend({
      line_type: matched.type, product_id: matched.type === 'product' ? matched.id : '',
      raw_material_id: matched.type === 'raw' ? matched.id : '', quantity: Number(quantity), unit_cost: Number(price), unit_name: unit.trim(),
    });
    if (!ok) { setFeedback(tr('تغير فرع الفاتورة أو صلاحيتك. لم يضف البند.', 'Invoice branch or permissions changed; line not added.')); return; }
    usedRef.current.add(sourceKey);
    setUsedSources([...usedRef.current]);
    setFeedback(tr('أضيف البند للمسودة فقط. راجع الإجمالي ثم احفظ الفاتورة بنفسك.', 'Line added to draft only. Review totals and save the invoice yourself.'));
    resetLine();
  }
  return <section className="mb-3 min-w-0 space-y-3 rounded-xl border border-ui-border p-3" data-testid="purchase-invoice-image-draft">
    <Button type="button" variant="outline" size="sm" onClick={() => { if (open) reset(); setOpen(!open); }}><Camera size={18} />{tr('قراءة فاتورة من صورة', 'Read invoice from image')}</Button>
    {open && <>
      <p className="text-xs text-ui-muted">{tr('الصورة تُقرأ على جهازك فقط. لا تُرفع إلى خادم ولا تُحفظ؛ راجع كل بند ووحدته قبل إضافته للمسودة.', 'Image recognition runs on your device only. It is not uploaded or saved. Review each line and unit before adding it to the draft.')}</p>
      <label className="block space-y-1 text-sm font-semibold">{tr('صورة الفاتورة', 'Invoice image')}
        <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} className="block w-full max-w-full text-sm" onChange={event => {
          setFile(event.target.files?.[0] ?? null); setText(''); setConfidence(null); setLines([]); setFeedback(''); resetLine();
        }} />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={!file || busy} onClick={() => void scan()}>{busy ? tr('جارٍ القراءة…', 'Reading…') : tr('اقرأ الصورة', 'Read image')}</Button>
        {busy && <Button type="button" variant="outline" size="sm" onClick={() => controller.current?.abort()}><X size={16} />{tr('إلغاء', 'Cancel')}</Button>}
      </div>
      {busy && <p role="status" className="text-sm">{progress === null ? tr('تجهيز محرك القراءة المحلي…', 'Preparing local OCR…') : tr('قراءة الصورة: ', 'Reading image: ') + progress + '%'}</p>}
      {confidence !== null && <>
        <p className="text-xs text-ui-muted">{tr('ثقة المحرك (ليست دقة مؤكدة): ', 'Engine confidence (not verified accuracy): ')}{Math.round(confidence)}%</p>
        <label className="block text-sm font-bold">{tr('النص المستخرج (قابل للتصحيح)', 'Recognized text (editable)')}
          <textarea rows={4} dir="auto" className="mt-1 block w-full rounded-md border border-ui-border bg-ui-surface p-2 text-sm" value={text} onChange={event => { setText(event.target.value); setLines(reviewInvoiceText(event.target.value)); resetLine(); }} />
        </label>
        <p className="text-xs text-ui-muted">{tr('اختر سطرًا من النص للمراجعة. لا يعتمد أي مبلغ أو صنف تلقائيًا.', 'Select a text line to review. No amount or item is approved automatically.')}</p>
        <div className="max-h-44 space-y-1 overflow-auto" aria-label={tr('الأسطر المستخرجة', 'Recognized lines')}>
          {lines.map((line,i) => {
            const used = usedSources.includes(normalizeInvoiceText(line.source) + ':' + i);
            return <button key={i} type="button" dir="auto" disabled={used} className="block w-full break-words rounded-md border border-ui-border px-2 py-2 text-start text-sm disabled:opacity-50"
              onClick={() => selectLine(line,i)}>{line.source}{used ? tr(' · أضيف للمسودة',' · Added to draft') : ''}</button>;
          })}
        </div>
        <div className="grid min-w-0 gap-2 sm:grid-cols-2">
          {source && <p className="break-words text-xs text-ui-muted sm:col-span-2" dir="auto">{source}</p>}
          <label className="min-w-0 text-sm">{tr('بحث في أصناف هذا الفرع', 'Search this branch catalogue')}
            <input value={search} onChange={e => setSearch(e.target.value)} className="mt-1 w-full rounded border border-ui-border bg-ui-surface p-2" />
          </label>
          <label className="min-w-0 text-sm">{tr('اختر الصنف المطابق', 'Select matching item')}
            <select value={selected} onChange={e => { setSelected(e.target.value); setUnit(''); }} className="mt-1 w-full rounded border border-ui-border bg-ui-surface p-2">
              <option value="">--</option>
              {filtered.slice(0,150).map(item => <option key={item.key} value={item.key}>{item.name} · {item.type === 'raw' ? tr('خامة','Raw material') : tr('صنف','Product')}</option>)}
              {matched && !filtered.slice(0,150).some(item => item.key === matched.key) && <option value={matched.key}>{matched.name}</option>}
            </select>
          </label>
          <label className="text-sm">{tr('الكمية', 'Quantity')}
            <input type="number" min="0" step="any" value={quantity} onChange={e => setQuantity(e.target.value)} className="mt-1 w-full rounded border border-ui-border bg-ui-surface p-2" />
          </label>
          <label className="text-sm">{tr('سعر الوحدة', 'Unit cost')}
            <input type="number" min="0" step="any" value={price} onChange={e => setPrice(e.target.value)} className="mt-1 w-full rounded border border-ui-border bg-ui-surface p-2" />
          </label>
          <label className="text-sm">{tr('الوحدة المؤكدة', 'Confirmed unit')}
            {matched?.type === 'raw' ? <select value={unit} onChange={e => setUnit(e.target.value)} className="mt-1 w-full rounded border border-ui-border bg-ui-surface p-2">
              <option value="">--</option>{matched.units.map(u => <option key={u} value={u}>{u}</option>)}</select>
              : <input value={unit} maxLength={50} onChange={e => setUnit(e.target.value)} className="mt-1 w-full rounded border border-ui-border bg-ui-surface p-2" />}
          </label>
        </div>
        <Button type="button" size="sm" disabled={!sourceKey || !matched || !validQuantity || !validPrice || !validUnit} onClick={append}><Plus size={16} />{tr('اعتماد البند وإضافته للمسودة فقط', 'Confirm line and add to draft only')}</Button>
      </>}
      {feedback && <p role="status" className="text-sm text-ui-muted">{feedback}</p>}
    </>}
  </section>;
}
