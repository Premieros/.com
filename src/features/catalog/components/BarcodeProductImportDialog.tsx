import { useState } from 'react';
import { Button } from '@/components/Button';
import { Input, Select } from '@/components/Input';
import { Modal } from '@/components/Modal';
import { useLanguage } from '@/context/LanguageContext';
import { exportToExcel } from '@/lib/excel';
import type { Category } from '@/lib/types';
import { downloadBarcodeProductTemplate, readBarcodeProducts, saveBarcodeProducts, type BarcodeImportIssue } from '../barcodeProductImport';

const reasons: Record<BarcodeImportIssue['reason'], [string, string]> = {
  name: ['اسم الصنف مفقود', 'Product name is missing'],
  barcode: ['الباركود غير صالح. أدخله كنص من أرقام فقط', 'Invalid barcode. Enter digits as text'],
  price: ['أدخل سعر بيع صالحًا', 'Enter a valid sale price'],
  cost: ['أدخل تكلفة صالحة أو اتركها فارغة', 'Enter a valid cost or leave it blank'],
  duplicate: ['الباركود مكرر في الملف', 'Duplicate barcode in the file'],
  existing: ['الكود موجود في الفرع بالفعل', 'Code already exists in this branch'],
  save: ['تعذر تأكيد الحفظ. أعد رفع الملف للتحقق والمحاولة', 'Could not confirm save. Upload the file again to verify and retry'],
};

type Props = {
  branchId: string;
  branchName: string;
  categories: Category[];
  onClose: () => void;
  onSaved: () => void;
};

export function BarcodeProductImportDialog({ branchId, branchName, categories, onClose, onSaved }: Props) {
  const { lang, t } = useLanguage();
  const copy = (ar: string, en: string) => lang === 'ar' ? ar : en;
  const [categoryId, setCategoryId] = useState('');
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof readBarcodeProducts>> | null>(null);
  const [result, setResult] = useState<Awaited<ReturnType<typeof saveBarcodeProducts>> | null>(null);
  const [working, setWorking] = useState<'reading' | 'saving' | null>(null);
  const [processed, setProcessed] = useState(0);
  const [error, setError] = useState('');
  const selectedCategory = categories.find((category) => category.id === categoryId);
  const issues = [...(preview?.issues ?? []), ...(result?.issues ?? [])];

  async function readFile(file: File) {
    setError('');
    setPreview(null);
    setResult(null);
    setProcessed(0);
    setWorking('reading');
    try {
      setPreview(await readBarcodeProducts(file));
    } catch (error) {
      setError(error instanceof Error && error.message === 'REQUIRED_COLUMNS'
        ? copy('تأكد من وجود أعمدة اسم الصنف والباركود وسعر البيع في أول صف.', 'Include product name, barcode, and sale price in the first row.')
        : copy('تعذرت قراءة الملف. اختر ملف Excel أو CSV يحتوي على الأصناف.', 'Could not read the file. Select an Excel or CSV file containing products.'));
    } finally {
      setWorking(null);
    }
  }

  async function save() {
    if (!selectedCategory || !preview?.rows.length || working || result) return;
    setWorking('saving');
    setError('');
    try {
      const summary = await saveBarcodeProducts(branchId, selectedCategory.id, preview.rows, setProcessed);
      setResult(summary);
      if (summary.added || summary.issues.some((issue) => issue.reason === 'save')) onSaved();
    } catch {
      setError(copy('تعذرت مراجعة أكواد الفرع. تحقق من الاتصال والصلاحية ثم أعد المحاولة.', 'Could not check the branch catalog. Check your connection and access, then retry.'));
    } finally {
      setWorking(null);
    }
  }

  async function downloadIssues() {
    await exportToExcel(issues.map((issue) => ({
      [copy('صف الملف', 'File row')]: issue.row,
      [t('barcode')]: issue.barcode,
      [copy('السبب', 'Reason')]: copy(...reasons[issue.reason]),
    })), 'barcode-import-results');
  }

  return (
    <Modal open onClose={() => { if (!working) onClose(); }} title={copy('استيراد أصناف بالباركود', 'Import products by barcode')} size="lg" manageFocus>
      <div className="grid gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold text-ui-text">{t('branch')} · {branchName}</p>
          <Button variant="outline" size="sm" onClick={() => void downloadBarcodeProductTemplate([
            copy('اسم الصنف', 'Name'), t('barcode'), copy('سعر البيع', 'Sale price'), copy('التكلفة', 'Cost'),
          ]).catch(() => setError(copy('تعذر تنزيل القالب.', 'Could not download the template.')))}>
            {copy('تنزيل قالب Excel', 'Download Excel template')}
          </Button>
        </div>
        <p className="text-sm text-ui-muted">
          {copy('اضبط عمود الباركود على «نص» قبل لصق الأكواد للحفاظ على الأصفار في أولها. التكلفة اختيارية. الاستيراد يضيف أصنافًا جديدة دون تعديل الأصناف الحالية أو أرصدة المخزون.', 'Set the barcode column to Text before pasting to preserve leading zeros. Cost is optional. Import adds new products without changing existing products or stock balances.')}
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Select label={copy('قسم الأصناف', 'Product category')} value={categoryId} disabled={!!working || !!result} onChange={(event) => setCategoryId(event.target.value)}>
            <option value="">{copy('اختر القسم', 'Choose a category')}</option>
            {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
          </Select>
          <Input label={copy('ملف Excel أو CSV', 'Excel or CSV file')} type="file" accept=".xlsx,.xls,.csv" disabled={!!working} onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void readFile(file);
          }} />
        </div>
        {error && <p role="alert" className="text-sm text-ui-danger">{error}</p>}
        <div aria-live="polite" className="space-y-2 text-sm text-ui-text">
          {working === 'reading' && <p>{copy('جارٍ فحص الملف…', 'Checking workbook…')}</p>}
          {working === 'saving' && preview && <p>{copy('تمت معالجة', 'Processed')} {processed} / {preview.rows.length}</p>}
          {!working && result && <p>{copy('تمت إضافة', 'Added')} {result.added} · {copy('صفوف لم تُضف', 'Rows skipped')} {issues.length}</p>}
          {!working && preview && !result && <p>{copy('صفوف جاهزة', 'Valid rows')} {preview.rows.length} · {copy('صفوف تحتاج مراجعة', 'Rows to review')} {issues.length}</p>}
          {!working && preview && !result && preview.rows.length > 0 && (
            <ul className="space-y-1 text-ui-muted">
              {preview.rows.slice(0, 3).map((row) => <li key={row.row}>{row.name} · <bdi>{row.barcode}</bdi> · {row.price}</li>)}
            </ul>
          )}
        </div>
        {!working && issues.length > 0 && (
          <div className="space-y-2 rounded-lg border border-ui-border p-3">
            <ul className="space-y-1 text-sm text-ui-muted">
              {issues.slice(0, 5).map((issue) => (
                <li key={issue.row}>{copy('صف', 'Row')} {issue.row} · {copy(...reasons[issue.reason])}</li>
              ))}
            </ul>
            <Button variant="outline" size="sm" onClick={() => void downloadIssues().catch(() => setError(copy('تعذر تنزيل نتيجة الاستيراد.', 'Could not download the import results.')))}>
              {copy('تنزيل كل الصفوف للمراجعة', 'Download all rows to review')}
            </Button>
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" disabled={!!working} onClick={onClose}>{copy('إغلاق', 'Close')}</Button>
          <Button disabled={!selectedCategory || !preview?.rows.length || !!working || !!result} onClick={() => void save()}>
            {copy('تأكيد إضافة الأصناف', 'Confirm product import')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
