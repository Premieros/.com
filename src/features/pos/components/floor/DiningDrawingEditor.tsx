import { useState } from 'react';
import { DoorOpen, Footprints, Minus, Square, Type, Undo2, X } from 'lucide-react';
import { Button } from '@/components/Button';
import { useLanguage } from '@/context/LanguageContext';
import type { DiningTable, FloorDrawingElement, FloorDrawingKind } from '@/lib/types';
import { DiningMap } from './DiningMap';

type Point = { x: number; y: number };

const tools = [
  { kind: 'room', icon: Square, ar: 'حدود الصالة', en: 'Room outline' },
  { kind: 'wall', icon: Minus, ar: 'جدار', en: 'Wall' },
  { kind: 'door', icon: DoorOpen, ar: 'باب', en: 'Door' },
  { kind: 'aisle', icon: Footprints, ar: 'ممر', en: 'Aisle' },
  { kind: 'label', icon: Type, ar: 'تسمية', en: 'Label' },
] as const;

const gridPoint = (x: number, y: number): Point => {
  const snap = (value: number) => Math.max(0, Math.min(5000, Math.round(value / 10) * 10));
  return { x: snap(x), y: snap(y) };
};

const segment = (kind: FloorDrawingKind, start: Point, end: Point): FloorDrawingElement => ({
  kind, x1: start.x, y1: start.y, x2: end.x, y2: end.y,
});

export function DiningDrawingEditor({ tables, initial, saving, onSave, background }: {
  tables: DiningTable[];
  background?: Parameters<typeof DiningMap>[0]['background'];
  initial: FloorDrawingElement[];
  saving: boolean;
  onSave: (elements: FloorDrawingElement[]) => void;
}) {
  const { lang } = useLanguage();
  const ar = lang === 'ar';
  const [kind, setKind] = useState<FloorDrawingKind>('room');
  const [elements, setElements] = useState(initial);
  const [history, setHistory] = useState<FloorDrawingElement[][]>([]);
  const [start, setStart] = useState<Point | null>(null);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [label, setLabel] = useState('');
  const atLimit = elements.length >= 150;

  function change(next: FloorDrawingElement[]) {
    setHistory(current => [...current, elements]);
    setElements(next);
  }

  function place(point: Point) {
    if (atLimit) return;
    if (kind === 'label') {
      const text = label.trim();
      if (text) change([...elements, { ...segment(kind, point, point), text }]);
      return;
    }
    if (!start) {
      setStart(point);
      return;
    }
    if (start.x === point.x && start.y === point.y) return;
    if ((kind === 'room' || kind === 'aisle') && (start.x === point.x || start.y === point.y)) return;
    change([...elements, segment(kind, start, point)]);
    setStart(null);
  }

  const preview = start && cursor ? [...elements, segment(kind, start, cursor)] : elements;
  const instructions = kind === 'label'
    ? (ar ? 'اكتب الاسم ثم حدّد مكانه.' : 'Enter the label, then choose its position.')
    : start
      ? (ar ? 'حدّد نقطة النهاية.' : 'Choose the end point.')
      : (ar ? 'حدّد نقطة البداية ثم النهاية على الخريطة.' : 'Choose the start and end points on the map.');

  return (
    <fieldset disabled={saving} className="min-w-0 space-y-3" data-testid="dining-drawing-editor">
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={ar ? 'أدوات الرسم' : 'Drawing tools'}>
        {tools.map(({ kind: tool, icon: Icon, ar: titleAr, en }) => (
          <button key={tool} type="button" aria-pressed={kind === tool} data-testid={`drawing-tool-${tool}`}
            onClick={() => { setKind(tool); setStart(null); }}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-ui-border px-2.5 text-xs font-semibold text-ui-text aria-pressed:border-ui-primary aria-pressed:bg-ui-primary-soft aria-pressed:text-ui-primary">
            <Icon size={15} aria-hidden="true" />{ar ? titleAr : en}
          </button>
        ))}
        <Button type="button" size="sm" variant="outline" disabled={!history.length && !start}
          onClick={() => {
            if (start) { setStart(null); return; }
            setElements(history[history.length - 1]);
            setHistory(history.slice(0, -1));
          }}>
          <Undo2 size={15} aria-hidden="true" />{ar ? 'تراجع' : 'Undo'}
        </Button>
      </div>

      {kind === 'label' && (
        <label className="grid max-w-sm gap-1 text-sm font-semibold text-ui-muted">
          {ar ? 'النص على الخريطة' : 'Map label'}
          <input type="text" maxLength={40} value={label} onChange={event => setLabel(event.target.value)}
            placeholder={ar ? 'مثال: المدخل' : 'e.g. Entrance'}
            className="rounded-lg border border-ui-border bg-ui-surface-raised px-3 py-2 text-ui-text" />
        </label>
      )}

      <p id="floor-drawing-instructions" className="text-sm text-ui-muted" aria-live="polite">
        {atLimit ? (ar ? 'وصلت إلى ١٥٠ عنصرًا. احذف عنصرًا لإضافة آخر.' : 'The map has 150 elements. Delete one before adding another.') : instructions}
      </p>

      <DiningMap tables={tables} background={background} drawing={preview} drawingControl={
        <button className="floor-drawing-input" type="button" data-testid="floor-drawing-surface"
          aria-label={ar ? 'سطح الرسم. استخدم الأسهم للتحريك ومفتاح الإدخال للتثبيت.' : 'Drawing surface. Move with arrow keys and place with Enter.'}
          aria-describedby="floor-drawing-instructions"
          onPointerMove={event => {
            if (!start || event.pointerType === 'touch') return;
            const bounds = event.currentTarget.getBoundingClientRect();
            setCursor(gridPoint(event.clientX - bounds.left, event.clientY - bounds.top));
          }}
          onClick={event => {
            const bounds = event.currentTarget.getBoundingClientRect();
            const point = event.detail === 0 ? (cursor ?? { x: 20, y: 20 }) : gridPoint(event.clientX - bounds.left, event.clientY - bounds.top);
            setCursor(point);
            place(point);
          }}
          onKeyDown={event => {
            const moves: Record<string, [number, number]> = {
              ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10],
            };
            const move = moves[event.key];
            if (!move) return;
            event.preventDefault();
            const base = cursor ?? { x: 20, y: 20 };
            const point = gridPoint(Math.min(event.currentTarget.clientWidth - 10, base.x + move[0]),
              Math.min(event.currentTarget.clientHeight - 10, base.y + move[1]));
            setCursor(point);
          }}>
          {cursor && <span className="floor-drawing-cursor" style={{ left: cursor.x, top: cursor.y }} aria-hidden="true" />}
        </button>
      } />

      {!!elements.length && <details className="rounded-lg border border-ui-border px-3 py-2">
        <summary className="cursor-pointer text-sm font-semibold">{ar ? 'عناصر الرسم' : 'Drawing elements'} ({elements.length})</summary>
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {elements.map((element, index) => {
            const tool = tools.find(item => item.kind === element.kind);
            const title = element.text || (ar ? tool?.ar : tool?.en);
            return (
              <li key={index} className="inline-flex items-center gap-1 rounded-lg border border-ui-border ps-2 text-xs text-ui-text">
                {title} <span className="text-ui-muted">{index + 1}</span>
                <button type="button" className="px-1.5 py-2 text-ui-muted hover:text-ui-danger"
                  aria-label={ar ? `حذف ${title} ${index + 1}` : `Remove ${title} ${index + 1}`}
                  onClick={() => change(elements.filter((_, itemIndex) => itemIndex !== index))}>
                  <X size={14} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      </details>}

      <Button type="button" data-testid="floor-drawing-save" disabled={saving || elements === initial || !!start}
        onClick={() => onSave(elements)}>
        {saving ? (ar ? 'جارٍ الحفظ…' : 'Saving…') : (ar ? 'حفظ الرسم' : 'Save drawing')}
      </Button>
    </fieldset>
  );
}
