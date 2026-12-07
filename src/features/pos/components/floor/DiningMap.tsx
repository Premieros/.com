import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Maximize, Scan, Users } from 'lucide-react';
import type { DiningTable, DiningTableLayout, FloorBackground, FloorDrawingElement, Order } from '@/lib/types';
import { useLanguage } from '@/context/LanguageContext';
import { formatFinancialCurrency } from '@/lib/format';
import { STATUS_STYLES } from '../../utils/orderTypes';
import { orderOperatorName } from '../../utils/operatorName';
import { diningMapPositions, normalizeTableLayout } from '../../utils/diningMapLayout';
import { FloorDrawingLayer } from './FloorDrawingLayer';
import { supabase } from '@/api';
import './diningMap.css';

type DiningMapProps = {
  tables: DiningTable[];
  drawing?: FloorDrawingElement[];
  background?: { areaId: string; photo: FloorBackground } | null;
  drawingControl?: ReactNode;
  ordersByTable?: Record<string, Order[]>;
  currency?: string;
  visibleIds?: ReadonlySet<string>;
  selectedId?: string | null;
  onSelect?: (table: DiningTable) => void;
  draft?: { table: DiningTable; onMove: (layout: DiningTableLayout) => void };
};

export function DiningMap({ tables, ordersByTable, currency, visibleIds, selectedId, onSelect, draft, drawing = [], drawingControl, background }: DiningMapProps) {
  const { lang, t } = useLanguage();
  const ar = lang === 'ar';
  const surface = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [fitScale, setFitScale] = useState(1);
  const [actualSize, setActualSize] = useState(false);
  const drag = useRef<{ id: number; dx: number; dy: number } | null>(null);
  const [loadedBackground, setLoadedBackground] = useState<{ revision: string; src: string } | null>(null);
  const photo = background?.photo;
  const revision = photo?.revision;
  const areaId = background?.areaId;

  useEffect(() => {
    if (!areaId || !revision) return;
    let cancelled = false;
    void supabase.from('dining_area_backgrounds').select('image_data')
      .eq('area_id', areaId).eq('revision', revision).maybeSingle()
      .then(({ data }) => {
        if (!cancelled && typeof data?.image_data === 'string' && data.image_data.startsWith('data:image/jpeg;base64,/9j/')) {
          setLoadedBackground({ revision, src: data.image_data });
        }
      });
    return () => { cancelled = true; };
  }, [areaId, revision]);

  const backdrop = loadedBackground?.revision === revision ? loadedBackground : null;
  const positions = diningMapPositions(tables);
  const draftLayout = draft ? normalizeTableLayout(draft.table.layout) : null;
  if (draft && draftLayout) positions.push({ table: draft.table, layout: draftLayout });
  const width = Math.max(drawingControl ? 900 : 520, photo?.width ?? 0,
    ...positions.map(({ layout }) => layout.x + layout.w + 32),
    ...drawing.map(({ x1, x2 }) => Math.max(x1, x2) + 32));
  const height = Math.max(drawingControl ? 560 : 240, photo?.height ?? 0,
    ...positions.map(({ layout }) => layout.y + layout.h + 32),
    ...drawing.map(({ y1, y2 }) => Math.max(y1, y2) + 32));

  // Editors use original coordinates for dragging. Scale the entire plane
  // together in the read-only map so table and photo positions stay aligned.
  const fitEnabled = !draft && !drawingControl;
  const scale = fitEnabled && !actualSize ? fitScale : 1;

  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || !fitEnabled) return;
    const fitMap = () => {
      if (!element.clientWidth) return;
      const bounds = getComputedStyle(element);
      const maxHeight = Number.parseFloat(bounds.maxHeight);
      const verticalBorder = (Number.parseFloat(bounds.borderTopWidth) || 0) + (Number.parseFloat(bounds.borderBottomWidth) || 0);
      const usableHeight = Number.isFinite(maxHeight) ? Math.max(1, maxHeight - verticalBorder) : height;
      // Use the viewport's outer width so toggling scrollbars does not change
      // the computed fit or create a resize loop.
      const horizontalBorder = (Number.parseFloat(bounds.borderLeftWidth) || 0) + (Number.parseFloat(bounds.borderRightWidth) || 0);
      const usableWidth = Math.max(1, element.getBoundingClientRect().width - horizontalBorder);
      setFitScale(Math.min(1, usableWidth / width, usableHeight / height));
    };
    fitMap();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fitMap);
    observer?.observe(element);
    window.addEventListener('resize', fitMap);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', fitMap);
    };
  }, [fitEnabled, width, height]);

  const startDrag = (event: PointerEvent<HTMLButtonElement>, layout: DiningTableLayout) => {
    if (event.button !== 0 || drag.current || !surface.current) return;
    const origin = surface.current.getBoundingClientRect();
    drag.current = { id: event.pointerId, dx: event.clientX - origin.left - layout.x, dy: event.clientY - origin.top - layout.y };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveDrag = (event: PointerEvent<HTMLButtonElement>, layout: DiningTableLayout) => {
    if (!surface.current || !draft || drag.current?.id !== event.pointerId) return;
    const origin = surface.current.getBoundingClientRect();
    draft.onMove(normalizeTableLayout({
      ...layout,
      x: Math.min(width - layout.w - 16, event.clientX - origin.left - drag.current.dx),
      y: Math.min(height - layout.h - 16, event.clientY - origin.top - drag.current.dy),
    }));
  };

  const canvas = (
      <div ref={surface} data-testid="dining-map-canvas" className="dining-map-canvas"
        data-photo={Boolean(backdrop) || undefined}
        style={{ width, height, transform: fitEnabled ? `scale(${scale})` : undefined }}>
        {backdrop && photo && <img src={backdrop.src} alt="" data-testid="dining-map-background"
          className="dining-map-background" width={photo.width} height={photo.height} draggable={false} />}
        {!!drawing.length && <FloorDrawingLayer elements={drawing} />}
        {drawingControl}
        {positions.map(({ table, layout }) => {
          const editing = draft?.table.id === table.id;
          if (visibleIds && !visibleIds.has(table.id)) return null;
          const orders = ordersByTable?.[table.id] ?? [];
          const guests = orders.reduce((sum, order) => sum + (order.guest_count ?? 0), 0);
          const status = orders.length ? 'occupied' : (STATUS_STYLES[table.status] ? table.status : 'vacant');
          const total = orders.length
            ? formatFinancialCurrency(orders.reduce((sum, order) => sum + (Number(order.total) || 0), 0), currency, lang)
            : '';
          const operators = [...new Set(orders.map(orderOperatorName).filter(Boolean))].join(ar ? '، ' : ', ');
          const orderRef = orders.length > 1 ? (ar ? `${orders.length} حسابات` : `${orders.length} bills`)
            : orders[0] ? `#${orders[0].order_number}` : '';
          const seats = guests ? `${guests}/${table.capacity}` : table.capacity;
          const label = [table.name, t(status), ar ? `المقاعد ${seats}` : `Seats ${seats}`, orderRef, total, operators]
            .filter(Boolean).join(' · ');
          const shape = ['round', 'circle'].includes(table.shape) ? 'dining-map-round' : table.shape === 'square' ? 'dining-map-square' : '';
          const style = { left: layout.x + 10, top: layout.y + 10, width: layout.w, height: layout.h };
          const className = `dining-map-table ${shape} ${STATUS_STYLES[status].card} ${editing || selectedId === table.id ? 'dining-map-selected' : ''}`;
          const content = <>
            <span className="flex max-w-full items-baseline gap-1 px-1 leading-none">
              <span className="truncate text-xs font-bold">{table.name}</span>
              <span className="inline-flex shrink-0 items-center gap-0.5 text-[10px] font-semibold tabular-nums">
                <Users size={10} aria-hidden="true" />{seats}
              </span>
            </span>
            {orders.length ? (
              <>
                <span data-testid={`dining-map-total-${table.id}`} className="max-w-full truncate px-1 text-[11px] font-bold leading-none tabular-nums">{total}</span>
                {operators && <span data-testid={`dining-map-operator-${table.id}`} className="max-w-full truncate px-1 text-[10px] leading-none">{operators}</span>}
                {layout.h >= 65 && <span className="max-w-full truncate px-1 text-[10px] leading-none">{orderRef} · {t(status)}</span>}
              </>
            ) : <span className="max-w-full truncate px-1 text-[10px] leading-none">{t(status)}</span>}
          </>;
          return editing || onSelect ? (
            <button key={table.id} type="button" dir={ar ? 'rtl' : 'ltr'} aria-label={label} title={label}
              data-testid={editing ? 'dining-map-draft' : `dining-map-table-${table.id}`}
              className={className} style={style} data-drag={editing || undefined}
              onClick={editing ? undefined : () => onSelect?.(table)}
              onPointerDown={editing ? event => startDrag(event, layout) : undefined}
              onPointerMove={editing ? event => moveDrag(event, layout) : undefined}
              onLostPointerCapture={editing ? () => { drag.current = null; } : undefined}
              onKeyDown={editing ? event => {
                const step = event.shiftKey ? 1 : 10;
                const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
                if (!move) return;
                event.preventDefault();
                draft.onMove(normalizeTableLayout({ ...layout, x: layout.x + move[0], y: layout.y + move[1] }));
              } : undefined}>
              {content}
            </button>
          ) : <div key={table.id} aria-label={label} dir={ar ? 'rtl' : 'ltr'} className={className} style={style}>{content}</div>;
        })}
      </div>
  );

  return (
    <div className="min-w-0">
      {fitEnabled && fitScale < 1 && (
        <div className="mb-1.5 flex justify-end">
          <button type="button" data-testid="dining-map-size-toggle" aria-pressed={actualSize}
            aria-label={ar ? 'الحجم الأصلي للخريطة' : 'Original map size'}
            onClick={() => setActualSize(value => !value)}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-ui-border px-2 text-xs font-semibold text-ui-text hover:bg-ui-page-alt">
            {actualSize ? <Scan size={15} aria-hidden="true" /> : <Maximize size={15} aria-hidden="true" />}
            {actualSize ? (ar ? 'ملاءمة الشاشة' : 'Fit to screen') : (ar ? 'الحجم الأصلي' : 'Original size')}
          </button>
        </div>
      )}
      <div ref={viewport} dir="ltr" data-testid="dining-map-scroll" className="dining-map-scroll">
        {fitEnabled ? (
          <div className="dining-map-stage" style={{ width: width * scale, height: height * scale }}>
            {canvas}
          </div>
        ) : canvas}
      </div>
    </div>
  );
}
