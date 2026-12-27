import { useEffect, useId, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Barcode, Package, QrCode } from 'lucide-react';
import { supabase } from '@/api';
import { Badge } from '@/components/Badge';
import { Button } from '@/components/Button';
import { Modal } from '@/components/Modal';
import { DesignPageHeader, DesignSurface } from '@/components/design/DesignSurface';
import { useLanguage } from '@/context/LanguageContext';
import { useSettings } from '@/context/SettingsContext';
import { APP_ROUTES } from '@/core/navigation/routes';
import { ProductImage } from '@/features/catalog/components/ProductImage';
import { ProductDetailCompositionCopy } from '@/features/catalog/components/ProductDetailCompositionCopy';
import { ProductDetailOptionGroups } from '@/features/catalog/components/ProductDetailOptionGroups';
import { generateQRCodeDataURL, renderBarcode } from '@/lib/barcode';
import { formatCurrency, formatFinancialCurrency } from '@/lib/format';
import { useCan } from '@/lib/permissions';
import type { Product, ProductUnit } from '@/lib/types';
import { useBranchFilter } from '@/lib/useBranchFilter';

const panel = 'space-y-3 rounded-xl border border-ui-border bg-ui-surface p-4';
type DetailRecord = Pick<Product, 'id' | 'name' | 'name_en' | 'branch_id' | 'barcode' | 'sku' | 'description' | 'image_url'
  | 'image_position_x' | 'image_position_y' | 'image_zoom' | 'is_active' | 'sale_price' | 'wholesale_price' | 'cost_price' | 'product_type'>;
type DetailState =
  | { status: 'loading' | 'missing' | 'error' }
  | { status: 'ready'; product: DetailRecord; units: ProductUnit[] | null };

export function ProductDetailPage() {
  const { productId } = useParams<{ productId: string }>();
  const branchId = useBranchFilter();
  const { lang } = useLanguage();
  if (!branchId || !productId) {
    return <DesignSurface testId="product-detail-page">
      <Link className="font-semibold text-ui-primary" to={APP_ROUTES.products}>{lang === 'ar' ? 'الرجوع للأصناف' : 'Back to products'}</Link>
      <p role="status" className={panel}>{lang === 'ar' ? 'اختر الفرع لعرض بيانات المنتج.' : 'Select a branch to view the product.'}</p>
    </DesignSurface>;
  }
  return <BranchProductDetail key={`${branchId}:${productId}`} branchId={branchId} productId={productId}/>;
}

function BranchProductDetail({ branchId, productId }: { branchId: string; productId: string }) {
  const { lang, t } = useLanguage();
  const { effectiveSettings } = useSettings();
  const can = useCan();
  const salesUnitsHeading = useId();
  const [attempt, setAttempt] = useState(0);
  const [codeMode, setCodeMode] = useState<'barcode' | 'qr' | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [detail, setDetail] = useState<DetailState>({ status: 'loading' });
  const ar = lang === 'ar';
  const currency = effectiveSettings(branchId)?.currency || 'EGP';
  useEffect(() => {
    let current = true;
    async function load() {
      setDetail({ status: 'loading' });
      const { data, error } = await supabase.from('products')
        .select('id,name,name_en,branch_id,barcode,sku,description,image_url,image_position_x,image_position_y,image_zoom,is_active,sale_price,wholesale_price,cost_price,product_type')
        .eq('id', productId).eq('branch_id', branchId).maybeSingle();
      if (!current) return;
      if (error) { setDetail({ status: 'error' }); return; }
      if (!data || data.id !== productId || data.branch_id !== branchId) { setDetail({ status: 'missing' }); return; }
      try {
        const units = await supabase.from('product_units').select('*').eq('product_id', productId)
          .order('is_base', { ascending: false }).order('unit_name');
        if (current) setDetail({ status: 'ready', product: data, units: units.error ? null : units.data ?? [] });
      } catch {
        if (current) setDetail({ status: 'ready', product: data, units: null });
      }
    }
    void load().catch(() => { if (current) setDetail({ status: 'error' }); });
    return () => { current = false; };
  }, [branchId, productId, attempt]);
  const back = <Link to={APP_ROUTES.products} className="inline-flex min-h-11 items-center font-semibold text-ui-primary hover:underline">{ar ? 'الرجوع للأصناف' : 'Back to products'}</Link>;
  const retry = <button type="button" className="min-h-11 font-semibold text-ui-primary underline" onClick={() => setAttempt(n => n + 1)}>{ar ? 'حاول مرة أخرى' : 'Retry'}</button>;
  if (detail.status !== 'ready') {
    return <DesignSurface testId="product-detail-page">
      {back}
      <p role={detail.status === 'loading' ? 'status' : 'alert'} className={panel}>
        {detail.status === 'loading' ? (ar ? 'جار تحميل المنتج…' : 'Loading product…')
          : detail.status === 'missing' ? (ar ? 'المنتج غير متاح في الفرع الحالي.' : 'This product is not available in the active branch.')
            : (ar ? 'تعذر تحميل المنتج.' : 'Could not load product.')}
      </p>
      {detail.status === 'error' && retry}
    </DesignSurface>;
  }
  const { product, units } = detail;
  const barcodeValue = product.barcode;
  const openQr = () => {
    setQr(null);
    setCodeMode('qr');
    void generateQRCodeDataURL(JSON.stringify({ id: product.id, name: product.name, barcode: product.barcode, price: product.sale_price }))
      .then(setQr, () => setQr(''));
  };
  return <DesignSurface testId="product-detail-page">
    <DesignPageHeader title={(!ar && product.name_en) || product.name} subtitle={ar ? 'بطاقة المنتج' : 'Product details'}
      actions={<div className="flex flex-wrap gap-4">{back}{can('products.edit') && <Link
        className="inline-flex min-h-11 items-center font-semibold text-ui-primary hover:underline"
        to={`${APP_ROUTES.products}?record=${encodeURIComponent(product.id)}&editProduct=1&returnToDetail=1`}>{ar ? 'تعديل المنتج' : 'Edit product'}</Link>}</div>}/>
    <div className="grid gap-3 lg:grid-cols-[2fr_1fr]">
      <section className={panel} aria-label={ar ? 'بيانات المنتج' : 'Product information'}>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={product.is_active ? 'success' : 'default'}>{t(product.is_active ? 'active' : 'inactive')}</Badge>
          <Badge variant="info">{product.product_type === 'manufactured' ? (ar ? 'بمكونات' : 'Composed') : (ar ? 'صنف جاهز' : 'Ready product')}</Badge>
        </div>
        {product.description && <p className="whitespace-pre-wrap text-sm text-ui-muted">{product.description}</p>}
        <div className="flex flex-wrap gap-2">
          {product.barcode && <Button variant="outline" size="sm" onClick={() => setCodeMode('barcode')}><Barcode className="h-4 w-4"/>{t('barcode')}</Button>}
          <Button variant="outline" size="sm" onClick={openQr}><QrCode className="h-4 w-4"/>{t('generateQR')}</Button>
        </div>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {[
            [t('barcode'), product.barcode ?? '—'], [ar ? 'كود الصنف' : 'SKU', product.sku ?? '—'],
            [t('salePrice'), formatCurrency(product.sale_price, currency, lang)],
            [t('wholesalePrice'), formatCurrency(product.wholesale_price, currency, lang)],
            [ar ? 'التكلفة المسجّلة' : 'Recorded cost', formatFinancialCurrency(product.cost_price, currency, lang)],
          ].map(([label, value]) => <div key={label} className="min-w-0 rounded-lg bg-ui-page-alt px-3 py-2">
            <dt className="text-xs text-ui-muted">{label}</dt><dd className="break-all font-semibold text-ui-text"><bdi>{value}</bdi></dd>
          </div>)}
        </dl>
      </section>
      <div className="grid min-h-36 place-items-center overflow-hidden rounded-xl bg-ui-page-alt">
        {product.image_url ? <ProductImage src={product.image_url} name={product.name} className="h-44 w-full"
          imgClassName="h-full w-full object-contain" positionX={product.image_position_x} positionY={product.image_position_y} zoom={product.image_zoom}/>
          : <Package className="h-10 w-10 text-ui-subtle" aria-hidden="true"/>}
      </div>
    </div>
    <section className="min-w-0 overflow-hidden rounded-xl border border-ui-border-strong bg-ui-surface">
      <h2 id={salesUnitsHeading} className="border-b border-ui-border-strong bg-ui-primary-soft px-3 py-2.5 font-semibold text-ui-text sm:px-4">{ar ? 'وحدات البيع' : 'Sales units'}</h2>
      {units === null ? <div role="alert" className="px-3 py-2.5 sm:px-4">{ar ? 'تعذر تحميل وحدات البيع.' : 'Sales units could not be loaded.'} {retry}</div>
        : units.length === 0 ? <p className="px-3 py-2.5 text-sm text-ui-muted sm:px-4">{ar ? 'لا توجد وحدات بيع إضافية مسجّلة.' : 'No sales units are registered.'}</p>
          : <table aria-labelledby={salesUnitsHeading} className="w-full table-fixed text-start text-sm">
            <colgroup>
              <col className="w-[31%]" />
              <col className="w-[15%]" />
              <col className="w-[24%]" />
              <col className="w-[30%]" />
            </colgroup>
            <thead className="sr-only">
              <tr>
                <th scope="col">{t('unitName')}</th>
                <th scope="col">{t('conversionFactor')}</th>
                <th scope="col">{t('salePrice')}</th>
                <th scope="col">{t('barcode')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ui-border-strong">
              {units.map(unit => <tr key={unit.id} className="align-top">
                <th scope="row" className="px-2 py-2.5 ps-3 text-start font-semibold [overflow-wrap:anywhere] sm:ps-4">
                  {(!ar && unit.unit_name_en) || unit.unit_name}{unit.is_base && (ar ? ' (أساسية)' : ' (base)')}
                </th>
                <td className="px-1 py-2.5 tabular-nums text-ui-text [overflow-wrap:anywhere]"><bdi>×{unit.conversion_factor}</bdi></td>
                <td className="px-1 py-2.5 tabular-nums text-ui-text [overflow-wrap:anywhere]"><bdi>{formatCurrency(unit.sale_price, currency, lang)}</bdi></td>
                <td className="px-1 py-2.5 pe-3 tabular-nums text-ui-text [overflow-wrap:anywhere] sm:pe-4">{unit.barcode && <bdi>{unit.barcode}</bdi>}</td>
              </tr>)}
            </tbody>
          </table>}
    </section>
    <Modal open={codeMode !== null} onClose={() => setCodeMode(null)} title={t(codeMode === 'qr' ? 'generateQR' : 'barcode')} size="sm" manageFocus>
      <div className="flex flex-col items-center gap-3 py-4">
        {codeMode === 'barcode' && product.barcode && <canvas className="max-w-full bg-white p-2"
          aria-label={product.barcode} ref={canvas => { if (canvas && barcodeValue) renderBarcode(canvas, barcodeValue); }}/>}
        {codeMode === 'qr' && (qr
          ? <img src={qr} alt={ar ? 'رمز المنتج' : 'Product QR code'}/>
          : <p role={qr === '' ? 'alert' : 'status'}>{qr === '' ? (ar ? 'تعذر إنشاء الرمز.' : 'Could not create code.') : (ar ? 'جار إنشاء الرمز…' : 'Generating code…')}</p>)}
        {can('products.print') && (codeMode === 'barcode' || qr) && <Button variant="outline" onClick={() => window.print()}>{t('print')}</Button>}
      </div>
    </Modal>
    <ProductDetailCompositionCopy productId={productId} branchId={branchId}/>
    <ProductDetailOptionGroups productId={productId} branchId={branchId}/>
  </DesignSurface>;
}
