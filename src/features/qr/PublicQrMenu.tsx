import { CustomerSupportLink } from '@/features/support/CustomerSupportLink';
import { useBunkerCustomerTheme } from './useBunkerPublicTheme';
import { supabase } from '@/api';
import { BranchSocialLinks } from './BranchSocialLinks';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ArrowRight, Heart, Search, ShoppingBag, Home, MapPin, Plus, Minus, Trash2, UtensilsCrossed, ReceiptText, Check, Sun, Moon, ChevronLeft, X, LayoutGrid, Coffee, CupSoda, Sandwich, CakeSlice } from 'lucide-react';
import { ProductImage } from '@/features/catalog/components/ProductImage';
import { qrPublic } from '@/api/domains/qrPublic';
import type { GuestIdentity, GuestOrderType, QrAppearance, QrItem, QrProduct, QrTable } from './service';
import { qrError, qrErrorEnglish } from './errors';
import './customer-menu.css';
import './customer-storefront.css';
import { useGuestVisit } from './useGuestVisit';
import { CartFulfillment } from './CartFulfillment';
import { customerItemKey, customerModifierGroups, customerModifierKey, customerModifierQuote, customerModifierText } from './customerModifiers';
import { GuestVisitPanel } from './GuestVisitPanel';
import { CustomerProductBuild } from './CustomerProductBuild';

interface Draft { key: string; items: QrItem[]; table: string; session?: string; address?: string }
interface Menu { table_name: string; table_id: string; branch_name: string; currency: string; appearance?: QrAppearance; tables: QrTable[]; products: QrProduct[] }

// Category icons are decorative only. Names and selection always come from the branch catalog.
function CategoryIcon({ name }: { name: string }) {
  const Icon = /coffee|tea|قهو|شاي|كافي/i.test(name) ? Coffee
    : /drink|juice|water|مشروب|عصير|مياه/i.test(name) ? CupSoda
    : /burger|sandwich|برجر|ساندوتش/i.test(name) ? Sandwich
    : /dessert|sweet|cake|حلو|كيك/i.test(name) ? CakeSlice : UtensilsCrossed;
  return <Icon size={18} strokeWidth={1.7} aria-hidden="true" />;
}

function foodSymbol(name: string) {
  if (/coffee|قهو|كافي|espresso|latte/i.test(name)) return '☕';
  if (/tea|شاي|شاي/i.test(name)) return '🍵';
  if (/juice|عصير|drink|مشروب|smooth/i.test(name)) return '🥤';
  if (/pizza|بيتزا/i.test(name)) return '🍕';
  if (/burger|برجر|sandwich|ساندوتش|ساندويتش/i.test(name)) return '🍔';
  if (/cake|حلو|dessert|كيك|waffle|وافل/i.test(name)) return '🍰';
  return '🍽️';
}

function demoSymbol(name: string, category?: string) {
  const text = `${name} ${category || ''}`.toLowerCase();
  if (/chicken/.test(text)) return '🍗';
  if (/brownie|chocolate brownie/.test(text)) return '🍫';
  if (/cookie/.test(text)) return '🍪';
  if (/fries|potato/.test(text)) return '🍟';
  if (/onion rings/.test(text)) return '🧅';
  if (/iced|cold brew/.test(text)) return '🥤';
  return foodSymbol(text);
}
function FoodImage({ product, large = false, demo = false, priority = false }: { product: QrProduct; large?: boolean; demo?: boolean; priority?: boolean }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [product.image_url, product.id]);
  const frame = product.image_url?.match(/catalog-product-sprite[.]svg#([a-z0-9-]+)$/i)?.[1];
  const src = frame ? `${import.meta.env.BASE_URL}catalog-product-sprite.svg#${frame}` : product.image_url;
  if (demo) {
    return <div className={`bunker-demo-photo${large ? ' bunker-demo-photo-large' : ''}`}>
      {!failed && src ? <img src={src} alt={product.name} loading={priority || large ? 'eager' : 'lazy'} decoding="async" onError={() => setFailed(true)} /> : <span className="bunker-demo-photo-fallback" role="img" aria-label={product.name}>{demoSymbol(product.name, product.category_name)}</span>}
    </div>;
  }
  return <ProductImage priority={priority || large} src={src} name={product.name} category={product.category_name}
    className={`customer-image-content${large ? ' customer-image-large' : ''}`} imgClassName="customer-full-image" />;
}

export function PublicQrMenu({ token, identity: initialIdentity, session, onClosed, carriedItems, orderSwitcher, onStartNextOrder, onOrderSubmitted, onGuestCheckout }: {
  token: string;
  identity?: GuestIdentity;
  session?: string;
  onClosed?: () => void;
  carriedItems?: QrItem[];
  onGuestCheckout?: (items: QrItem[]) => void;
  orderSwitcher?: ReactNode;
  onStartNextOrder?: (type: GuestOrderType, table: string | null, photo: string | null, items: QrItem[], sourceType: GuestOrderType) => Promise<void>;
  onOrderSubmitted?: () => void;
}) {
  const isBunker = token === '3236a6be44494d89ba2b2a4e7c55fb140564f5a6ae5f4db7bcd7ace6eadeaf62';
  const { mode: bunkerMode, toggle: toggleBunkerTheme } = useBunkerCustomerTheme(isBunker);
  const customerError = isBunker ? qrErrorEnglish : qrError;
  const [changedIdentity, setChangedIdentity] = useState<GuestIdentity | null>(null);
  const [editingFulfillment, setEditingFulfillment] = useState(false);
  const [changingFulfillment, setChangingFulfillment] = useState(false);
  const identity = changedIdentity?.id === initialIdentity?.id ? (changedIdentity ?? initialIdentity) : initialIdentity;
  const secure = !!identity;
  const browseOnly = !!onGuestCheckout;
  const delivery = identity?.order_type === 'delivery';
  const pickup = identity?.order_type === 'pickup';
  const withoutTable = delivery || pickup;
  const visit = useGuestVisit(token, secure, session, !browseOnly);
  const [recoveryCode, setRecoveryCode] = useState(() => { try { return sessionStorage.getItem(`premier_qr_pin_${session}`) || ''; } catch { return ''; } });
  useEffect(() => { if (visit.tracking.visit?.closed) onClosed?.(); }, [visit.tracking.visit?.closed, onClosed]);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [demoPreview, setDemoPreview] = useState(false);
  const [demoOrder, setDemoOrder] = useState<{ items: QrItem[]; total: number; placedAt: string } | null>(null);
  const [checkout, setCheckout] = useState(false);
  const [area, setArea] = useState('');
  const [street, setStreet] = useState('');
  const [building, setBuilding] = useState('');
  const [directions, setDirections] = useState('');
  const [cart, setCart] = useState<Record<string, QrItem>>({});
  const [table, setTable] = useState('');
  const [visibleProducts, setVisibleProducts] = useState(24);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [detail, setDetail] = useState<QrProduct | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [note, setNote] = useState('');
  const [selectedModifierIds, setSelectedModifierIds] = useState<string[]>([]);
  const [detailChoiceError, setDetailChoiceError] = useState('');
  const [page, setPage] = useState<'home' | 'cart' | 'visit'>('home');
  const [favorites, setFavorites] = useState<string[]>([]);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState('');
  const [retry, setRetry] = useState<Draft | null>(null);
  const lock = useRef(false);
  const [sortMode, setSortMode] = useState<'default' | 'price-asc' | 'price-desc' | 'name'>('default');
  const legacyStorageKey = `premier_qr_pending_v1_${token}`;
  const storageKey = secure ? `${legacyStorageKey}:${session}` : legacyStorageKey;
  // Each screen starts at its header, even after scrolling a long product list.
  const detailId = detail?.id;
  useEffect(() => { document.documentElement.scrollTop = 0; }, [detailId, page]);
  const activeBill = [...visit.tracking.bills].reverse().find(b => ['open', 'held'].includes(b.status));
  useEffect(() => { if (activeBill?.table_id) setTable(activeBill.table_id); }, [activeBill?.table_id]);
  useEffect(() => {
    let alive = true;
    let restoredRetry = false;
    setMenu(null); setDemoPreview(false); setDemoOrder(null); setCart(Object.fromEntries((carriedItems ?? []).map(item => [customerItemKey(item), item]))); setRetry(null); setError(''); setReceipt(''); setTable(initialIdentity?.table_id || ''); setDetail(null); setPage(carriedItems?.length && !browseOnly ? 'cart' : initialIdentity?.has_request ? 'visit' : 'home');
    try {
      const saved = sessionStorage.getItem(storageKey);
      const stored: Draft | null = JSON.parse(saved ?? (secure ? sessionStorage.getItem(legacyStorageKey) : null) ?? 'null');
      if (!browseOnly && stored?.key && Array.isArray(stored.items) && (!secure || stored.session === session)) {
        if (!saved && secure) {
          try {
            sessionStorage.setItem(storageKey, JSON.stringify(stored));
            sessionStorage.removeItem(legacyStorageKey);
          } catch { /* Keep using the original copy if storage is full. */ }
        }
        restoredRetry = true;
        setRetry(stored); setTable(stored.table || ''); setPage('cart');
        setCart(Object.fromEntries(stored.items.map(item => [customerItemKey(item), item])));
      }
    } catch { /* Storage may be disabled. */ }
    void (secure ? qrPublic.guestMenu({ p_token: token, p_session: session! }) : browseOnly ? qrPublic.catalog({ p_token: token }) : qrPublic.menu({ p_token: token })).then(({ data, error: failure }) => {
      if (!alive) return;
      if (failure) {
        const message = typeof failure === 'object' && failure && 'message' in failure ? String(failure.message) : '';
        if (isBunker && message.includes('QR_DISABLED')) {
          void supabase.rpc('bunker_demo_menu_preview').then(({data: preview, error: previewError}) => {
            if (!alive) return;
            const sample = preview as (Menu & { demo_preview?: boolean }) | null;
            if (!previewError && sample?.demo_preview && Array.isArray(sample.products)) {
              setMenu(sample); setDemoPreview(true); setRetry(null); setCart({}); setPage('home'); setError('');
              if (!browseOnly) { try { sessionStorage.removeItem(storageKey); } catch { /* No storage. */ } }
            } else setError(customerError(failure));
          }).then(undefined, () => { if (alive) setError(customerError(failure)); });
        } else setError(customerError(failure));
      } else {
        setMenu(data);
        if (carriedItems?.length && Array.isArray(data?.products) && !browseOnly && !restoredRetry) {
          const available = new Map<string, QrProduct>((data.products as QrProduct[]).map(product => [product.id, product]));
          const changed = carriedItems.some(item => {
            const product = available.get(item.product_id);
            if (!product) return !!item.modifier_option_ids?.length;
            if (product.modifier_groups === undefined && !item.modifier_option_ids?.length) return false;
            const quote = customerModifierQuote(product, item.modifier_option_ids ?? []);
            return !quote.valid || quote.price !== item.price;
          });
          if (changed) setError(isBunker ? 'Menu options or prices changed. Review your cart before sending.' : 'تغيرت إضافات أو أسعار المنيو. راجع سلتك قبل الإرسال.');
          setCart(current => Object.fromEntries(Object.entries(current).flatMap(([key, item]) => {
            const product = available.get(item.product_id);
            if (!product) return item.modifier_option_ids?.length ? [[key, item]] : [];
            if (product.modifier_groups !== undefined || item.modifier_option_ids?.length) {
              const quote = customerModifierQuote(product, item.modifier_option_ids ?? []);
              return quote.valid ? [[key, { ...item, name: product.name, price: quote.price, modifiers_snapshot: quote.snapshot }]] : [[key, item]];
            }
            return [[key, { ...item, name: product.name, price: product.price }]];
          })));
        }
      }
    }).catch(failure => { if (alive) setError(customerError(failure)); });
    return () => { alive = false; };
  }, [token, storageKey, legacyStorageKey, initialIdentity, secure, session, carriedItems, browseOnly]);
  async function changeFulfillment(type: GuestOrderType, selectedTable: string | null, photo: string | null) {
    if (!identity || !session || lock.current || retry) return false;
    if (hasSubmitted && !onStartNextOrder) return false;
    lock.current = true;
    setChangingFulfillment(true);
    setError('');
    try {
      if (hasSubmitted) {
        await onStartNextOrder?.(type, selectedTable, photo, items, identity.order_type);
        return true;
      }
      const result = await qrPublic.changeFulfillment({
        p_token: token, p_session: session, p_type: type, p_table: selectedTable, p_photo: photo,
      });
      if (result.error || !result.data) throw result.error || new Error('QR_EMPTY_RESPONSE');
      const next = result.data as GuestIdentity;
      setChangedIdentity(next);
      setTable(next.table_id || '');
      setCheckout(false);
      setArea(''); setStreet(''); setBuilding(''); setDirections('');
      void visit.refresh();
      return true;
    } catch (failure) {
      setError(customerError(failure));
      return false;
    } finally {
      lock.current = false;
      setChangingFulfillment(false);
    }
  }
  async function submit(address?: string) {
    if (demoPreview) {
      const selection = Object.values(cart).filter(item => item.quantity > 0);
      if (!selection.length) return;
      setDemoOrder({ items: selection.map(item => ({ ...item })), total: selection.reduce((sum, item) => sum + item.quantity * item.price, 0), placedAt: new Date().toISOString() });
      setCart({}); setError(''); setReceipt(''); setPage('visit');
      return;
    }
    if (browseOnly || lock.current || (!retry && (!table && !withoutTable || modifierCartInvalid || modifierCartPending))) return;
    lock.current = true; setBusy(true); setError('');
    const draft = retry || { key: crypto.randomUUID(), items: Object.values(cart).filter(i => i.quantity > 0), table, session: visit.session, address };
    // Old uncertain drafts remain on their original link's default table.
    const selectedTable = withoutTable ? '' : draft.table || menu?.table_id || '';
    setRetry({ ...draft, table: selectedTable });
    try {
      try { sessionStorage.setItem(storageKey, JSON.stringify({ ...draft, table: selectedTable })); } catch { /* In-memory fallback. */ }
      const payload = { p_token: token, p_key: draft.key, p_items: draft.items.map(item => {
        const selection = { ...item };
        delete selection.modifiers_snapshot;
        return selection;
      }), p_table: selectedTable };
      const { data, error: failure } = secure && delivery && draft.address
        ? await qrPublic.guestSubmitDelivery({ p_token: token, p_session: visit.session, p_key: draft.key, p_items: payload.p_items, p_address: draft.address })
        : secure ? await qrPublic.guestSubmit({ ...payload, p_table: withoutTable ? null : selectedTable, p_session: visit.session }) : draft.session
        ? await qrPublic.submit({ ...payload, p_session: draft.session })
        : await qrPublic.submitLegacy(payload);
      if (failure) throw failure;
      if (!data?.id) throw new Error('QR_EMPTY_RESPONSE');
      setReceipt(data.id);
      onOrderSubmitted?.();
      if (data.recovery_code) { setRecoveryCode(data.recovery_code); try { sessionStorage.setItem(`premier_qr_pin_${session}`, data.recovery_code); } catch { /* Display remains in memory. */ } }
      setCart({}); setRetry(null);
      setCheckout(false); setPage('visit'); void visit.refresh();
      try { sessionStorage.removeItem(storageKey); } catch { /* No storage. */ }
    } catch (failure) {
      setError(customerError(failure));
      const message = typeof failure === 'object' && failure && 'message' in failure ? String(failure.message) : '';
      if (/QR_(PRICE_CHANGED|PRODUCT_UNAVAILABLE|MODIFIER_UNAVAILABLE|MODIFIER_INVALID|MODIFIER_CHANGED|INVALID_ITEMS|RATE_LIMITED|LINK_INVALID|TABLE_INVALID|DISABLED|SESSION_EXPIRED|ADDRESS_REQUIRED)/.test(message)) {
        setRetry(null);
        try { sessionStorage.removeItem(storageKey); } catch { /* No storage. */ }
      }
    } finally { lock.current = false; setBusy(false); }
  }
  const hasSubmitted = Boolean(receipt || identity?.has_request || visit.tracking.requests.length);
  const needsDeliveryAddress = delivery && !identity?.has_delivery_address && !identity?.has_request && !receipt;
  const items = Object.values(cart).filter(i => i.quantity > 0);
  const total = items.reduce((sum, i) => sum + i.quantity * i.price, 0);
  const count = items.reduce((sum, i) => sum + i.quantity, 0);
  const appearance = menu?.appearance || {};
  const currency = menu?.currency || 'ج.م';
  // A public menu can be unavailable or incomplete without blocking the
  // separate visit recovery flow. Only an actual catalog array is counted.
  const catalogReady = Array.isArray(menu?.products);
  const catalog = catalogReady ? (menu?.products ?? []) : [];
  const categories = [...new Map(catalog.filter(p => p.category_id).map(p => [p.category_id!, { id: p.category_id!, name: p.category_name || 'أصناف', product: p }])).values()];
  const filtered = catalog.filter(p => (!category || p.category_id === category) && (!onlyFavorites || favorites.includes(p.id)) && `${p.name} ${p.description || ''}`.toLowerCase().includes(query.toLowerCase()));
  // Adapted from Restaurant & Cafe Website Menu.tsx (MIT, restaurant-cafe.LICENSE).
  switch (sortMode) {
    case 'price-asc': filtered.sort((a, b) => a.price - b.price); break;
    case 'price-desc': filtered.sort((a, b) => b.price - a.price); break;
    case 'name': filtered.sort((a, b) => a.name.localeCompare(b.name)); break;
  }
  useEffect(() => { setVisibleProducts(24); }, [category, query, onlyFavorites, menu, sortMode]);
  const disabled = busy || !!retry || changingFulfillment;
  const modifierCartPending = !retry && !catalogReady && items.some(item => item.modifier_option_ids !== undefined);
  const modifierCartInvalid = !retry && catalogReady && items.some(item => {
    const product = catalog.find(p => p.id === item.product_id);
    if (!product) return !!item.modifier_option_ids?.length;
    if (product.modifier_groups === undefined && !item.modifier_option_ids?.length) return false;
    const quote = customerModifierQuote(product, item.modifier_option_ids ?? []);
    return !quote.valid || quote.price !== item.price;
  });
  const detailGroups = detail ? customerModifierGroups(detail) : [];
  const detailQuote = detail ? customerModifierQuote(detail, selectedModifierIds) : null;
  const resetFilters = () => { setQuery(''); setCategory(''); setOnlyFavorites(false); setSortMode('default'); };
  const themeButton = isBunker && <button type="button" className="bunker-theme-toggle" aria-label={bunkerMode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'} onClick={toggleBunkerTheme}>{bunkerMode === 'dark' ? <Sun size={20} /> : <Moon size={20} />}</button>;
  const orderTypeLabel = delivery ? (isBunker ? 'Delivery' : 'توصيل')
    : pickup ? (isBunker ? 'Pickup' : 'استلام من الفرع')
    : identity ? (isBunker ? 'Dine in' : 'داخل المطعم')
    : (isBunker ? 'Choose at checkout' : 'اختر عند إتمام الطلب');
  function openProduct(p: QrProduct) {
    const groups = customerModifierGroups(p);
    setDetail(p); setSelectedModifierIds([]); setDetailChoiceError('');
    setQuantity(groups?.length ? 1 : cart[p.id]?.quantity || 1);
    setNote(groups?.length ? '' : cart[p.id]?.notes || '');
  }
  function toggleModifier(groupId: string, optionId: string) {
    if (!detailGroups || disabled) return;
    const group = detailGroups.find(g => g.id === groupId);
    if (!group?.options.some(o => o.id === optionId)) return;
    const groupIds = group.options.map(o => o.id);
    setDetailChoiceError('');
    setSelectedModifierIds(current => {
      if (current.includes(optionId)) return current.filter(id => id !== optionId);
      const count = current.filter(id => groupIds.includes(id)).length;
      if (group.max_selections === 1) return [...current.filter(id => !groupIds.includes(id)), optionId];
      if (count >= group.max_selections) return current;
      return [...current, optionId];
    });
  }
  function addProduct() {
    if (!detail || disabled || !detailQuote?.valid) return;
    const configured = !!detailGroups?.length;
    const key = customerModifierKey(detail.id, detailQuote.ids);
    const existing = cart[key];
    if (configured && existing?.quantity && existing.notes !== note) {
      setDetailChoiceError(isBunker ? 'This selection is already in your cart with different notes. Edit its notes in the cart.' : 'هذا الاختيار موجود في السلة بملاحظات مختلفة. عدّل ملاحظاته من السلة.');
      return;
    }
    if (configured && (existing?.quantity ?? 0) + quantity > 99) {
      setDetailChoiceError(isBunker ? 'Maximum quantity is 99 per selection.' : 'الحد الأقصى 99 لكل اختيار.');
      return;
    }
    setCart(c => ({ ...c, [key]: { product_id: detail.id, name: detail.name, price: detailQuote.price,
      quantity: configured ? (c[key]?.quantity ?? 0) + quantity : quantity, notes: note,
      ...(detailQuote.ids.length ? { modifier_option_ids: detailQuote.ids, modifiers_snapshot: detailQuote.snapshot } : {}) } }));
    setDetail(null); setReceipt('');
  }
  function changeQuantity(id: string, value: number) { setCart(c => c[id] ? ({ ...c, [id]: { ...c[id], quantity: Math.max(0, Math.min(99, Math.trunc(value) || 0)) } }) : c); }
  return <main dir={isBunker ? "ltr" : "rtl"} lang={isBunker ? "en" : "ar"} data-bunker-theme={isBunker ? bunkerMode : undefined} className={`customer-app customer-storefront customer-order-menu${page === 'home' && count > 0 && !detail ? ' customer-has-cart-dock' : ''}${isBunker ? " bunker-customer" : ""}`}>
    {detail ? <>
      <header className="customer-detail-header"><button aria-label={isBunker ? "Back to menu" : "العودة للمنيو"} onClick={() => setDetail(null)}>{isBunker ? <ChevronLeft size={22} /> : <ArrowRight size={22} />}</button><h1>{isBunker ? "Item details" : "تفاصيل الصنف"}</h1><button aria-label={isBunker ? 'Add to favorites' : 'إضافة للمفضلة'} aria-pressed={favorites.includes(detail.id)} onClick={() => setFavorites(f => f.includes(detail.id) ? f.filter(id => id !== detail.id) : [...f, detail.id])}><Heart size={22} fill={favorites.includes(detail.id) ? '#ff8a35' : 'none'} /></button><CustomerSupportLink token={token} english={isBunker} /></header>
      <div className="customer-detail-stage"><div className="customer-detail-visual">
      <div className="customer-detail-image"><FoodImage key={detail.id} product={detail} large demo={demoPreview} /></div>
      <div className="customer-detail-intro"><span className="customer-eyebrow">{detail.category_name || (isBunker ? 'BUNKER menu' : 'منيو الفرع')}</span><h2>{detail.name}</h2><strong className="customer-price">{Number(detailGroups ? detailQuote?.price ?? detail.price : detail.price).toFixed(2)} <small>{currency}</small></strong>
        {detail.description && <p>{detail.description}</p>}
      </div>
      {!!detailGroups?.length && detailQuote && <CustomerProductBuild groups={detailGroups} selected={detailQuote.snapshot} english={isBunker} />}
      </div><div className="customer-detail-copy">
        {!detailGroups && <p role="alert" className="customer-alert">{isBunker ? 'These options cannot be loaded. Refresh the menu.' : 'تعذر تحميل إضافات الصنف. حدّث المنيو.'}</p>}
        {!!detailGroups?.length && <div className="customer-modifiers">{detailGroups.map(group => {
          const selected = group.options.filter(option => selectedModifierIds.includes(option.id)).length;
          const title = isBunker ? group.name_en || group.name : group.name;
          const selectionRange = group.min_selections === group.max_selections ? String(group.min_selections) : `${group.min_selections}–${group.max_selections}`;
          return <fieldset key={group.id} className="customer-modifier-group" disabled={disabled}>
            <legend>{title}</legend><p>{group.min_selections > 0
              ? (isBunker ? `Required · Choose ${selectionRange}` : `إلزامي · اختر ${selectionRange}`)
              : (isBunker ? `Optional · Up to ${group.max_selections}` : `اختياري · حتى ${group.max_selections}`)}</p>
            {group.options.map(option => {
              const checked = selectedModifierIds.includes(option.id);
              const name = isBunker ? option.name_en || option.name : option.name;
              return <label key={option.id} className={`customer-modifier-option${checked ? " is-selected" : ""}`}><input type="checkbox" checked={checked}
                disabled={disabled || (!checked && group.max_selections > 1 && selected >= group.max_selections)}
                onChange={() => toggleModifier(group.id, option.id)} /><span>{name}</span>
                {option.price_delta !== 0 && <small dir="ltr">{option.price_delta > 0 ? '+' : ''}{option.price_delta.toFixed(2)} {currency}</small>}</label>;
            })}
          </fieldset>;
        })}</div>}
        {detailChoiceError && <p role="alert" className="customer-alert">{detailChoiceError}</p>}
        <div className="customer-choice"><span>{isBunker ? 'Quantity' : 'الكمية'}</span><div className="customer-stepper"><button disabled={disabled || quantity <= 1} aria-label={isBunker ? 'Decrease quantity' : 'تقليل الكمية'} onClick={() => setQuantity(q => q - 1)}><Minus size={18} /></button><output>{quantity}</output><button disabled={disabled || quantity >= 99} aria-label={isBunker ? 'Increase quantity' : 'زيادة الكمية'} onClick={() => setQuantity(q => q + 1)}><Plus size={18} /></button></div></div>
        <label className="customer-note">{isBunker ? 'Notes for our team' : 'ملاحظات للموظف'}<textarea maxLength={300} placeholder={isBunker ? 'Any special requests?' : 'هل لديك طلب خاص؟'} value={note} disabled={disabled} onChange={e => setNote(e.target.value)} /></label>
      </div></div><div className="customer-detail-action"><button className="customer-primary" disabled={disabled || !detailQuote?.valid} onClick={addProduct}>{isBunker ? 'Add to cart' : 'أضف إلى السلة'} <span>{((detailQuote?.price ?? detail.price) * quantity).toFixed(2)} {currency}</span></button></div>
    </> : <>
      <header className="customer-header storefront-head">
        <div className="customer-brand-icon">{appearance.logo_url ? <img src={appearance.logo_url} alt={isBunker ? 'BUNKER logo' : 'شعار الفرع'} /> : <UtensilsCrossed size={25} aria-hidden="true" />}</div>
        <div className="storefront-brand-copy">
          <h1>{appearance.brand_name || menu?.branch_name || (isBunker ? 'BUNKER' : 'منيو الفرع')}</h1>
          <p>{appearance.subtitle || (isBunker ? 'Burger & Specialty Coffee' : 'طلب العملاء')}</p>
        </div>
        <button type="button" className="customer-favorite" aria-label={isBunker ? "Favorites" : "عرض المفضلة"} aria-pressed={onlyFavorites} onClick={() => { setOnlyFavorites(v => !v); setPage('home'); }}><Heart fill={onlyFavorites ? 'currentColor' : 'none'} size={22} /></button>
        {themeButton}<CustomerSupportLink token={token} english={isBunker} />
        {page === 'home' && <div className="bunker-order-context storefront-context">
          <MapPin size={20} aria-hidden="true" />
          <div><small>{isBunker ? 'How to receive your order' : 'طريقة استلام طلبك'}</small><strong>{orderTypeLabel}{identity?.table_name && !withoutTable ? ' · ' + identity.table_name : ''}</strong></div>
          {identity && <button type="button" disabled={disabled} onClick={() => setPage('cart')}>{isBunker ? 'Review' : 'مراجعة'}</button>}
        </div>}
      </header>
      {isBunker && <BranchSocialLinks slug="bunker" />}
      {demoPreview && <p className="customer-demo-notice" role="status"><strong>MENU PREVIEW</strong> · Browse the current BUNKER menu and test checkout. No actual order or payment is created.</p>}
      {error && <p role="alert" className="customer-alert">{error}</p>}
      {recoveryCode && <div className="customer-recovery" role="status"><strong>{isBunker ? 'Your recovery code:' : 'رمز استرجاع طلبك:'} <b dir="ltr">{recoveryCode}</b></strong><p>{isBunker ? 'Keep this code to open your order on another device. Do not share it. Ask our team for help if lost.' : 'احتفظ به لفتح طلبك من جهاز جديد. لا تشاركه مع الآخرين. إذا نسيته اطلب رمزًا جديدًا من الموظف.'}</p></div>}
      {receipt && <div role="status" className="customer-receipt"><Check size={26} /><strong>{isBunker ? 'Your order has reached our team' : 'وصل طلبك للموظف'}</strong><p>{receipt}</p><small>{isBunker ? 'Track your order under My Order.' : 'تابع حالة طلبك وحسابك من زر «طلبي».'}</small></div>}
      {page === 'home' ? <>
        <div className="cafe-menu-controls">
          <div className="customer-search"><Search size={20} aria-hidden="true" />
            <input aria-label={isBunker ? 'Search menu' : 'ابحث في المنيو'} placeholder={isBunker ? 'Search our menu…' : 'ابحث في المنيو…'} value={query} onChange={e => setQuery(e.target.value)} />{query && <button type="button" aria-label={isBunker ? 'Clear search' : 'مسح البحث'} onClick={() => setQuery('')}><X size={18} aria-hidden="true" /></button>}
          </div>
        </div>
        <div className="cafe-category-tabs" role="group" aria-label={isBunker ? 'Menu categories' : 'أقسام المنيو'}>
          <button type="button" aria-pressed={!category} onClick={() => setCategory('')}><LayoutGrid size={18} strokeWidth={1.7} aria-hidden="true" />{isBunker ? 'All' : 'الكل'}</button>
          {categories.map(c => <button type="button" key={c.id} aria-pressed={category === c.id} onClick={() => setCategory(c.id)}><CategoryIcon name={c.name} />{c.name}</button>)}
        </div>
        {(appearance.banner_text || appearance.banner_image_url) && <section className="bunker-menu-banner storefront-banner" aria-label={isBunker ? 'Restaurant announcement' : 'إعلان الفرع'}>
          {appearance.banner_image_url && <img src={appearance.banner_image_url} alt="" loading="lazy" decoding="async" />}
          {appearance.banner_text && <p>{appearance.banner_text}</p>}
        </section>}
        <div className="cafe-menu-heading">
          <div><h2>{isBunker ? 'Our Menu' : 'المنيو'}</h2>{catalogReady && <p className="bunker-menu-count storefront-menu-count" aria-live="polite">{filtered.length} {isBunker ? (filtered.length === 1 ? 'item' : 'items') + ' available' : 'صنف متاح'}</p>}</div>
          <select className="storefront-sort" aria-label={isBunker ? 'Sort menu' : 'ترتيب المنيو'} value={sortMode} onChange={e => setSortMode(e.target.value as typeof sortMode)}>
            <option value="default">{isBunker ? 'Default order' : 'الترتيب الافتراضي'}</option>
            <option value="price-asc">{isBunker ? 'Price: low to high' : 'السعر من الأقل للأعلى'}</option>
            <option value="price-desc">{isBunker ? 'Price: high to low' : 'السعر من الأعلى للأقل'}</option>
            <option value="name">{isBunker ? 'Name' : 'الاسم'}</option>
          </select>
          {onlyFavorites && <button type="button" onClick={() => setOnlyFavorites(false)}>{isBunker ? 'Clear favorites filter' : 'إلغاء فلتر المفضلة'}</button>}
        </div>
        {!menu && !error && <p className="customer-empty" role="status">{isBunker ? 'Loading menu…' : 'جارٍ تحميل المنيو…'}</p>}
        {menu && filtered.length === 0 && <div className="customer-empty"><ShoppingBag size={32} aria-hidden="true" /><p>{!catalogReady ? (isBunker ? 'Unable to load menu items.' : 'تعذر تحميل أصناف المنيو.') : catalog.length ? (isBunker ? 'No items match these filters.' : 'لا توجد أصناف مطابقة للفلاتر.') : (isBunker ? 'No items available yet.' : 'لا توجد أصناف للعرض حاليًا.')}</p>{catalog.length > 0 && <button type="button" onClick={resetFilters}>{isBunker ? 'Clear filters' : 'مسح الفلاتر'}</button>}</div>}
        {!menu && !error && <div className="customer-products" role="status" aria-label={isBunker ? 'Loading menu' : 'جارٍ تحميل المنيو'}>
          {Array.from({ length: 4 }, (_, index) => <div className="customer-product storefront-skeleton" key={index} aria-hidden="true">
            <div className="customer-product-image" /><span className="block h-6" />
          </div>)}
        </div>}
        <div className="customer-products cafe-food-grid">{filtered.slice(0, visibleProducts).map((product, index) => (
          <article key={product.id} className="customer-product cafe-food-card">
            <button type="button" className="customer-product-open" aria-label={isBunker ? `View details for ${product.name}` : `تفاصيل ${product.name}`} onClick={() => openProduct(product)}>
              <div className="customer-product-image">
                <FoodImage key={product.id} product={product} demo={demoPreview} priority={index < 3} />
                {product.category_name && <span className="cafe-category-badge">{product.category_name}</span>}
              </div>
              <div className="cafe-food-copy">
                <h3>{product.name}</h3>
                {product.description && <p className="customer-product-description">{product.description}</p>}
              </div>
            </button>
            <footer className="cafe-food-footer">
              <strong className="customer-product-price">{Number(product.price).toFixed(2)} <small>{currency}</small></strong>
              <button type="button" className="customer-add" aria-label={isBunker ? `Add ${product.name}` : `إضافة ${product.name}`} disabled={disabled} onClick={() => openProduct(product)}>
                <Plus size={18} aria-hidden="true" />{items.filter(item => item.product_id === product.id).reduce((sum,item) => sum + item.quantity,0) || (isBunker ? 'Add' : 'إضافة')}
              </button>
            </footer>
          </article>
        ))}</div>
        {filtered.length > visibleProducts && <button className="customer-refresh" onClick={() => setVisibleProducts(count => count + 24)}>
          {isBunker ? 'Show more items' : 'عرض أصناف إضافية'}
        </button>}
        {!retry && <button className="customer-refresh" disabled={busy} onClick={() => window.location.reload()}>{isBunker ? 'Refresh menu & prices' : 'تحديث المنيو والأسعار'}</button>}
      </> : page === 'visit' && demoPreview ? <section className="customer-cart customer-demo-checkout" role="status"><div className="customer-section-title"><h2>{demoOrder ? 'Demo order confirmed' : 'Demo order preview'}</h2></div>{demoOrder ? <><p className="customer-demo-notice"><strong>SIMULATION ONLY</strong> · The products are in the branch catalog, but this test order was not sent to staff, the kitchen, or the sales system.</p><div className="customer-demo-summary">{demoOrder.items.map(item => <div key={customerItemKey(item)} className="customer-demo-summary-line"><span>{item.quantity} × {item.name}</span><strong>{(item.price * item.quantity).toFixed(2)} {currency}</strong>{customerModifierText(item,isBunker) && <small>{customerModifierText(item,isBunker)}</small>}{item.notes && <small>Note: {item.notes}</small>}</div>)}</div><div className="customer-total"><span>Demo total</span><strong>{demoOrder.total.toFixed(2)} {currency}</strong></div><p className="customer-table-hint">No payment was taken. Your test order was not registered.</p><button className="customer-primary" onClick={() => { setDemoOrder(null); setPage('home'); }}>Try another order</button></> : <><p className="customer-demo-notice">Add products to your cart and press <strong>Simulate order</strong> to preview a confirmation without sending anything.</p><button className="customer-primary" onClick={() => setPage(items.length ? 'cart' : 'home')}>{items.length ? 'Continue to cart' : 'Explore menu'}</button></>}</section> : page === 'visit' ? <>{orderSwitcher}{!browseOnly && <GuestVisitPanel secure={secure} key={visit.session} token={token} session={visit.session} table={table} currency={currency} tracking={visit.tracking} error={visit.error} refresh={visit.refresh} newVisit={() => { if (!retry) { visit.newVisit(); setReceipt(''); setTable(''); } }} />}</> : <section className="customer-cart"><ol className="bunker-checkout-steps storefront-steps" aria-label={isBunker ? 'Order progress' : 'مراحل الطلب'}><li className={!checkout ? 'is-current' : ''} aria-current={!checkout ? 'step' : undefined}>1 · {isBunker ? 'Review cart' : 'مراجعة السلة'}</li><li className={checkout ? 'is-current' : ''} aria-current={checkout ? 'step' : undefined}>2 · {delivery ? (isBunker ? 'Address' : 'العنوان') : (isBunker ? 'Order details' : 'تفاصيل الطلب')}</li><li>3 · {isBunker ? 'Send' : 'إرسال'}</li></ol><div className="customer-section-title"><h2>{isBunker ? 'Your cart' : 'سلتك'}</h2><span>{count} {isBunker ? 'items' : 'أصناف'}</span></div>{items.length === 0 && !receipt && <div className="customer-empty"><ShoppingBag size={42} /><p>{isBunker ? 'Your cart is waiting for something delicious.' : 'سلتك في انتظار اختياراتك'}</p><button onClick={() => setPage('home')}>{isBunker ? 'Explore menu' : 'استكشف المنيو'}</button></div>}{items.map(item => {
          const product = catalog.find(candidate => candidate.id === item.product_id);
          const name = product?.name || item.name || (isBunker ? 'Item' : 'صنف');
          const itemKey = customerItemKey(item);
          return <article className="customer-cart-item cafe-cart-item" key={itemKey}>
            {product && <div className="cafe-cart-photo"><FoodImage product={product} demo={demoPreview} /></div>}
            <div className="cafe-cart-copy">
              <strong>{name}</strong>{customerModifierText(item,isBunker) && <small className="customer-modifier-summary">{customerModifierText(item,isBunker)}</small>}<span>{(item.price * item.quantity).toFixed(2)} {currency}</span>
              <label>{isBunker ? 'Notes' : 'ملاحظات'}<input maxLength={300} value={item.notes} disabled={disabled} onChange={e => setCart(c => ({ ...c, [itemKey]: { ...item, notes: e.target.value } }))} /></label>
            </div>
            <div className="cafe-cart-actions">
              <button type="button" disabled={disabled} aria-label={isBunker ? `Remove ${name}` : `حذف ${name}`} onClick={() => changeQuantity(itemKey, 0)}><Trash2 size={18} /></button>
              <div className="customer-stepper">
                <button type="button" disabled={disabled || item.quantity <= 1} aria-label={isBunker ? `Decrease ${name}` : `تقليل ${name}`} onClick={() => changeQuantity(itemKey, item.quantity - 1)}><Minus size={16} /></button>
                <input aria-label={isBunker ? `Quantity of ${name}` : `كمية ${name}`} type="number" min="0" max="99" value={item.quantity} disabled={disabled} onChange={e => changeQuantity(itemKey, Number(e.target.value))} />
                <button type="button" disabled={disabled || item.quantity >= 99} aria-label={isBunker ? `Increase ${name}` : `زيادة ${name}`} onClick={() => changeQuantity(itemKey, item.quantity + 1)}><Plus size={16} /></button>
              </div>
            </div>
          </article>;
        })}
      {modifierCartPending && <p role="status" className="customer-table-hint">{isBunker ? 'Checking selected options…' : 'جارٍ التحقق من الإضافات المختارة…'}</p>}
      {modifierCartInvalid && <p role="alert" className="customer-alert">{isBunker ? 'A selection is no longer available. Remove it and select again from the menu.' : 'لم يعد اختيار أحد الأصناف متاحًا. احذفه واختره من المنيو مرة أخرى.'}</p>}
      {!demoPreview && !secure && !browseOnly && <div className="customer-table"><label htmlFor="customer-table">{withoutTable ? (isBunker ? 'Order type' : 'نوع الطلب') : secure ? (isBunker ? 'Your table' : 'طاولتك المعتمدة') : (isBunker ? 'Choose a table' : 'اختر طاولتك')}</label>{withoutTable ? <strong>{pickup ? (isBunker ? 'Pickup' : 'استلام من المطعم') : (isBunker ? 'Delivery' : 'توصيل')}</strong> : <select id="customer-table" value={table} disabled={secure || disabled || !!activeBill} onChange={e => setTable(e.target.value)}><option value="">{isBunker ? 'Select a table' : 'اختر الطاولة'}</option>{menu?.tables?.map(t => <option key={t.id} value={t.id}>{t.name}{t.busy ? (isBunker ? ' · Occupied' : ' · مشغولة') : ''}</option>)}</select>}</div>}
      {!demoPreview && !secure && !browseOnly && <p className="customer-table-hint">{secure ? withoutTable ? (isBunker ? 'Follow your order in My Order.' : 'تابع حالة الطلب من زر طلبي.') : (isBunker ? 'Your table is linked to your visit. Please ask our team to change it.' : 'الطاولة مرتبطة بزيارتك؛ تغييرها يتم لدى الموظف فقط.') : menu?.tables?.find(t => t.id === table)?.busy ? (isBunker ? 'This table is occupied. Our team will confirm an alternative.' : 'هذه الطاولة مشغولة؛ سيؤكد الموظف طاولة بديلة معك.') : (isBunker ? 'Our team confirms your table and order before preparation.' : 'الموظف يؤكد الطاولة والطلب قبل التحضير.')}</p>}
        {!demoPreview && identity && <CartFulfillment type={identity.order_type}
          tableName={identity.table_name || menu?.tables.find(option => option.id === table)?.name}
          tables={menu?.tables ?? []} english={isBunker}
          locked={busy || !!retry || (hasSubmitted && !onStartNextOrder)} newOrder={hasSubmitted}
          saving={changingFulfillment} editing={editingFulfillment} setEditing={setEditingFulfillment} onSave={changeFulfillment} />}
        <div className={`storefront-cart-summary${items.length > 0 && !editingFulfillment && (!checkout || retry) ? ' storefront-cart-summary--dock' : ''}`}>
          <div className="customer-total"><span>{isBunker ? 'Subtotal' : 'إجمالي الأصناف'}</span><strong><bdi>{total.toFixed(2)} {currency}</bdi></strong></div><p className="customer-table-hint">{demoPreview ? 'Demo only — no payment, tax invoice, or real order will be created.' : isBunker ? 'Taxes are calculated on your branch bill. Payment is handled by our team.' : 'الضرائب حسب فاتورة الفرع · الدفع لدى الموظف'}</p>
          {browseOnly && !demoPreview && <button className="customer-primary" disabled={!items.length || disabled || modifierCartInvalid || modifierCartPending} onClick={() => onGuestCheckout?.(items)}>{isBunker ? 'Choose how to receive your order' : 'اختيار طريقة استلام الطلب'}</button>}
          {(!browseOnly || demoPreview) && !editingFulfillment && (!checkout || retry) && <button className="customer-primary" disabled={busy || changingFulfillment || (!retry && (!items.length || modifierCartInvalid || modifierCartPending || (!demoPreview && !table && !withoutTable)))} onClick={() => needsDeliveryAddress && !retry ? setCheckout(true) : void submit()}>{demoPreview ? 'Simulate order — no charge' : busy ? (isBunker ? 'Sending…' : 'جارٍ الإرسال…') : retry ? (isBunker ? 'Retry the same order' : 'إعادة إرسال نفس الطلب بأمان') : needsDeliveryAddress ? (isBunker ? 'Continue to address' : 'متابعة إلى العنوان') : (isBunker ? 'Place order' : 'إرسال الطلب للموظف')}</button>}
        </div>
        {!editingFulfillment && checkout && delivery && !retry && <form className="customer-delivery-checkout" onSubmit={event => {
          event.preventDefault();
          const address = [area, street, building, directions].map(value => value.trim()).filter(Boolean).join('، ');
          if (area.trim() && street.trim() && building.trim()) void submit(address);
        }}>
          <h3>{isBunker ? 'Delivery address' : 'عنوان التوصيل'}</h3>
          <label>{isBunker ? 'Area' : 'المنطقة'}<input required maxLength={80} value={area} onChange={event => setArea(event.target.value)} /></label>
          <label>{isBunker ? 'Street' : 'الشارع'}<input required maxLength={140} value={street} onChange={event => setStreet(event.target.value)} /></label>
          <label>{isBunker ? 'Building, floor or unit' : 'العمارة والدور أو الشقة'}<input required maxLength={100} value={building} onChange={event => setBuilding(event.target.value)} /></label>
          <label>{isBunker ? 'Landmark or directions (optional)' : 'علامة مميزة أو تعليمات (اختياري)'}<textarea maxLength={150} value={directions} onChange={event => setDirections(event.target.value)} /></label>
          <p>{isBunker ? 'The restaurant will confirm your delivery charge and total.' : 'المطعم يؤكد رسوم التوصيل والإجمالي بعد استلام الطلب.'}</p>
          <button className="customer-primary" disabled={busy || !items.length || modifierCartInvalid || modifierCartPending}>{isBunker ? 'Send order to restaurant' : 'إرسال الطلب للمطعم'}</button>
          <button type="button" className="customer-refresh" onClick={() => setCheckout(false)}>{isBunker ? 'Back to cart' : 'العودة للسلة'}</button>
        </form>}
        {retry && <p className="customer-alert">{isBunker ? 'Previous order status is uncertain. Retry the same request to prevent duplicates.' : 'نتيجة الطلب السابق غير مؤكدة. أعد إرساله بنفس الرقم لتجنب التكرار.'}</p>}
      </section>}
      {page === 'home' && count > 0 && <button type="button" className="customer-cart-dock" onClick={() => setPage('cart')}>
        <ShoppingBag size={20} aria-hidden="true" /><span>{isBunker ? 'View cart' : 'عرض السلة'} · {count}</span>
        <strong dir="auto">{total.toFixed(2)} {currency}</strong>
      </button>}
      <nav className="customer-bottom customer-glass-nav" aria-label={isBunker ? 'Menu navigation' : 'تصفح المنيو'}>
        <span className="customer-glass-track" aria-hidden="true">
          <span className="customer-glass-marker" style={{ insetInlineStart: `${['home', 'cart', 'visit'].indexOf(page) * (100 / 3)}%` }} />
        </span>
        {([
          { id: 'home', Icon: Home, label: isBunker ? 'Home' : 'الرئيسية' },
          { id: 'cart', Icon: ShoppingBag, label: isBunker ? 'Cart' : 'السلة' },
          { id: 'visit', Icon: ReceiptText, label: demoPreview ? 'Demo order' : isBunker ? 'My order' : 'طلبي' },
        ] as const).map(({ id, Icon, label }) => (
          <button
            key={id}
            type="button"
            aria-current={page === id ? 'page' : undefined}
            aria-label={id === 'cart' ? (isBunker ? `Open cart, ${count} items` : `فتح السلة، ${count} أصناف`) : id === 'visit' ? (isBunker ? 'My order and bill' : 'طلبي وحسابي') : undefined}
            onClick={() => {
              setPage(id);
              const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
              if (id === 'home') {
                window.scrollTo({ top: 0, behavior: reducedMotion ? 'instant' : 'smooth' });
              }
            }}
          >
            <span className="customer-glass-icon"><Icon size={20} aria-hidden="true" />
              {id === 'cart' && count > 0 && <b aria-hidden="true">{count}</b>}
            </span>
            <span>{label}</span>
          </button>
        ))}
      </nav>
    </>}
  </main>;
}
