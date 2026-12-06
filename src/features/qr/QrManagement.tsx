import { useEffect, useState } from 'react';
import { supabase } from '@/api';
import { qr } from '@/api/domains/qr';
import { qrError } from './service';
import { printCustomerOrderQr } from './printCustomerOrderQr';

const customerOrderOrigin = 'https://com.sayedalaa82285.workers.dev';

interface MenuChoice { id: string; name: string; sale_price: number; is_demo?: boolean }
export function QrManagement({ branchId, brandName, onMenuUpdated }: { branchId: string; brandName?: string; onMenuUpdated?: () => void }) {
  const [products, setProducts] = useState<MenuChoice[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setSelected([]); setProducts([]); setMessage('');
    void Promise.all([
      supabase.from('products').select('id,name,sale_price,is_demo').eq('branch_id', branchId).eq('is_active', true).order('name'),
      qr.configuration({ p_branch: branchId }),
    ]).then(([catalog, config]) => {
      if (!alive) return;
      if (catalog.error || config.error) setMessage(qrError(catalog.error || config.error));
      else { setProducts(catalog.data || []); setSelected(config.data || []); setLoading(false); }
    });
    return () => { alive = false; };
  }, [branchId]);
  async function saveMenu() {
    setBusy(true);
    try {
      const { error } = await qr.configure({ p_branch: branchId, p_products: selected });
      if (error) throw error;
      setMessage('تم نشر الأصناف المحددة. الأصناف التي تتطلب إضافات إلزامية لا تظهر في هذه المرحلة.');
      onMenuUpdated?.();
    } catch (failure) { setMessage(qrError(failure)); } finally { setBusy(false); }
  }
  return <details dir="rtl" className="rounded border bg-ui-surface p-4">
    <summary className="cursor-pointer font-bold">إعداد المنيو ورمز طلب العملاء</summary>
    <p className="my-2">نشر الأصناف يستبدل قائمة منيو الفرع بالكامل. اختر القائمة كاملة قبل الحفظ.</p>
    <p className="my-2 text-sm text-amber-600 dark:text-amber-400">بالنسبة لـBUNKER: لا يمكن تشغيل استقبال الطلبات الحقيقية إذا كان منيو الفرع يحتوي على أصناف موسومة Demo. اعتمد المنتجات والأسعار في كتالوج الفرع، ثم انشر المنيو الجديد.</p>
    <div className="my-3 grid max-h-60 gap-2 overflow-auto sm:grid-cols-2">{products.map(p => <label key={p.id}>
      <input type="checkbox" checked={selected.includes(p.id)} disabled={busy} onChange={e => setSelected(ids => e.target.checked ? [...ids, p.id] : ids.filter(id => id !== p.id))} /> {p.name} · {Number(p.sale_price).toFixed(2)} {p.is_demo && <strong className="ms-1 rounded bg-amber-500/15 px-2 py-0.5 text-xs text-amber-600 dark:text-amber-400">Demo — غير معتمد للبيع الفعلي</strong>}
    </label>)}</div>
    <button disabled={busy || loading} className="rounded border p-2" onClick={() => void saveMenu()}>نشر الأصناف المحددة</button>
    {message && <p role="status" className="my-3">{message}</p>}
    <BranchCustomerQr key={branchId} branchId={branchId} brandName={brandName} />
  </details>;
}

function BranchCustomerQr({ branchId, brandName }: { branchId: string; brandName?: string }) {
  const [code, setCode] = useState<{ image: string; link: string } | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function showBranchCode() {
    if (busy || code) return;
    setBusy(true);
    setErrorMessage('');
    try {
      const { data, error } = await qr.branchCode({ p_branch: branchId });
      if (error) throw error;
      if (!data || !/^[a-f0-9]{64}$/.test(data)) throw new Error('QR_LINK_INVALID');
      // Print the public URL, independent of which host serves the staff app.
      const link = `${customerOrderOrigin}/#/qr/${data}`;
      const qrCode = await import('qrcode');
      const image = await qrCode.toDataURL(link, { width: 400, margin: 3 });
      setCode({ image, link });
    } catch (failure) {
      setErrorMessage(qrError(failure));
    } finally {
      setBusy(false);
    }
  }

  function printQr() {
    if (code && !printCustomerOrderQr({ ...code, tableName: 'اختر طاولتك بعد المسح', brandName })) {
      setErrorMessage('تعذر فتح نافذة الطباعة. اسمح بالنوافذ المنبثقة لهذا الموقع ثم أعد المحاولة.');
    }
  }

  return <section className="my-4 space-y-3 rounded-xl border border-ui-border p-4">
    <h3 className="font-bold">رمز طلب العملاء الثابت للفرع</h3>
    <p className="text-sm text-ui-subtle">استخدم الرمز نفسه بعد تحديث المنيو أو الطاولات. يختار العميل طاولته بعد المسح.</p>
    {!code && <button type="button" disabled={busy} className="rounded-xl bg-ui-primary px-5 py-3 text-ui-primary-fg" onClick={() => void showBranchCode()}>
      {busy ? 'جارٍ تحميل الرمز…' : 'عرض رمز الفرع'}
    </button>}
    {errorMessage && <p role="alert">{errorMessage}</p>}
    {code && <>
      <img src={code.image} width={300} height={300} alt="رمز QR ثابت لطلبات عملاء الفرع" />
      <div className="flex flex-wrap items-center gap-4">
        <button type="button" className="rounded-xl bg-ui-primary px-5 py-3 text-ui-primary-fg" onClick={printQr}>طباعة رمز QR</button>
        <a download={`premier-branch-${branchId}.png`} href={code.image} className="underline">تحميل الرمز PNG</a>
        <a href={code.link} target="_blank" rel="noreferrer" className="underline">فتح رابط طلب العملاء</a>
      </div>
    </>}
  </section>;
}
