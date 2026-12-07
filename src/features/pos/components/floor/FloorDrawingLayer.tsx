import type { FloorDrawingElement } from '@/lib/types';

export function FloorDrawingLayer({ elements }: { elements: FloorDrawingElement[] }) {
  return (
    <svg data-testid="floor-drawing-layer" className="floor-drawing-layer" aria-hidden="true">
      {elements.map(({ kind, x1, y1, x2, y2, text }, index) => {
        const key = `${kind}-${index}`;
        if (kind === 'label') {
          return <text key={key} className="floor-drawing-label" x={x1} y={y1}
            dominantBaseline="middle" textAnchor="middle">{text}</text>;
        }
        if (kind === 'wall' || kind === 'door') {
          return <line key={key} className={`floor-drawing-${kind}`} x1={x1} y1={y1} x2={x2} y2={y2} />;
        }
        return <rect key={key} className={`floor-drawing-${kind}`} x={Math.min(x1, x2)}
          y={Math.min(y1, y2)} width={Math.abs(x2 - x1)} height={Math.abs(y2 - y1)} rx={kind === 'aisle' ? 4 : 0} />;
      })}
    </svg>
  );
}
