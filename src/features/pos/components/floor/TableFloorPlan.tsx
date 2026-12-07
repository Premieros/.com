import { Grid3x3, MapPin, Pencil, PencilRuler, Plus, Trash2 } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { Card } from '@/components/PageHeader';
import { Button } from '@/components/Button';
import type { DiningArea, DiningTable, FloorDrawingElement, Order } from '@/lib/types';
import { DiningMap } from './DiningMap';

interface TableFloorPlanProps {
  areas: DiningArea[];
  tables: DiningTable[];
  currency?: string;
  ordersByTable: Record<string, Order[]>;
  canManage: boolean;
  onSelectTable: (table: DiningTable) => void;
  onAddArea: () => void;
  onAddTable: (areaId?: string) => void;
  onDesignArea: (area: DiningArea) => void;
  onRenameArea: (area: DiningArea) => void;
  onDeleteArea: (area: DiningArea) => void;
  onEditDefaultAreaCount: (area: DiningArea, currentCount: number) => void;
}

export function TableFloorPlan({
  areas,
  tables,
  currency,
  ordersByTable,
  canManage,
  onSelectTable,
  onAddArea,
  onAddTable,
  onDesignArea,
  onRenameArea,
  onDeleteArea,
  onEditDefaultAreaCount,
}: TableFloorPlanProps) {
  const { t, lang } = useLanguage();
  const isAr = lang === 'ar';

  const renderCanvas = (tablesInArea: DiningTable[], drawing?: FloorDrawingElement[], area?: DiningArea) =>
    <DiningMap tables={tablesInArea} background={area?.floor_background ? { areaId: area.id, photo: area.floor_background } : null} drawing={drawing} currency={currency} ordersByTable={ordersByTable} onSelect={onSelectTable} />;

  if (areas.length === 0 && tables.length === 0) {
    return (
      <Card className="p-16 text-center text-ui-subtle">
        <Grid3x3 className="w-16 h-16 mx-auto mb-4 opacity-30" />
        <p className="text-lg font-medium">{isAr ? 'لا توجد مناطق أو طاولات بعد' : 'No areas or tables yet'}</p>
        {canManage && (
          <Button className="mt-4" onClick={onAddArea}>
            <Plus className="w-4 h-4" /> {t('addArea')}
          </Button>
        )}
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      {areas.map((area) => {
        const areaTables = tables.filter((tb) => tb.area_id === area.id);
        return (
          <Card key={area.id} className="p-4" data-testid={`dining-area-${area.id}`}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-bold text-ui-text flex items-center gap-2">
                <MapPin className="w-4 h-4 text-ui-accent" />
                {area.name}
                <span className="text-xs font-normal text-ui-subtle">{areaTables.length} {isAr ? 'طاولة' : 'tables'} · {areaTables.reduce((sum, table) => sum + table.capacity, 0)} {isAr ? 'مقعد' : 'seats'}</span>
              </h3>
              {canManage && (
                <div className="flex shrink-0 items-center gap-1">
                  <button type="button" data-testid={`design-dining-area-${area.id}`} onClick={() => onDesignArea(area)}
                    className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-ui-border px-2 text-xs font-semibold text-ui-text hover:bg-ui-page-alt"
                    aria-label={isAr ? `رسم الصالة ${area.name}` : `Draw dining area ${area.name}`}>
                    <PencilRuler className="h-4 w-4" aria-hidden="true" />
                    <span className="hidden sm:inline">{isAr ? 'رسم الصالة' : 'Draw area'}</span>
                  </button>
                  {!area.is_default && (
                    <>
                      <button onClick={() => onAddTable(area.id)} className="p-1.5 rounded-lg text-ui-subtle hover:text-ui-accent hover:bg-ui-page-alt" title={t('addTable')}>
                        <Plus className="w-4 h-4" />
                      </button>
                      <button type="button" onClick={() => onRenameArea(area)} className="p-1.5 rounded-lg text-ui-subtle hover:text-ui-accent hover:bg-ui-page-alt" aria-label={isAr ? `تعديل منطقة ${area.name}` : `Rename area ${area.name}`} title={isAr ? 'تعديل اسم المنطقة' : 'Rename area'}>
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button type="button" onClick={() => onDeleteArea(area)} className="p-1.5 rounded-lg text-ui-subtle hover:text-ui-danger hover:bg-ui-danger/10" aria-label={isAr ? `حذف منطقة ${area.name}` : `Delete area ${area.name}`} title={isAr ? 'حذف المنطقة' : 'Delete area'}>
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </>
                  )}
                  {area.is_default && (
                    <>
                      <span data-testid="default-dining-area-fixed" className="rounded-full border border-ui-border bg-ui-page-alt px-2 py-1 text-[10px] font-black text-ui-muted">
                        {isAr ? `أساسية · ${areaTables.length} طاولة` : `Main · ${areaTables.length} tables`}
                      </span>
                      <button
                        type="button"
                        data-testid="main-area-table-count-edit"
                        onClick={() => onEditDefaultAreaCount(area, areaTables.length)}
                        className="p-1.5 rounded-lg text-ui-subtle hover:text-ui-accent hover:bg-ui-page-alt"
                        title={isAr ? 'تعديل عدد طاولات المنطقة الأساسية' : 'Edit Main Area table count'}
                        aria-label={isAr ? 'تعديل عدد طاولات المنطقة الأساسية' : 'Edit Main Area table count'}
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
            {areaTables.length || area.floor_drawing?.length || area.floor_background ? renderCanvas(areaTables, area.floor_drawing, area) : (
              <div className="rounded-xl border border-dashed border-ui-border bg-ui-page-alt p-6 text-center" data-testid="dining-area-empty">
                <p className="mb-3 text-xs font-bold text-ui-muted">{isAr ? 'المنطقة أنشئت بنجاح، لكن لا توجد طاولات فيها بعد.' : 'Area created. No tables have been added yet.'}</p>
                {canManage && !area.is_default && (
                  <Button variant="outline" size="sm" onClick={() => onAddTable(area.id)}>
                    <Plus className="h-4 w-4" /> {t('addTable')}
                  </Button>
                )}
              </div>
            )}
          </Card>
        );
      })}
      {(() => {
        const loose = tables.filter((tb) => !tb.area_id || !areas.some(area => area.id === tb.area_id));
        if (loose.length === 0) return null;
        return (
          <Card key="loose" className="p-4">
            <h3 className="text-sm font-bold text-ui-text mb-3 flex items-center gap-2">
              <MapPin className="w-4 h-4 text-ui-subtle" />
              {isAr ? 'طاولات أخرى' : 'Other tables'}
            </h3>
            {renderCanvas(loose)}
          </Card>
        );
      })()}
    </div>
  );
}
