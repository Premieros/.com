import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ImagePlus, Loader2, LockKeyhole, Move, Package, Plus, ScanBarcode, Search, ShoppingCart, SlidersHorizontal, Timer, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { catalog, supabase } from '@/api';
import { useLanguage } from '@/context/LanguageContext';
import { useToast } from '@/components/Toast';
import { formatCurrency } from '@/lib/format';
import { useCan } from '@/lib/permissions';
import { userFacingErrorMessage } from '@/lib/userFacingError';
import { APP_ROUTES } from '@/core/navigation/routes';
import { ProductImage } from '@/features/catalog/components/ProductImage';
import { ProductImageAdjustModal, type ProductImageView } from '@/features/catalog/components/ProductImageAdjustModal';
import { uploadProductImage } from '@/features/catalog/services/productImages';
import { invalidatePosCatalogCache } from '@/core/offline/invalidatePosCatalogCache';
import type { Category, Product, ProductModifierGroup } from '@/lib/types';
import { MobileStationCategories } from './MobileStationCategories';
import { ScrollableCardStrip } from '@/components/ScrollableCardStrip';
import { createPosBarcodeBurst, findPosBarcodeProduct, isUniqueCompletePosBarcode, normalizePosBarcode } from '../../utils/posBarcode';
import { indexCatalogDisplaySearch, searchIndexedCatalog } from '../../utils/catalogDisplaySearch';

interface ProductBrowserProps {
  branchId?: string | null;
  userId?: string | null;
  enableStationNavigation?: boolean;
  products: Product[];
  stockMap?: Record<string, number>;
  showAvailableStock?: boolean;
  categories: Category[];
  search: string;
  selectedCategory: string;
  currency: string;
  hasBranch: boolean;
  canModifyOrder: boolean;
  shiftChecked: boolean;
  shiftStatusError?: boolean;
  shiftOpen: boolean;
  onSearch: (value: string) => void;
  onSelectCategory: (id: string) => void;
  onAddToCart: (product: Product, quantity?: number) => void;
  onConfigureProduct?: (product: Product) => void;
  inputRef?: React.Ref<HTMLDivElement>;
  barcodeScope?: string | null;
  barcodeCaptureEnabled?: boolean;
}

export function ProductBrowser({ branchId = null, userId = null, enableStationNavigation = false, products, stockMap = {}, showAvailableStock = false, categories, search, selectedCategory, currency, hasBranch, canModifyOrder, shiftChecked, shiftStatusError = false, shiftOpen, onSearch, onSelectCategory, onAddToCart, onConfigureProduct, inputRef, barcodeScope = null, barcodeCaptureEnabled = false }: ProductBrowserProps) {
  const { t, lang } = useLanguage();
  const { show } = useToast();
  const isAr = lang === 'ar';
  const navigate = useNavigate();
  const can = useCan();
  const [uploadingProductId, setUploadingProductId] = useState<string | null>(null);
  const [imageOverrides, setImageOverrides] = useState<Record<string, string>>({});
  const [imageViewOverrides, setImageViewOverrides] = useState<Record<string, ProductImageView>>({});
  const [adjustingProduct, setAdjustingProduct] = useState<Product | null>(null);
  const [savingImageView, setSavingImageView] = useState(false);

  // Index only the already-authorized, branch-local catalogue. No new queries.
  const searchIndex = useMemo(() => indexCatalogDisplaySearch(products), [products]);
  const filteredProducts = useMemo(() => searchIndexedCatalog(searchIndex, search, selectedCategory), [searchIndex, search, selectedCategory]);
  const counts = useMemo(() => products.reduce<Record<string, number>>((accumulator, product) => {
    const key = product.category_id || '_none';
    accumulator[key] = (accumulator[key] || 0) + 1;
    return accumulator;
  }, {}), [products]);
  const categoryById = useMemo(() => Object.fromEntries(categories.map((category) => [category.id, isAr ? category.name : category.name_en || category.name])), [categories, isAr]);

  const canAddToCart = canModifyOrder && hasBranch && shiftChecked && shiftOpen;
  const addBlockReason: 'shift' | 'permission' | null =
    !hasBranch || !shiftChecked
      ? null
      : !shiftOpen
        ? 'shift'
        : !canModifyOrder
          ? 'permission'
          : null;
  const addBlockMessage = addBlockReason === 'shift'
    ? (isAr ? 'لا يمكن إضافة أصناف بدون شفت مفتوح' : 'Open a shift before adding items')
    : (isAr ? 'لا تملك صلاحية إنشاء أو تعديل الطلب الحالي' : 'You do not have permission to create or edit the current order');
  const selectProduct = (product: Product) => {
    if (!canAddToCart) return;
    if (onConfigureProduct) onConfigureProduct(product);
    else onAddToCart(product);
  };

  const addProductDirectly = (product: Product) => {
    if (!canAddToCart) return;
    onAddToCart(product);
  };

  // A physical scanner acts as a keyboard, with or without a suffix.
  // Batch repeated reads only while the same product's modifier lookup is pending.
  // A scope change or checkout must cancel unfinished reads rather than modify another order.
  const scanner = useRef({ scope: barcodeScope, pending: new Map<string, { quantity: number }>() });
  const latestScannerActions = useRef({ onAddToCart, onConfigureProduct });
  const searchBarcodeBurst = useRef(createPosBarcodeBurst());
  useLayoutEffect(() => {
    latestScannerActions.current = { onAddToCart, onConfigureProduct };
  }, [onAddToCart, onConfigureProduct]);
  useLayoutEffect(() => {
    const session = { scope: barcodeScope, pending: new Map<string, { quantity: number }>() };
    scanner.current = session;
    const searchBurst = searchBarcodeBurst.current;
    searchBurst.reset();
    return () => { session.pending.clear(); searchBurst.reset(); };
  }, [barcodeScope, canAddToCart, barcodeCaptureEnabled]);

  async function submitBarcode(value: string, fromScanner = false) {
    const code = normalizePosBarcode(value);
    if (!code || !barcodeScope) return;
    const result = findPosBarcodeProduct(products, code);
    if (result.kind === 'ambiguous') {
      show(isAr ? 'الباركود مكرر لأكثر من صنف. صحّح الأكواد قبل البيع.' : 'This barcode is assigned to multiple items. Correct the codes before selling.', 'error');
      return;
    }
    if (result.kind === 'missing') {
      if (fromScanner || /^\d+$/.test(code)) show(isAr ? 'الباركود غير موجود في أصناف هذا الفرع.' : 'This barcode is not in the branch catalog.', 'warning');
      return;
    }
    if (!canAddToCart) {
      if (addBlockReason) show(addBlockMessage, 'warning');
      return;
    }
    const product = result.product;
    onSearch('');
    if (result.field === 'sku') {
      // Keep deliberate SKU selection behavior for restaurant menu items.
      selectProduct(product);
      return;
    }
    if (!onConfigureProduct) {
      onAddToCart(product, 1);
      return;
    }

    const session = scanner.current;
    if (session.scope !== barcodeScope) return;
    const jobKey = JSON.stringify([product.id, code]);
    const existing = session.pending.get(jobKey);
    if (existing) {
      existing.quantity += 1;
      return;
    }
    const job = { quantity: 1 };
    session.pending.set(jobKey, job);
    try {
      const { data, error } = await catalog.getProductModifiers(product.id);
      if (scanner.current !== session || !session.pending.has(jobKey)) return;
      const modifiers = data as { success?: boolean; groups?: ProductModifierGroup[] } | null;
      if (error || !modifiers?.success || !Array.isArray(modifiers.groups)) throw new Error('MODIFIER_LOOKUP_FAILED');
      // A branch refresh may have replaced or removed this barcode while
      // its modifier lookup was pending. Do not add the now-stale item.
      const current = findPosBarcodeProduct(scannerCatalog.current, code);
      if (current.kind !== 'found' || current.field !== 'barcode' || current.product.id !== product.id) {
        show(isAr ? 'الباركود اتغيّر أثناء تحديث الأصناف. امسح الكود الحالي مرة تانية.' : 'The barcode changed during a catalog refresh. Scan its current code again.', 'warning');
        return;
      }
      if (modifiers.groups.some(group => group.min_selections > 0 || group.options.some(option => option.is_default))) {
        // Do not bypass required choices or silently drop defaults with a price.
        latestScannerActions.current.onConfigureProduct?.(current.product);
        return;
      }
      latestScannerActions.current.onAddToCart(current.product, job.quantity);
    } catch {
      if (scanner.current === session && session.pending.has(jobKey)) {
        show(isAr ? 'تعذر تحميل خيارات الصنف. افتحه من القائمة أو أعد المسح.' : 'Could not load item options. Open it from the catalog or scan again.', 'error');
      }
    } finally {
      session.pending.delete(jobKey);
    }
  }

  const scannerSubmit = useRef(submitBarcode);
  const scannerCatalog = useRef(products);
  useLayoutEffect(() => {
    scannerSubmit.current = submitBarcode;
    scannerCatalog.current = products;
  });

  useLayoutEffect(() => {
    if (!barcodeScope || !canAddToCart || !barcodeCaptureEnabled) return;
    const burst = createPosBarcodeBurst();
    let lastTarget: EventTarget | null = null;
    const receiveScannerKeys = (event: KeyboardEvent) => {
      const target = event.target;
      if (target !== lastTarget) burst.reset();
      lastTarget = target;
      if (event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
        (event.key === 'Tab' && event.shiftKey) ||
        (target instanceof Element && target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="dialog"]'))) {
        burst.reset();
        return;
      }
      const now = performance.now();
      if (burst.consumeDelayedSuffix(event.key, now)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const code = burst.read(event.key, now, candidate => {
        // A focus change without a key event (e.g. a click into an input)
        // must not submit a pending document-level scan.
        if (document.activeElement !== target || !isUniqueCompletePosBarcode(scannerCatalog.current, candidate)) return false;
        void scannerSubmit.current(candidate, true);
        return true;
      });
      if (!code) return;
      const match = findPosBarcodeProduct(scannerCatalog.current, code);
      const isCatalogBarcode = match.kind === 'ambiguous' || (match.kind === 'found' && match.field === 'barcode');
      // Preserve Tab traversal for ordinary text. A recognized code must not
      // activate a dangerous action button when the scanner suffix is Enter.
      if (!isCatalogBarcode && (event.key === 'Tab' || !(/^\d+$/.test(code) || (/[a-z]/i.test(code) && /\d/.test(code))))) return;
      event.preventDefault();
      event.stopPropagation();
      void scannerSubmit.current(code, true);
    };
    document.addEventListener('keydown', receiveScannerKeys, true);
    return () => { document.removeEventListener('keydown', receiveScannerKeys, true); burst.reset(); };
  }, [barcodeScope, canAddToCart, barcodeCaptureEnabled]);

  const handleImageUpload = async (product: Product, file?: File) => {
    if (!file || !product.branch_id || !can('products.edit') || uploadingProductId) return;
    setUploadingProductId(product.id);
    try {
      const { publicUrl } = await uploadProductImage(file, product.branch_id, product.id);
      const { error } = await supabase.from('products').update({ image_url: publicUrl, image_position_x: 0, image_position_y: 0, image_zoom: 1 }).eq('id', product.id).eq('branch_id', product.branch_id);
      if (error) throw error;
      setImageOverrides((current) => ({ ...current, [product.id]: publicUrl }));
      setImageViewOverrides((current) => ({ ...current, [product.id]: { x: 0, y: 0, zoom: 1 } }));
      await invalidatePosCatalogCache();
      show(isAr ? 'تم رفع صورة المنتج' : 'Product photo uploaded', 'success');
    } catch (uploadError) {
      const message = uploadError instanceof Error ? uploadError.message : String(uploadError);
      show(
        message === 'IMAGE_TOO_LARGE'
          ? (isAr ? 'حجم الصورة يجب ألا يتجاوز 5MB' : 'Image must be 5MB or smaller')
          : message === 'INVALID_IMAGE_TYPE'
            ? (isAr ? 'اختر ملف صورة صالح' : 'Choose a valid image file')
            : userFacingErrorMessage(uploadError, isAr ? 'ar' : 'en'),
        'error',
      );
    } finally {
      setUploadingProductId(null);
    }
  };

  const handleImageViewSave = async (view: ProductImageView) => {
    const product = adjustingProduct;
    if (!product || !product.branch_id || !can('products.edit') || savingImageView) return;
    setSavingImageView(true);
    try {
      const { error } = await supabase
        .from('products')
        .update({ image_position_x: view.x, image_position_y: view.y, image_zoom: view.zoom })
        .eq('id', product.id)
        .eq('branch_id', product.branch_id);
      if (error) throw error;
      setImageViewOverrides((current) => ({ ...current, [product.id]: view }));
      await invalidatePosCatalogCache();
      setAdjustingProduct(null);
      show(isAr ? 'تم حفظ موضع وحجم الصورة' : 'Image position and size saved', 'success');
    } catch (saveError) {
      show(userFacingErrorMessage(saveError, isAr ? 'ar' : 'en'), 'error');
    } finally {
      setSavingImageView(false);
    }
  };

  const renderCategories = (mobile = false) => (
    <ScrollableCardStrip className={mobile ? 'pb-1' : 'mt-3 pb-0.5'} testId="pos-category-strip">
      <button type="button" onClick={() => onSelectCategory('')} className={`${mobile ? 'min-h-11 rounded-lg px-3 text-xs' : 'min-h-11 rounded-xl px-4 text-xs'} flex shrink-0 items-center gap-2 font-black transition ${!selectedCategory ? 'bg-ui-primary text-ui-primary-fg shadow-ui-sm' : 'border border-ui-border bg-ui-surface text-ui-muted hover:border-ui-primary hover:text-ui-text'}`}>
        <span className="text-base">▦</span>{mobile ? (isAr ? 'الكل' : 'All') : t('allCategories')}
      </button>
      {categories.map((category) => (
        <button key={category.id} type="button" onClick={() => onSelectCategory(selectedCategory === category.id ? '' : category.id)} className={`${mobile ? 'min-h-11 rounded-lg px-3 text-xs' : 'min-h-11 rounded-xl px-4 text-xs'} shrink-0 font-black transition ${selectedCategory === category.id ? 'bg-ui-primary text-ui-primary-fg shadow-ui-sm' : 'border border-ui-border bg-ui-surface text-ui-muted hover:border-ui-primary hover:text-ui-text'}`}>
          {isAr ? category.name : category.name_en || category.name}
          {!mobile && <span className="ms-1 opacity-50">{counts[category.id] || 0}</span>}
        </button>
      ))}
    </ScrollableCardStrip>
  );

  const renderSearch = (mobile = false) => (
    <div className="relative min-w-0 flex-1">
      <Search className={`absolute start-3 top-1/2 -translate-y-1/2 text-ui-subtle h-4 w-4`} />
      <input
        data-pos-barcode-input
        aria-label={isAr ? 'بحث أو مسح باركود' : 'Search or scan barcode'}
        value={search}
        onChange={(event) => onSearch(event.target.value)}
        onKeyDown={(event) => {
          const burst = searchBarcodeBurst.current;
          if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
              (event.key === 'Tab' && event.shiftKey)) {
            burst.reset();
            return;
          }
          const now = performance.now();
          if (burst.consumeDelayedSuffix(event.key, now)) {
            event.preventDefault();
            return;
          }
          if (event.key === 'Enter') {
            burst.reset();
            event.preventDefault();
            if (!event.repeat) void submitBarcode(event.currentTarget.value);
            return;
          }
          const input = event.currentTarget;
          const code = !event.repeat ? burst.read(event.key, now, barcodeCaptureEnabled && barcodeScope && canAddToCart ? candidate => {
            if (document.activeElement !== input || normalizePosBarcode(input.value) !== candidate ||
              !isUniqueCompletePosBarcode(scannerCatalog.current, candidate)) return false;
            void scannerSubmit.current(candidate, true);
            return true;
          } : undefined) : null;
          if (event.key !== 'Tab' || !code || normalizePosBarcode(event.currentTarget.value) !== code || !barcodeScope || !canAddToCart) return;
          const match = findPosBarcodeProduct(products, code);
          if (match.kind === 'ambiguous' || (match.kind === 'found' && match.field === 'barcode')) {
            event.preventDefault();
            void submitBarcode(code, true);
          }
        }}
        placeholder={mobile ? (isAr ? 'ابحث عن صنف...' : 'Search menu...') : (isAr ? 'ابحث عن منتج أو امسح الباركود / SKU (F3)...' : 'Search a product or scan barcode / SKU (F3)...')}
        className={`${mobile ? 'h-11 rounded-xl bg-ui-page-alt ps-10 pe-9 text-base' : 'h-11 rounded-xl bg-ui-page-alt ps-10 pe-9 text-sm'} w-full border border-ui-border font-bold text-ui-text outline-none transition focus:border-ui-primary focus:ring-2 focus:ring-ui-ring`}
        onBlur={() => searchBarcodeBurst.current.reset()}
        autoComplete="off"
      />
      {search ? <button type="button" onClick={() => onSearch('')} className="absolute end-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-ui-subtle hover:bg-ui-page-alt"><X className="h-4 w-4" /></button> : <ScanBarcode className="absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ui-subtle" />}
    </div>
  );

  return (
    <div ref={inputRef} data-testid="pos-product-browser" className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-ui-page">
      <div data-testid="pos-mobile-catalog-header" data-catalog-ready={canAddToCart} className="flex-shrink-0 border-b border-ui-border bg-ui-surface px-2 pb-1.5 pt-1.5 lg:hidden">
        <div data-testid="pos-mobile-catalog-intro" className="sr-only">
          <h2 className="text-lg font-black text-ui-text">{isAr ? 'اختار طلبك' : 'Choose your order'}</h2>
          <p className="mt-1 text-xs font-medium text-ui-muted">{isAr ? 'اضغط على الصنف للتخصيص أو + للإضافة مباشرة' : 'Tap an item to customize or + to add it directly'}</p>
        </div>
        {addBlockReason && (
          <div className="mb-3 flex items-center justify-between gap-3 rounded-2xl border border-ui-warning/30 bg-ui-warning/10 px-3 py-2.5">
            <div className="flex min-w-0 items-center gap-2"><LockKeyhole className="h-4 w-4 shrink-0 text-ui-warning" /><p className="text-[11px] font-black text-ui-text">{addBlockMessage}</p></div>
            {addBlockReason === 'shift' && can('shifts.view') && <button type="button" onClick={() => navigate(APP_ROUTES.shifts)} className="flex min-h-10 shrink-0 items-center gap-1 rounded-lg bg-ui-warning px-3 text-xs font-semibold text-ui-warning-fg"><Timer className="h-3 w-3" />{isAr ? 'الذهاب للشفتات' : 'Go to shifts'}</button>}
          </div>
        )}
        {renderSearch(true)}
        <div className="mt-1.5 min-w-0">
          {enableStationNavigation ? (
            <MobileStationCategories
              branchId={branchId}
              userId={userId}
              categories={categories}
              selectedCategory={selectedCategory}
              onSelectCategory={onSelectCategory}
            />
          ) : renderCategories(true)}
        </div>
      </div>

      <div className="hidden lg:block z-10 flex-shrink-0 border-b border-ui-border bg-ui-surface/95 px-3 py-2 backdrop-blur">
        {addBlockReason && (
          <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-ui-warning/30 bg-ui-warning/10 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2"><LockKeyhole className="h-4 w-4 shrink-0 text-ui-warning" /><p className="truncate text-[11px] font-black text-ui-text">{addBlockMessage}</p></div>
            {addBlockReason === 'shift' && can('shifts.view') && <button type="button" onClick={() => navigate(APP_ROUTES.shifts)} className="flex min-h-10 shrink-0 items-center gap-1 rounded-lg bg-ui-warning px-2.5 text-xs font-semibold text-ui-warning-fg"><Timer className="h-3 w-3" />{isAr ? 'الذهاب للشفتات' : 'Go to shifts'}</button>}
          </div>
        )}
        <div className="flex gap-2">
          {renderSearch(false)}
          <div className="hidden min-w-14 items-center justify-center rounded-xl border border-ui-border bg-ui-page-alt px-2 text-xs font-black text-ui-muted sm:flex">{filteredProducts.length}</div>
        </div>
        {renderCategories(false)}
      </div>

      <div data-testid="pos-catalog-scroll" className="min-h-0 flex-1 touch-pan-y overflow-y-auto overscroll-y-contain p-1.5 lg:p-3">
        {hasBranch && !shiftChecked && !shiftStatusError && <p role="status" className="mb-2 rounded-xl bg-ui-page-alt p-3 text-sm text-ui-muted">
          {isAr ? 'جار التحقق من الوردية قبل إضافة الأصناف…' : 'Checking the shift before adding items…'}
        </p>}
        {!hasBranch ? <div className="flex h-full flex-col items-center justify-center text-center text-ui-subtle"><ShoppingCart className="mb-3 h-10 w-10 opacity-20" /><p className="font-black">{isAr ? 'اختر الفرع أولاً' : 'Select a branch first'}</p></div> : filteredProducts.length === 0 ? <div className="flex h-full flex-col items-center justify-center text-center text-ui-subtle"><Package className="mb-3 h-10 w-10 opacity-20" /><p className="font-black">{t('noData')}</p></div> : (
          <div className="grid grid-cols-2 content-start items-stretch gap-1.5 sm:grid-cols-[repeat(auto-fill,minmax(145px,1fr))] lg:grid-cols-[repeat(auto-fill,minmax(175px,1fr))] lg:items-start lg:gap-2.5 xl:grid-cols-[repeat(auto-fill,minmax(190px,1fr))]" data-testid="pos-product-grid">
            {filteredProducts.map((product) => {
              const gated = !canAddToCart;
              const productLabel = isAr ? product.name : product.name_en || product.name;
              const categoryLabel = product.category_id ? categoryById[product.category_id] : '';
              const imageUrl = imageOverrides[product.id] || product.image_url;
              const uploading = uploadingProductId === product.id;
              const imageView = imageViewOverrides[product.id] || { x: Number(product.image_position_x) || 0, y: Number(product.image_position_y) || 0, zoom: Number(product.image_zoom) || 1 };
              return (
                <article key={product.id} data-testid={`pos-product-card-${product.id}`} className={`group relative flex min-h-[132px] flex-col overflow-hidden rounded-xl lg:rounded-[22px] border bg-ui-surface text-start shadow-ui-sm transition lg:min-h-[182px] ${gated ? 'border-ui-border opacity-55' : 'border-ui-border premier-interactive-card active:scale-[0.985] hover:-translate-y-0.5 hover:border-ui-primary hover:shadow-ui-md'}`}>
                  <button type="button" disabled={gated} data-pos-editable-media={can('products.edit')} onClick={() => selectProduct(product)} className={`relative h-16 w-full overflow-hidden bg-white text-start lg:h-24 ${gated ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
                    <ProductImage src={imageUrl} name={productLabel} category={categoryLabel} className="h-full w-full" imgClassName="h-full w-full bg-white object-contain p-0.5 lg:p-1.5" positionX={imageView.x} positionY={imageView.y} zoom={imageView.zoom} />
                  </button>
                  {showAvailableStock && (
                    <span
                      data-testid={`pos-product-available-${product.id}`}
                      title={isAr ? 'الكمية المتاحة للبيع من مخزن الطلب' : 'Available to sell from order warehouse'}
                      aria-label={`${isAr ? 'المتاح للبيع' : 'Available to sell'}: ${stockMap[product.id] === undefined ? (isAr ? 'غير معروف' : 'Unknown') : Math.max(0, Number(stockMap[product.id]))}`}
                      className={`absolute end-1 top-1 z-20 flex h-7 min-w-7 items-center justify-center rounded-full border-2 border-ui-surface px-1 text-[10px] lg:end-2 lg:top-2 lg:h-10 lg:min-w-10 lg:px-1.5 lg:text-xs font-black text-white shadow-lg ${stockMap[product.id] === undefined ? 'bg-slate-500' : Number(stockMap[product.id]) <= 0 ? 'bg-red-600' : Number(stockMap[product.id]) <= 5 ? 'bg-amber-500' : 'bg-emerald-600'}`}
                    >
                      {stockMap[product.id] === undefined ? '?' : Math.max(0, Number(stockMap[product.id])).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US', { maximumFractionDigits: 2 })}
                    </span>
                  )}
                  {can('products.edit') && (
                    <>
                      <label onClick={(event) => event.stopPropagation()} className="absolute start-1 top-1 z-10 flex h-11 w-11 cursor-pointer lg:start-2 lg:top-2 lg:h-8 lg:w-8 items-center justify-center rounded-full border border-white/70 bg-ui-surface/95 text-ui-muted shadow-ui-sm backdrop-blur transition hover:text-ui-primary" title={isAr ? 'رفع صورة للمنتج' : 'Upload product photo'}>
                        {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" />}
                        <input data-testid={`product-image-upload-${product.id}`} type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" className="hidden" disabled={!!uploadingProductId} onChange={(event) => { const file = event.target.files?.[0]; event.currentTarget.value = ''; void handleImageUpload(product, file); }} />
                      </label>
                      <button
                        type="button"
                        data-testid={`product-image-adjust-${product.id}`}
                        onClick={(event) => { event.stopPropagation(); setAdjustingProduct(product); }}
                        className="absolute start-[50px] top-1 z-10 flex h-11 w-11 items-center lg:start-12 lg:top-2 lg:h-8 lg:w-8 justify-center rounded-full border border-white/70 bg-ui-surface/95 text-ui-muted shadow-ui-sm backdrop-blur transition hover:text-ui-primary"
                        title={isAr ? 'ضبط موضع وحجم الصورة' : 'Adjust image position and size'}
                      >
                        <Move className="h-4 w-4" />
                      </button>
                    </>
                  )}
                  <div className="flex min-w-0 flex-1 flex-col p-1.5 lg:p-2.5">
                    <p className="min-h-8 break-words text-[13px] font-black leading-4 text-ui-text lg:line-clamp-2 lg:min-h-10 lg:text-[14px] lg:leading-5" title={productLabel}>{productLabel}</p>
                    {categoryLabel && <p className="mt-0.5 break-words text-[11px] leading-tight font-medium text-ui-subtle lg:truncate">{categoryLabel}</p>}
                    <div className="mt-auto flex min-w-0 items-center justify-between gap-1 pt-1 lg:gap-2 lg:pt-2">
                      <span className="min-w-0 break-words text-[13px] font-black leading-tight text-ui-accent lg:text-[15px] lg:truncate">{formatCurrency(product.sale_price, currency, lang)}</span>
                      {!gated && <div className="flex shrink-0 items-center gap-1.5">
                        {onConfigureProduct && <button type="button" onClick={(event) => { event.stopPropagation(); onConfigureProduct(product); }} title={isAr ? 'تخصيص الصنف' : 'Configure Item'} className="hidden h-9 w-9 items-center justify-center rounded-full border border-ui-border bg-ui-page-alt text-ui-muted transition hover:border-ui-primary hover:text-ui-accent lg:flex"><SlidersHorizontal className="h-4 w-4" /></button>}
                        <button type="button" aria-label={isAr ? 'إضافة' : 'Add'} onClick={(event) => { event.stopPropagation(); addProductDirectly(product); }} className="flex h-11 w-11 items-center justify-center rounded-full bg-ui-primary text-ui-primary-fg shadow-ui-sm transition hover:bg-ui-primary/90 active:scale-95"><Plus className="h-5 w-5" /></button>
                      </div>}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
      <ProductImageAdjustModal
        open={!!adjustingProduct}
        src={adjustingProduct ? (imageOverrides[adjustingProduct.id] || adjustingProduct.image_url) : null}
        name={adjustingProduct ? (isAr ? adjustingProduct.name : adjustingProduct.name_en || adjustingProduct.name) : ''}
        category={adjustingProduct?.category_id ? categoryById[adjustingProduct.category_id] : ''}
        initial={adjustingProduct ? (imageViewOverrides[adjustingProduct.id] || { x: Number(adjustingProduct.image_position_x) || 0, y: Number(adjustingProduct.image_position_y) || 0, zoom: Number(adjustingProduct.image_zoom) || 1 }) : { x: 0, y: 0, zoom: 1 }}
        isAr={isAr}
        saving={savingImageView}
        onClose={() => setAdjustingProduct(null)}
        onSave={(view) => { void handleImageViewSave(view); }}
      />
    </div>
  );
}
