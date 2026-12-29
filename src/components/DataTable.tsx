import { Suspense, type ChangeEvent, type ReactNode, isValidElement, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DeferredDesktopTable, OptionalDesktopTableBoundary } from './design/OptionalDesktopTable';
import { useDesktopPresentation } from './design/useDesktopPresentation';
import { LayoutGrid, Rows3, Table2, X } from 'lucide-react';
import { downloadTemplate, exportToExcel } from '@/lib/excel';
import { useTableViewport } from './useTableViewport';
import { BranchBadge } from './BranchBadge';
import { Skeleton } from './Skeleton';
import { anchorWorkspacePanel } from './WorkspaceToolbar';
import { useBranchScope } from '@/lib/branchScope';

export interface Column<T> {
  key: string;
  header: string;
  render?: (row: T) => ReactNode;
  className?: string;
  filterable?: boolean;
  filterValue?: (row: T) => unknown;
  exportValue?: (row: T) => unknown;
  hiddenByDefault?: boolean;
  /** Keep this column in the compact phone card summary. */
  mobilePriority?: boolean;
}

/** Render-only contract. Existing DataTable owns data scope, filters, ordering,
 * selection, density, exports, visibility, mobile cards and visible totals.
 * A pilot renderer must not apply a second data filter or pagination. */
export interface DesktopTablePresentation<T extends { id?: string }> {
  rows: T[];
  columns: Column<T>[];
  totals: Array<{ key: string; label: string; sum: number; format: (total: number) => ReactNode }>;
  showCheckbox: boolean;
  allSelected: boolean;
  selectedIds?: Set<string>;
  toggleAll: () => void;
  toggleRow: (id: string) => void;
  renderCell: (row: T, column: Column<T>) => ReactNode;
  renderFilter: (column: Column<T>) => ReactNode;
  onRowClick?: (row: T) => void;
  fitColumns: boolean;
  density: 'comfortable' | 'compact';
  isRtl: boolean;
  emptyMessage: string;
}

interface DataTableProps<T extends { id?: string }> {
  columns: Column<T>[];
  data: T[];
  loading?: boolean;
  error?: ReactNode | null;
  emptyMessage?: string;
  onRowClick?: (row: T) => void;
  selectedIds?: Set<string>;
  onSelectionChange?: (ids: Set<string>) => void;
  showCheckbox?: boolean;
  tableId?: string;
  enableColumnFilters?: boolean;
  enableColumnVisibility?: boolean;
  enableExport?: boolean;
  enableTemplate?: boolean;
  exportFilename?: string;
  /** Optional authoritative full-row provider used only for export. */
  exportDataProvider?: () => Promise<T[]> | T[];
  templateFilename?: string;
  onImportFile?: (file: File) => void | Promise<void>;
  importAccept?: string;
  /** Explicit numeric totals for visible branch-scoped and filtered rows. */
  columnTotals?: Array<{
    key: string;
    label: string;
    value: (row: T) => number;
    format: (total: number) => ReactNode;
  }>;
  /** Set false for embedded detail tables. */
  internalScroll?: boolean;
  fitColumns?: boolean;
  /** Explicitly opt in for one audited page; no global change to other tables. */
  renderDesktopTable?: (presentation: DesktopTablePresentation<T>) => ReactNode;
}

type ColumnFilterState = {
  query: string;
  selectedValues: string[] | null;
};

type SortState = {
  key: string;
  direction: 'asc' | 'desc';
} | null;

function textFromUnknown(value: unknown): string {
  if (value == null || typeof value === 'boolean') return value === true ? 'true' : value === false ? 'false' : '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return String(value);
  if (Array.isArray(value)) return value.map(textFromUnknown).filter(Boolean).join(' ');
  if (isValidElement(value)) {
    const props = value.props as Record<string, unknown>;
    const candidates = [props.children, props.label, props.name, props.title, props.value];
    return candidates.map(textFromUnknown).filter(Boolean).join(' ');
  }
  if (typeof value === 'object') {
    return Object.values(value as Record<string, unknown>)
      .filter((v) => v == null || ['string', 'number', 'bigint', 'boolean'].includes(typeof v))
      .map(textFromUnknown)
      .filter(Boolean)
      .join(' ');
  }
  return String(value);
}

function normalizeFilterText(value: unknown): string {
  return textFromUnknown(value).trim().toLocaleLowerCase();
}

function filterValueForRow<T>(row: T, column: Column<T>): string {
  const explicit = column.filterValue?.(row);
  const direct = (row as Record<string, unknown>)[column.key];
  const rendered = column.render?.(row);
  return textFromUnknown(explicit ?? direct ?? rendered).trim();
}

export function DataTable<T extends { id?: string }>({
  columns: inputColumns,
  data: inputData,
  loading,
  error,
  emptyMessage,
  onRowClick,
  selectedIds,
  onSelectionChange,
  showCheckbox,
  tableId,
  enableColumnFilters = true,
  enableColumnVisibility = true,
  enableExport = false,
  enableTemplate = false,
  exportFilename,
  exportDataProvider,
  templateFilename,
  onImportFile,
  importAccept = '.xlsx,.xls,.csv',
  columnTotals,
  internalScroll = true,
  fitColumns = false,
  renderDesktopTable,
}: DataTableProps<T>) {
  const desktopPresentationVisible = useDesktopPresentation(!!renderDesktopTable);
  const branchScope = useBranchScope();
  const isRtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
  const branchNameById = useMemo(
    () => new Map(branchScope.branches.map((branch) => [
      branch.id,
      isRtl ? branch.name : (branch.name_en || branch.name),
    ])),
    [branchScope.branches, isRtl],
  );
  const hasBranchRows = useMemo(
    () => inputData.some((row) => typeof (row as Record<string, unknown>).branch_id === 'string'),
    [inputData],
  );
  const hasExplicitBranchColumn = inputColumns.some((column) =>
    ['branch', 'branch_id', 'branch_name', '__branch'].includes(column.key.toLowerCase()),
  );
  const columns = useMemo<Column<T>[]>(() => {
    if (!hasBranchRows || hasExplicitBranchColumn || branchScope.branches.length <= 1) return inputColumns;
    const branchColumn: Column<T> = {
      key: '__branch',
      header: isRtl ? 'الفرع' : 'Branch',
      render: (row) => {
        const branchId = (row as Record<string, unknown>).branch_id;
        const label = typeof branchId === 'string' ? branchNameById.get(branchId) : null;
        return <BranchBadge name={label || (typeof branchId === 'string' ? branchId : null)} />;
      },
      filterValue: (row) => {
        const branchId = (row as Record<string, unknown>).branch_id;
        return typeof branchId === 'string' ? (branchNameById.get(branchId) || branchId) : '';
      },
      exportValue: (row) => {
        const branchId = (row as Record<string, unknown>).branch_id;
        return typeof branchId === 'string' ? (branchNameById.get(branchId) || branchId) : '';
      },
    };
    return [branchColumn, ...inputColumns];
  }, [branchNameById, branchScope.branches.length, hasBranchRows, hasExplicitBranchColumn, inputColumns, isRtl]);

  const selectedBranchCount = branchScope.selectedBranchIds.length;
  const selectedBranchSet = branchScope.selectedBranchSet;
  const data = useMemo(() => {
    if (!hasBranchRows || selectedBranchCount === 0) return inputData;
    return inputData.filter((row) => {
      const branchId = (row as Record<string, unknown>).branch_id;
      return typeof branchId !== 'string' || selectedBranchSet.has(branchId);
    });
  }, [hasBranchRows, inputData, selectedBranchCount, selectedBranchSet]);

  const storageKey = tableId ? `datatable:${tableId}:hidden-columns` : null;
  const [filters, setFilters] = useState<Record<string, ColumnFilterState>>({});
  const [filterSearches, setFilterSearches] = useState<Record<string, string>>({});
  const [sortState, setSortState] = useState<SortState>(null);
  const [openFilterKey, setOpenFilterKey] = useState<string | null>(null);
  const [filterAnchor, setFilterAnchor] = useState<HTMLButtonElement | null>(null);
  const filterMenuRef = useRef<HTMLDivElement>(null);
  const [filterPosition, setFilterPosition] = useState<{left: number; top?: number; bottom?: number; width: number; maxHeight: number} | null>(null);
  // Desktop filter popovers are anchored to the header, not the table corner.
  // Render outside the scrolling rows to avoid sticky-header/overflow clipping.
  useLayoutEffect(() => {
    if (!openFilterKey || !filterAnchor) return;
    if (loading || error) { setOpenFilterKey(null); setFilterAnchor(null); return; }
    const anchor = filterAnchor;
    const close = (restoreFocus = false) => {
      setOpenFilterKey(null);
      setFilterAnchor(null);
      if (restoreFocus && anchor.isConnected) anchor.focus({preventScroll:true});
    };
    const reposition = () => {
      if (!anchor.isConnected || window.innerWidth < 640) { close(); return; }
      const button = anchor.getBoundingClientRect();
      const header = (anchor.closest('th') ?? anchor).getBoundingClientRect();
      // If the header leaves the visible pane, don't keep a disconnected menu.
      const scroller = anchor.closest('[data-testid="data-table-scroll"]')?.getBoundingClientRect();
      if (button.bottom < 0 || button.top > window.innerHeight || button.right < 0 || button.left > window.innerWidth
          || (scroller && (button.right < scroller.left || button.left > scroller.right || button.bottom < scroller.top || button.top > scroller.bottom))) {
        close(); return;
      }
      const margin = 8, gap = 5;
      const width = Math.min(288, window.innerWidth - margin * 2);
      // Use the visible portion of the header, and respect the current RTL/LTR direction.
      const start = isRtl ? Math.min(header.right, scroller?.right ?? window.innerWidth) - width : Math.max(header.left, scroller?.left ?? 0);
      const left = Math.max(margin, Math.min(start, window.innerWidth - width - margin));
      const below = window.innerHeight - header.bottom - margin - gap;
      const above = header.top - margin - gap;
      // Prefer below when it has usable room, avoiding the search and
      // toolbar immediately above the header. Flip only when necessary.
      const opensAbove = below < 180 && above > below;
      const maxHeight = Math.max(80, Math.min(560, opensAbove ? above : below));
      const next: {left: number; width: number; maxHeight: number; top?: number; bottom?: number} = {left,width,maxHeight,...(opensAbove ? {bottom:window.innerHeight-header.top+gap} : {top:header.bottom+gap})};
      setFilterPosition(current => current && current.left===next.left && current.width===next.width && current.maxHeight===next.maxHeight
        && current.top===next.top && current.bottom===next.bottom ? current : next);
    };
    const onOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !anchor.contains(event.target) && !filterMenuRef.current?.contains(event.target)) close();
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); }
    };
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && filterMenuRef.current?.contains(event.target)) return;
      reposition();
    };
    reposition();
    const focusFrame = requestAnimationFrame(() => filterMenuRef.current?.querySelector<HTMLElement>('button')?.focus({preventScroll:true}));
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(reposition);
    observer?.observe(anchor.closest('th') ?? anchor);
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onEscape, true);
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      cancelAnimationFrame(focusFrame);
      observer?.disconnect();
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onEscape, true);
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [filterAnchor, openFilterKey, isRtl, loading, error]);

  const [displayMode, setDisplayMode] = useState<'table' | 'cards'>('table');
  const [density, setDensity] = useState<'comfortable' | 'compact'>('comfortable');
  const importRef = useRef<HTMLInputElement>(null);
  const columnsDisclosure = useRef<HTMLDetailsElement>(null);
  // The column chooser stays accessible when table tools own a scroll row.
  // Only reviewed registers opt in; ordinary tables keep the existing behavior.
  useLayoutEffect(() => {
    const details = columnsDisclosure.current;
    const trigger = details?.querySelector('summary');
    if (!details || !trigger || !details.closest('[data-premier-single-row-tools="true"]') ||
      details.closest('[data-testid="journal-expanded-table"]')) return;
    const reposition = () => {
      if (!details.open) return;
      if (!anchorWorkspacePanel(details, trigger, 280)) details.open = false;
    };
    const dismiss = (event: PointerEvent) => {
      if (details.open && event.target instanceof Node && !details.contains(event.target)) details.open = false;
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !details.open || !(event.target instanceof Node) || !details.contains(event.target)) return;
      event.preventDefault(); event.stopPropagation(); details.open = false;
      trigger.focus({preventScroll:true});
    };
    details.addEventListener('toggle', reposition);
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape, true);
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      details.removeEventListener('toggle', reposition);
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape, true);
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [enableColumnVisibility, loading, error]);
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(() => {
    const defaults = new Set(columns.filter((col) => col.hiddenByDefault).map((col) => col.key));
    if (!storageKey || typeof window === 'undefined') return defaults;
    try {
      const saved = JSON.parse(window.localStorage.getItem(storageKey) || '[]') as string[];
      return new Set([...defaults, ...saved]);
    } catch {
      return defaults;
    }
  });

  const labels = isRtl
    ? {
        filter: 'فلتر', columns: 'الأعمدة', clear: 'مسح كل الفلاتر', clearColumn: 'مسح فلتر العمود',
        noData: 'لا توجد بيانات مطابقة', import: 'استيراد', export: 'تصدير', template: 'القالب',
        search: 'بحث', selectAll: 'تحديد الكل', blanks: '(فارغ)', sortAsc: 'فرز تصاعدي',
        sortDesc: 'فرز تنازلي', values: 'القيم', contains: 'يحتوي على', details: 'التفاصيل',
        tableMode: 'جدول', cardsMode: 'بطاقات', compact: 'مضغوط', comfortable: 'مريح',
        filterByColumn: 'فلترة حسب العمود', chooseColumn: 'اختر عمودًا', filtered: 'مُفلتر',
        openRecord: 'فتح السجل', moreFields: 'حقول إضافية',
      }
    : {
        filter: 'Filter', columns: 'Columns', clear: 'Clear all filters', clearColumn: 'Clear column filter',
        noData: 'No matching data', import: 'Import', export: 'Export', template: 'Template',
        search: 'Search', selectAll: 'Select all', blanks: '(Blanks)', sortAsc: 'Sort ascending',
        sortDesc: 'Sort descending', values: 'Values', contains: 'Contains', details: 'Details',
        tableMode: 'Table', cardsMode: 'Cards', compact: 'Compact', comfortable: 'Comfortable',
        filterByColumn: 'Filter by column', chooseColumn: 'Choose a column', filtered: 'Filtered',
        openRecord: 'Open record', moreFields: 'More fields',
      };

  const visibleColumns = useMemo(
    () => columns.filter((col) => !hiddenColumns.has(col.key)),
    [columns, hiddenColumns],
  );

  const uniqueValuesByColumn = useMemo(() => {
    const result: Record<string, string[]> = {};
    columns.forEach((column) => {
      if (column.filterable === false || column.key === 'actions') return;
      const values = new Set<string>();
      data.forEach((row) => values.add(filterValueForRow(row, column)));
      result[column.key] = [...values].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
    });
    return result;
  }, [columns, data]);

  const filteredData = useMemo(() => {
    if (!enableColumnFilters) return data;
    const activeFilters = Object.entries(filters).filter(([, state]) => state.query.trim() || state.selectedValues !== null);
    if (activeFilters.length === 0) return data;

    return data.filter((row) => activeFilters.every(([key, state]) => {
      const column = columns.find((col) => col.key === key);
      if (!column || column.filterable === false || column.key === 'actions') return true;
      const value = filterValueForRow(row, column);
      const normalizedValue = normalizeFilterText(value);
      const matchesQuery = !state.query.trim() || normalizedValue.includes(normalizeFilterText(state.query));
      const matchesSelected = state.selectedValues === null || state.selectedValues.includes(value);
      return matchesQuery && matchesSelected;
    }));
  }, [columns, data, enableColumnFilters, filters]);

  const displayData = useMemo(() => {
    if (!sortState) return filteredData;
    const column = columns.find((col) => col.key === sortState.key);
    if (!column) return filteredData;
    return [...filteredData].sort((a, b) => {
      const left = filterValueForRow(a, column);
      const right = filterValueForRow(b, column);
      const comparison = left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' });
      return sortState.direction === 'asc' ? comparison : -comparison;
    });
  }, [columns, filteredData, sortState]);

  const tableViewportRef = useTableViewport(internalScroll && !loading && !error);
  const visibleTotals = useMemo(() => (columnTotals ?? [])
    .filter((total) => visibleColumns.some((column) => column.key === total.key))
    .map((total) => {
      const sum = displayData.reduce((acc, row) => {
        const value = total.value(row);
        return Number.isFinite(value) ? acc + value : acc;
      }, 0);
      return { ...total, sum };
    }), [columnTotals, displayData, visibleColumns]);

  const exportColumns = useMemo(
    () => visibleColumns.filter((col) => col.key !== 'actions'),
    [visibleColumns],
  );

  const applyCurrentViewToRows = (source: T[]): T[] => {
    let next = hasBranchRows
      ? source.filter((row) => {
          const branchId = (row as Record<string, unknown>).branch_id;
          return typeof branchId !== 'string' || branchScope.selectedBranchSet.has(branchId);
        })
      : source;
    if (enableColumnFilters) {
      const activeFilters = Object.entries(filters).filter(([, state]) => state.query.trim() || state.selectedValues !== null);
      if (activeFilters.length > 0) {
        next = next.filter((row) => activeFilters.every(([key, state]) => {
          const column = columns.find((col) => col.key === key);
          if (!column || column.filterable === false || column.key === 'actions') return true;
          const value = filterValueForRow(row, column);
          const normalizedValue = normalizeFilterText(value);
          const matchesQuery = !state.query.trim() || normalizedValue.includes(normalizeFilterText(state.query));
          const matchesSelected = state.selectedValues === null || state.selectedValues.includes(value);
          return matchesQuery && matchesSelected;
        }));
      }
    }
    if (sortState) {
      const column = columns.find((col) => col.key === sortState.key);
      if (column) {
        next = [...next].sort((a, b) => {
          const left = filterValueForRow(a, column);
          const right = filterValueForRow(b, column);
          const comparison = left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' });
          return sortState.direction === 'asc' ? comparison : -comparison;
        });
      }
    }
    return next;
  };

  const buildExportRows = (source: T[] = displayData) => source.map((row) => {
    const out: Record<string, unknown> = {};
    exportColumns.forEach((col) => {
      const explicit = col.exportValue?.(row) ?? col.filterValue?.(row);
      const direct = (row as Record<string, unknown>)[col.key];
      const rendered = col.render?.(row);
      const raw = explicit ?? direct ?? rendered;
      out[col.header] = typeof raw === 'number' || typeof raw === 'boolean' ? raw : textFromUnknown(raw);
    });
    return out;
  });

  const handleExport = async () => {
    const fallback = tableId || 'table-export';
    const source = exportDataProvider
      ? applyCurrentViewToRows(await exportDataProvider())
      : displayData;
    await exportToExcel(buildExportRows(source), exportFilename || fallback);
  };

  const handleTemplate = async () => {
    const fallback = tableId || 'table-template';
    await downloadTemplate(exportColumns.map((col) => col.header), templateFilename || `${fallback}-template`);
  };

  const handleImport = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file || !onImportFile) return;
    try {
      await onImportFile(file);
    } finally {
      event.target.value = '';
    }
  };

  const updateHiddenColumns = (next: Set<string>) => {
    setHiddenColumns(next);
    if (storageKey && typeof window !== 'undefined') {
      window.localStorage.setItem(storageKey, JSON.stringify([...next]));
    }
  };

  const setColumnQuery = (key: string, query: string) => {
    setFilters((prev) => ({
      ...prev,
      [key]: { query, selectedValues: prev[key]?.selectedValues ?? null },
    }));
  };

  const toggleColumnValue = (key: string, value: string, allValues: string[]) => {
    setFilters((prev) => {
      const current = prev[key] ?? { query: '', selectedValues: null };
      const selected = current.selectedValues === null ? [...allValues] : [...current.selectedValues];
      const nextSelected = selected.includes(value) ? selected.filter((item) => item !== value) : [...selected, value];
      return {
        ...prev,
        [key]: {
          ...current,
          selectedValues: nextSelected.length === allValues.length ? null : nextSelected,
        },
      };
    });
  };

  const toggleAllColumnValues = (key: string, checked: boolean) => {
    setFilters((prev) => {
      const current = prev[key] ?? { query: '', selectedValues: null };
      return {
        ...prev,
        [key]: { ...current, selectedValues: checked ? null : [] },
      };
    });
  };

  const clearColumnFilter = (key: string) => {
    setFilters((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setFilterSearches((prev) => ({ ...prev, [key]: '' }));
  };

  const isColumnFiltered = (key: string) => {
    const state = filters[key];
    return !!state && (!!state.query.trim() || state.selectedValues !== null);
  };

  // Filter controls render outside the clipped row-scrolling viewport so
  // their selection/sort menu stays usable when headings are sticky.
  const renderFilterMenu = (col: Column<T>) => {
    if (!enableColumnFilters || col.filterable === false || col.key === 'actions') return null;
    const active = isColumnFiltered(col.key);
    return (
      <button
        type="button"
        data-column-filter="true"
        onClick={(event) => {
          event.stopPropagation();
          if (openFilterKey === col.key && filterAnchor === event.currentTarget) {
            setOpenFilterKey(null);
            setFilterAnchor(null);
          } else {
            setFilterAnchor(event.currentTarget);
            setOpenFilterKey(col.key);
          }
        }}
        aria-haspopup="dialog"
        aria-expanded={openFilterKey === col.key}
        aria-label={`${labels.filter}: ${col.header}`}
        title={`${labels.filter}: ${col.header}`}
        className={`flex items-center justify-center rounded-md border p-1 transition-colors ${active ? 'border-ui-primary bg-ui-primary-soft text-ui-primary' : 'border-transparent text-ui-muted hover:border-ui-border hover:bg-ui-surface'}`}
      >
        <svg className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <path fillRule="evenodd" d="M3.25 5.5a.75.75 0 01.75-.75h12a.75.75 0 01.53 1.28l-4.78 4.78v3.94a.75.75 0 01-.42.67l-2 1A.75.75 0 018.25 15v-4.19L3.47 6.03a.75.75 0 01-.22-.53z" clipRule="evenodd" />
        </svg>
      </button>
    );
  };

  const renderOpenFilterPanel = () => {
    const col = columns.find((candidate) => candidate.key === openFilterKey);
    if (!col || col.filterable === false || col.key === 'actions' || hiddenColumns.has(col.key)) return null;
    const allValues = uniqueValuesByColumn[col.key] ?? [];
    const state = filters[col.key] ?? { query: '', selectedValues: null };
    const valueSearch = filterSearches[col.key] ?? '';
    const shownValues = valueSearch.trim()
      ? allValues.filter((value) => normalizeFilterText(value || labels.blanks).includes(normalizeFilterText(valueSearch)))
      : allValues;
    const selectedValues = state.selectedValues;
    const allChecked = selectedValues === null || selectedValues.length === allValues.length;
    const active = isColumnFiltered(col.key);
    const menu = (
        <div ref={filterMenuRef} data-testid="data-table-filter-menu" role={filterAnchor ? 'dialog' : undefined}
          aria-label={`${labels.filter}: ${col.header}`} dir={isRtl ? 'rtl' : 'ltr'}
          style={filterAnchor ? {position:'fixed',...filterPosition,visibility:filterPosition ? 'visible' : 'hidden'} : undefined}
          className={`rounded-xl border border-ui-border bg-ui-surface p-3 text-start normal-case tracking-normal ${filterAnchor ? 'z-[65] overflow-y-auto shadow-xl' : 'mb-3'}`}>

          <div className="mb-2 flex items-center justify-between gap-2 border-b border-ui-border px-1 pb-2">
            <strong className="truncate text-xs font-bold text-ui-text">{labels.filter}: {col.header}</strong>
            <button type="button" onClick={() => {
                setOpenFilterKey(null);
                setFilterAnchor(null);
                filterAnchor?.focus({preventScroll:true});
              }}
              aria-label={isRtl ? 'إغلاق فلتر العمود' : 'Close column filter'}
              className="grid size-11 shrink-0 place-items-center rounded-lg text-xl text-ui-muted hover:bg-ui-page-alt sm:size-8">×</button>
          </div>
          <div className="grid gap-1 border-b border-ui-border pb-2">
            <button
              type="button"
              onClick={() => setSortState({ key: col.key, direction: 'asc' })}
              className={`flex items-center gap-2 rounded-lg px-2.5 py-2 text-sm font-medium hover:bg-ui-page-alt ${sortState?.key === col.key && sortState.direction === 'asc' ? 'text-ui-primary' : 'text-ui-text'}`}
            >
              <span aria-hidden="true">↑</span>{labels.sortAsc}
            </button>
            <button
              type="button"
              onClick={() => setSortState({ key: col.key, direction: 'desc' })}
              className={`flex items-center gap-2 rounded-lg px-2.5 py-2 text-sm font-medium hover:bg-ui-page-alt ${sortState?.key === col.key && sortState.direction === 'desc' ? 'text-ui-primary' : 'text-ui-text'}`}
            >
              <span aria-hidden="true">↓</span>{labels.sortDesc}
            </button>
          </div>

          <div className="grid gap-2 py-2">
            <label className="grid gap-1">
              <span className="text-[11px] font-semibold text-ui-muted">{labels.contains}</span>
              <input
                value={state.query}
                onChange={(event) => setColumnQuery(col.key, event.target.value)}
                placeholder={`${labels.search}…`}
                aria-label={isRtl ? 'بحث نصي داخل العمود' : 'Text filter in column'}
                className="w-full rounded-lg border border-ui-border bg-ui-page px-2.5 py-2 text-sm font-normal text-ui-text outline-none focus:border-ui-primary focus:ring-2 focus:ring-ui-ring/30"
              />
            </label>
            <label className="grid gap-1">
              <span className="text-[11px] font-semibold text-ui-muted">{labels.values}</span>
              <input
                value={valueSearch}
                onChange={(event) => setFilterSearches((prev) => ({ ...prev, [col.key]: event.target.value }))}
                placeholder={`${labels.search}…`}
                aria-label={isRtl ? 'بحث في قائمة القيم' : 'Search value list'}
                className="w-full rounded-lg border border-ui-border bg-ui-page px-2.5 py-2 text-sm font-normal text-ui-text outline-none focus:border-ui-primary focus:ring-2 focus:ring-ui-ring/30"
              />
            </label>
          </div>

          <div className="max-h-52 overflow-y-auto border-y border-ui-border py-1">
            <label className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm font-semibold text-ui-text hover:bg-ui-page-alt">
              <input
                type="checkbox"
                checked={allChecked}
                onChange={(event) => toggleAllColumnValues(col.key, event.target.checked)}
                className="h-4 w-4 rounded border-ui-border-strong text-ui-primary focus:ring-ui-ring"
              />
              <span>{labels.selectAll}</span>
            </label>
            {shownValues.map((value) => (
              <label key={value || '__blank__'} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-ui-text hover:bg-ui-page-alt">
                <input
                  type="checkbox"
                  checked={selectedValues === null || selectedValues.includes(value)}
                  onChange={() => toggleColumnValue(col.key, value, allValues)}
                  className="h-4 w-4 rounded border-ui-border-strong text-ui-primary focus:ring-ui-ring"
                />
                <span className="min-w-0 flex-1 truncate" title={value || labels.blanks}>{value || labels.blanks}</span>
              </label>
            ))}
          </div>

          <div className="pt-2">
            <button
              type="button"
              onClick={() => clearColumnFilter(col.key)}
              disabled={!active}
              className="w-full rounded-lg border border-ui-border px-2.5 py-2 text-sm font-medium text-ui-muted hover:bg-ui-page-alt disabled:cursor-not-allowed disabled:opacity-50"
            >
              {labels.clearColumn}
            </button>
          </div>
        </div>
    );
    // Within a modal, keep its own focus boundary intact.
    return filterAnchor ? createPortal(menu, filterAnchor.closest('[data-testid="modal-panel"]') ?? document.body) : menu;
  };

  if (loading) {
    // Keep column headers and row dimensions on screen during the first
    // authorized fetch. Do not show the previous user's or branch's rows.
    const loadingColumns = columns.filter((col) => !hiddenColumns.has(col.key));
    return (
      <div data-testid="table-loading" data-table-display-mode={displayMode} role="status"
        aria-label={isRtl ? 'جارٍ تحميل بيانات الجدول' : 'Loading table data'}
        aria-busy="true" className="min-w-0" >
        <div data-testid="data-table-mobile-loading" className={displayMode === 'cards' ? 'grid gap-3 sm:grid-cols-2 xl:grid-cols-3' : 'space-y-3 sm:hidden'} aria-hidden="true">
          {Array.from({ length: 5 }, (_, index) => (
            <div key={index} className="h-20 rounded-xl border border-ui-border bg-ui-surface p-4">
              <Skeleton className="mb-3" width="66.666667%" height={12} />
              <Skeleton width="50%" height={12} />
            </div>
          ))}
        </div>
        <div data-testid="data-table-loading-skeleton"
          className={`hidden max-w-full overflow-x-auto rounded-xl border border-ui-border bg-ui-surface ${displayMode === 'table' ? 'sm:block' : ''}`}>
          <table className="w-full min-w-max border-collapse text-start">
            <thead className="bg-ui-page-alt">
              <tr className="border-b border-ui-border">
                {showCheckbox && <th className="w-10 px-4 py-3" aria-label={isRtl ? 'تحديد' : 'Select'} />}
                {loadingColumns.map((column) => (
                  <th key={column.key} className="whitespace-nowrap px-4 py-3 text-start text-xs font-extrabold text-ui-text">
                    {column.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody aria-hidden="true">
              {Array.from({ length: 7 }, (_, index) => (
                <tr key={index} className="h-14 border-b border-ui-border last:border-b-0">
                  {showCheckbox && <td className="px-4 py-3"><Skeleton width={16} height={16} /></td>}
                  {loadingColumns.map((column, colIndex) => (
                    <td key={column.key} className="px-4 py-3">
                      <Skeleton height={12} width={colIndex % 3 === 0 ? 112 : colIndex % 3 === 1 ? 64 : 96} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="sr-only">{isRtl ? 'جارٍ تحميل السجلات' : 'Loading records'}</p>
      </div>
    );
  }

  if (error) {
    return (
      <div data-testid="table-error" className="flex flex-col items-center justify-center py-16 text-ui-muted">
        <div className="w-16 h-16 rounded-full bg-ui-danger-soft flex items-center justify-center mb-3">
          <svg className="w-8 h-8 text-ui-danger" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
          </svg>
        </div>
        <p className="text-sm font-medium text-ui-text">{error}</p>
      </div>
    );
  }

  const allSelected = showCheckbox && selectedIds && displayData.length > 0 && displayData.every((r) => r.id && selectedIds.has(r.id));

  const mobilePriorityColumns = (() => {
    const explicit = visibleColumns.filter((col) => col.mobilePriority);
    const base = explicit.length > 0
      ? explicit
      : visibleColumns.filter((col) => col.key !== 'actions').slice(0, 4);
    const actions = visibleColumns.filter((col) => col.key === 'actions');
    return [...base, ...actions.filter((col) => !base.some((item) => item.key === col.key))];
  })();

  const mobileSecondaryColumns = visibleColumns.filter(
    (col) => !mobilePriorityColumns.some((primary) => primary.key === col.key),
  );

  const toggleAll = () => {
    if (!onSelectionChange || !selectedIds) return;
    if (allSelected) {
      const next = new Set(selectedIds);
      displayData.forEach((row) => row.id && next.delete(row.id));
      onSelectionChange(next);
    } else {
      const next = new Set(selectedIds);
      displayData.forEach((row) => row.id && next.add(row.id));
      onSelectionChange(next);
    }
  };

  const toggleRow = (id: string) => {
    if (!onSelectionChange || !selectedIds) return;
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id); else next.add(id);
    onSelectionChange(next);
  };

  const renderCell = (row: T, col: Column<T>) =>
    col.render ? col.render(row) : (row as Record<string, unknown>)[col.key] as ReactNode;

  const renderOpenRecord = (row: T) => onRowClick && (
    <button
      type="button"
      onClick={() => onRowClick(row)}
      className="mt-2 min-h-11 self-start rounded-lg px-3 text-sm font-semibold text-ui-primary hover:bg-ui-primary-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-ring"
    >
      {labels.openRecord}
    </button>
  );

  const hasActiveFilters = Object.keys(filters).some(isColumnFiltered);
  const filterableColumns = enableColumnFilters ? visibleColumns.filter((col) => col.filterable !== false && col.key !== 'actions') : [];
  const hasDataTools = !!onImportFile || enableExport || enableTemplate;

  const renderLegacyDesktopTable = () => (
        <table className={`w-full text-sm ${fitColumns ? 'table-fixed' : 'min-w-max'}`}>
          <thead className="sticky top-0 z-20 bg-ui-page-alt">
            <tr className="border-b border-ui-border bg-ui-page-alt">
              {showCheckbox && (
                <th className={`sticky top-0 z-20 bg-ui-page-alt ${fitColumns ? 'w-9 px-2 py-2' : 'w-10 px-4 py-3'}`}>
                  <input type="checkbox" checked={!!allSelected} onChange={toggleAll}
                    className="h-4 w-4 rounded border-ui-border-strong text-ui-primary focus:ring-ui-ring" />
                </th>
              )}
              {visibleColumns.map((col, index) => (
                <th
                  key={col.key}
                  className={`sticky top-0 z-20 bg-ui-page-alt text-start text-xs font-extrabold uppercase tracking-wide text-ui-text ${fitColumns ? 'whitespace-normal px-2 py-2' : 'whitespace-nowrap px-4 py-3'} ${index === 0 && !showCheckbox ? 'start-0 z-30' : ''} ${col.className || ''}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span>{col.header}</span>
                    {renderFilterMenu(col)}
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-ui-border">
            {displayData.length === 0 ? (
              <tr>
                <td colSpan={visibleColumns.length + (showCheckbox ? 1 : 0)}>
                  <div data-testid="table-empty" className="flex flex-col items-center justify-center py-12 text-ui-muted">
                    <p className="text-sm font-medium text-ui-text">{hasActiveFilters ? labels.noData : (emptyMessage || 'No data')}</p>
                  </div>
                </td>
              </tr>
            ) : displayData.map((row, i) => (
              <tr
                key={row.id || i}
                tabIndex={onRowClick ? 0 : undefined}
                aria-keyshortcuts={onRowClick ? 'Enter Space' : undefined}
                onKeyDown={onRowClick ? (event) => {
                  if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
                  event.preventDefault();
                  if (!event.repeat) onRowClick(row);
                } : undefined}
                onClick={(e) => {
                  if (e.target instanceof Element && e.target.closest('button, a, input, select, textarea, summary, [role="button"]')) return;
                  onRowClick?.(row);
                }}
                className={`hover:bg-ui-page-alt/60 transition-colors duration-150 ${onRowClick ? 'cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ui-ring' : ''} ${selectedIds?.has(row.id || '') ? 'bg-ui-primary-soft/50' : ''}`}
              >
                {showCheckbox && (
                  <td className={fitColumns ? 'px-2 py-2' : 'px-4 py-3'} onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={!!(row.id && selectedIds?.has(row.id))}
                      onChange={() => row.id && toggleRow(row.id)}
                      className="h-4 w-4 rounded border-ui-border-strong text-ui-primary focus:ring-ui-ring" />
                  </td>
                )}
                {visibleColumns.map((col, index) => (
                  <td key={col.key} className={`font-medium text-ui-text ${fitColumns ? `break-words px-2 ${density === 'compact' ? 'py-1.5 text-xs' : 'py-2'}` : `px-4 ${density === 'compact' ? 'py-2 text-xs' : 'py-3'}`} ${index === 0 && !showCheckbox ? 'sticky start-0 z-[1] bg-ui-surface' : ''} ${col.className || ''}`}>
                    {renderCell(row, col)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {visibleTotals.length > 0 && displayData.length > 0 && (
            <tfoot className="sticky bottom-0 z-10 border-t-2 border-ui-border bg-ui-page-alt">
              <tr>
                {showCheckbox && <td />}
                {visibleColumns.map((column, index) => {
                  const total = visibleTotals.find((entry) => entry.key === column.key);
                  return (
                    <td key={column.key} className={`font-bold tabular-nums text-ui-text ${fitColumns ? 'break-words px-2 py-2' : 'whitespace-nowrap px-4 py-2'} ${index === 0 && !showCheckbox ? 'sticky start-0 bg-ui-page-alt' : ''} ${column.className || ''}`}>
                      {index === 0 && !total && (isRtl ? 'إجمالي الصفوف المعروضة' : 'Visible rows total')}
                      {total && <span data-testid={`data-table-total-${total.key}`} aria-label={total.label}>{total.format(total.sum)}</span>}
                    </td>
                  );
                })}
              </tr>
            </tfoot>
          )}
        </table>
  );

  return (
    <div ref={tableViewportRef} data-testid="data-table" data-table-display-mode={displayMode} className="relative min-w-0 max-w-full">
      <div data-testid="data-table-tools-row" className="contents">
      {(hasDataTools || enableColumnVisibility || hasActiveFilters) && (
        <div data-testid="data-table-toolbar" className="mb-3 flex min-w-0 flex-nowrap items-center gap-2 overflow-x-auto overscroll-x-contain pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:flex-wrap sm:justify-end sm:overflow-visible sm:pb-0">
          {onImportFile && (
            <>
              <input ref={importRef} type="file" accept={importAccept} className="hidden" onChange={handleImport} />
              <button
                type="button"
                onClick={() => importRef.current?.click()}
                className="ui-toolbar-action"
              >
                {labels.import}
              </button>
            </>
          )}
          {enableExport && (
            <button
              type="button"
              onClick={handleExport}
              disabled={displayData.length === 0}
              className="ui-toolbar-action"
            >
              {labels.export}
            </button>
          )}
          {enableTemplate && exportColumns.length > 0 && (
            <button
              type="button"
              onClick={handleTemplate}
              className="ui-toolbar-action"
            >
              {labels.template}
            </button>
          )}
          {hasActiveFilters && (
            <div className="flex flex-nowrap items-center gap-1.5 sm:flex-wrap" data-testid="data-table-active-filters">
              {Object.entries(filters)
                .filter(([, state]) => state.query.trim() || state.selectedValues !== null)
                .map(([key, state]) => {
                  const col = columns.find((item) => item.key === key);
                  const detail = state.query.trim()
                    ? state.query.trim()
                    : state.selectedValues !== null
                      ? `${state.selectedValues.length}`
                      : '';
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => clearColumnFilter(key)}
                      title={labels.clearColumn}
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-ui-primary/30 bg-ui-primary-soft px-2.5 text-[11px] font-bold text-ui-primary transition hover:opacity-85"
                    >
                      <span>{col?.header ?? key}{detail ? `: ${detail}` : ''}</span>
                      <X className="h-3 w-3" />
                    </button>
                  );
                })}
              <button
                type="button"
                onClick={() => {
                  setFilters({});
                  setFilterSearches({});
                }}
                className="ui-toolbar-action"
              >
                {labels.clear}
              </button>
            </div>
          )}
          {enableColumnVisibility && (
            <details ref={columnsDisclosure} data-testid="data-table-columns" className="relative">
              <summary className="ui-toolbar-action cursor-pointer list-none !rounded-full">
                {labels.columns}
              </summary>
              <div className="premier-refresh-pop-enter absolute end-0 z-40 mt-2 min-w-52 rounded-[20px] border border-ui-border bg-ui-surface p-2 shadow-ui-xl">
                {columns.map((col) => (
                  <label key={col.key} className="flex cursor-pointer items-center gap-2 rounded-[12px] px-2.5 py-1.5 text-sm text-ui-text hover:bg-ui-page-alt">
                    <input
                      type="checkbox"
                      checked={!hiddenColumns.has(col.key)}
                      onChange={(event) => {
                        const next = new Set(hiddenColumns);
                        if (event.target.checked) next.delete(col.key); else next.add(col.key);
                        updateHiddenColumns(next);
                      }}
                      className="h-4 w-4 rounded border-ui-border-strong text-ui-primary focus:ring-ui-ring"
                    />
                    <span>{col.header}</span>
                  </label>
                ))}
              </div>
            </details>
          )}
          <button
            type="button"
            onClick={() => setDensity((d) => (d === 'comfortable' ? 'compact' : 'comfortable'))}
            aria-pressed={density === 'compact'}
            title={density === 'compact' ? labels.comfortable : labels.compact}
            className="ui-toolbar-action hidden sm:inline-flex !rounded-full"
          >
            <Rows3 className="h-3.5 w-3.5" />
            <span>{density === 'compact' ? labels.compact : labels.comfortable}</span>
          </button>
          <div
            data-testid="data-table-view-toggle"
            className="hidden sm:inline-flex items-center gap-0.5 rounded-full border border-ui-border bg-ui-page-alt p-0.5"
            role="group"
            aria-label={isRtl ? 'طريقة عرض الجدول' : 'Table display mode'}
          >
            <button
              type="button"
              onClick={() => setDisplayMode('table')}
              aria-pressed={displayMode === 'table'}
              title={labels.tableMode}
              className={`grid h-7 w-7 place-items-center rounded-full transition-all ${displayMode === 'table' ? 'bg-ui-text text-ui-surface shadow-ui-sm' : 'text-ui-muted hover:text-ui-text'}`}
            >
              <Table2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setDisplayMode('cards')}
              aria-pressed={displayMode === 'cards'}
              title={labels.cardsMode}
              className={`grid h-7 w-7 place-items-center rounded-full transition-all ${displayMode === 'cards' ? 'bg-ui-primary text-ui-primary-fg shadow-ui-sm' : 'text-ui-muted hover:text-ui-text'}`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {filterableColumns.length > 0 && (
        <label data-testid="data-table-mobile-filters" className="mb-3 grid min-w-0 gap-1.5 rounded-xl border border-ui-border bg-ui-surface p-3 sm:hidden">
          <span className="text-xs font-semibold text-ui-muted">{labels.filterByColumn}</span>
          <select
            className="min-h-11 w-full min-w-0 rounded-lg border border-ui-border bg-ui-page px-2.5 text-sm text-ui-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-ring"
            value={filterableColumns.some((col) => col.key === openFilterKey) ? openFilterKey ?? '' : ''}
            onChange={(event) => { setFilterAnchor(null); setOpenFilterKey(event.target.value || null); }}
          >
            <option value="">{labels.chooseColumn}</option>
            {filterableColumns.map((col) => (
              <option key={col.key} value={col.key}>
                {col.header}{isColumnFiltered(col.key) ? ` · ${labels.filtered}` : ''}
              </option>
            ))}
          </select>
        </label>
      )}

      </div>
      {renderOpenFilterPanel()}

      <div data-table-mobile-cards="" className="space-y-3 sm:hidden">
        {showCheckbox && displayData.length > 0 && (
          <div className="flex items-center rounded-xl border border-ui-border bg-ui-surface px-3 py-2 shadow-ui-sm">
            <input
              type="checkbox"
              aria-label="Select all rows"
              checked={!!allSelected}
              onChange={toggleAll}
              className="h-5 w-5 rounded border-ui-border-strong text-ui-primary focus:ring-ui-ring"
            />
          </div>
        )}

        {/* Phone cards are part of the page, not a nested vertical scroller.
            The desktop row viewport below retains its existing height contract. */}
        <div data-testid="data-table-mobile-rows" className="space-y-3">
        {displayData.length === 0 ? (
          <div data-testid="table-empty" className="flex flex-col items-center justify-center py-12 text-ui-muted">
            <p className="text-sm font-medium text-ui-text">{hasActiveFilters ? labels.noData : (emptyMessage || 'No data')}</p>
          </div>
        ) : displayData.map((row, i) => (
          <div
            key={row.id || i}
            onClick={(e) => {
              if (e.target instanceof Element && e.target.closest('button, a, input, select, textarea, summary, [role="button"]')) return;
              onRowClick?.(row);
            }}
            className={`min-w-0 overflow-hidden rounded-xl border border-ui-border bg-ui-surface p-3 shadow-ui-sm transition-colors ${onRowClick ? 'cursor-pointer active:bg-ui-page-alt' : ''} ${selectedIds?.has(row.id || '') ? 'border-ui-primary bg-ui-primary-soft/30' : ''}`}
          >
            {showCheckbox && (
              <div className="mb-2 flex items-center" onClick={(e) => e.stopPropagation()}>
                <input
                  type="checkbox"
                  aria-label="Select row"
                  checked={!!(row.id && selectedIds?.has(row.id))}
                  onChange={() => row.id && toggleRow(row.id)}
                  className="h-5 w-5 rounded border-ui-border-strong text-ui-primary focus:ring-ui-ring"
                />
              </div>
            )}

            <dl className="divide-y divide-ui-border">
              {mobilePriorityColumns.map((col) => (
                <div
                  key={col.key}
                  className="grid min-w-0 grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] items-start gap-3 py-2 first:pt-0 last:pb-0"
                >
                  <dt className="min-w-0 break-words text-xs font-semibold text-ui-muted">{col.header}</dt>
                  <dd className="min-w-0 break-words text-sm font-medium leading-6 text-ui-text [&>*]:max-w-full">
                    {renderCell(row, col)}
                  </dd>
                </div>
              ))}
            </dl>

            {renderOpenRecord(row)}
            {mobileSecondaryColumns.length > 0 && (
              <details
                className="mt-2 rounded-lg border border-ui-border bg-ui-page-alt/50"
                onClick={(event) => event.stopPropagation()}
              >
                <summary className="flex min-h-11 cursor-pointer list-none items-center justify-center px-3 text-xs font-bold text-ui-primary">
                  {labels.moreFields} · {mobileSecondaryColumns.length}
                </summary>
                <dl className="divide-y divide-ui-border border-t border-ui-border px-3">
                  {mobileSecondaryColumns.map((col) => (
                    <div
                      key={col.key}
                      className="grid min-w-0 grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] items-start gap-3 py-2"
                    >
                      <dt className="min-w-0 break-words text-xs font-semibold text-ui-muted">{col.header}</dt>
                      <dd className="min-w-0 break-words text-sm text-ui-text [&>*]:max-w-full">
                        {renderCell(row, col)}
                      </dd>
                    </div>
                  ))}
                </dl>
              </details>
            )}
          </div>
        ))}
        </div>
      </div>

      {displayMode === 'cards' && (
        <div data-testid="data-table-cards" className="hidden sm:block p-4">
          {displayData.length === 0 ? (
            <div data-testid="table-empty" className="flex flex-col items-center justify-center py-12 text-ui-muted">
              <p className="text-sm font-medium text-ui-text">{hasActiveFilters ? labels.noData : (emptyMessage || 'No data')}</p>
            </div>
          ) : (
            <div className="premier-refresh-stagger grid items-stretch gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
              {displayData.map((row, i) => (
                <div
                  key={row.id || i}
                  onClick={(e) => {
                    if (e.target instanceof Element && e.target.closest('button, a, input, select, textarea, summary, [role="button"]')) return;
                    onRowClick?.(row);
                  }}
                  className={`premier-refresh-subcard flex h-full min-w-0 flex-col justify-between overflow-hidden p-4 ${onRowClick ? 'cursor-pointer' : ''} ${selectedIds?.has(row.id || '') ? 'border-ui-primary ring-1 ring-ui-primary/30' : ''}`}
                >
                  {showCheckbox && (
                    <div className="mb-2 flex items-center justify-end" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        aria-label="Select row"
                        checked={!!(row.id && selectedIds?.has(row.id))}
                        onChange={() => row.id && toggleRow(row.id)}
                        className="h-4 w-4 rounded border-ui-border-strong text-ui-primary focus:ring-ui-ring"
                      />
                    </div>
                  )}
                  <dl className="divide-y divide-ui-border">
                    {mobilePriorityColumns.map((col) => (
                      <div key={col.key} className="flex items-start justify-between gap-3 py-2 first:pt-0 last:pb-0">
                        <dt className="shrink-0 text-xs font-medium text-ui-muted">{col.header}</dt>
                        <dd className="min-w-0 text-end text-sm font-semibold text-ui-text">{renderCell(row, col)}</dd>
                      </div>
                    ))}
                  </dl>
                  {renderOpenRecord(row)}
                  {mobileSecondaryColumns.length > 0 && (
                    <details className="mt-2.5 rounded-[14px] border border-ui-border bg-ui-surface/80" onClick={(event) => event.stopPropagation()}>
                      <summary className="flex min-h-9 cursor-pointer list-none items-center justify-center px-3 text-xs font-semibold text-ui-primary">
                        {labels.details} · {mobileSecondaryColumns.length}
                      </summary>
                      <dl className="divide-y divide-ui-border border-t border-ui-border px-3">
                        {mobileSecondaryColumns.map((col) => (
                          <div key={col.key} className="flex items-start justify-between gap-3 py-1.5">
                            <dt className="shrink-0 text-[11px] font-medium text-ui-muted">{col.header}</dt>
                            <dd className="min-w-0 text-end text-xs text-ui-text">{renderCell(row, col)}</dd>
                          </div>
                        ))}
                      </dl>
                    </details>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div data-testid="data-table-scroll" data-table-viewport={internalScroll ? '' : undefined} role="region" aria-label={isRtl ? 'صفوف الجدول القابلة للتمرير' : 'Scrollable table rows'} tabIndex={0} className={`ui-accent-top ui-accent-neutral max-w-full ${internalScroll ? 'overflow-auto overscroll-x-contain overscroll-y-auto' : 'overflow-x-auto overflow-y-hidden overscroll-auto pb-px'} rounded-[18px] border border-ui-border bg-ui-surface shadow-ui-sm [scrollbar-gutter:stable] ${displayMode === 'cards' ? 'hidden' : 'hidden sm:block'}`}>
        {renderDesktopTable && desktopPresentationVisible && displayMode === 'table' ? (
          <OptionalDesktopTableBoundary fallback={<DeferredDesktopTable render={renderLegacyDesktopTable} />}>
            <Suspense fallback={<DeferredDesktopTable render={renderLegacyDesktopTable} />}>
              {renderDesktopTable({
                rows: displayData, columns: visibleColumns, totals: visibleTotals,
                showCheckbox: !!showCheckbox, allSelected: !!allSelected, selectedIds,
                toggleAll, toggleRow, renderCell, renderFilter: renderFilterMenu,
                onRowClick, fitColumns, density, isRtl,
                emptyMessage: hasActiveFilters ? labels.noData : (emptyMessage || 'No data'),
              })}
            </Suspense>
          </OptionalDesktopTableBoundary>
        ) : renderLegacyDesktopTable()}
      </div>
      <div data-testid="data-table-footer" className="mt-2 flex flex-wrap items-center gap-x-6 gap-y-1 border-t border-ui-border px-2 py-2 text-xs font-semibold text-ui-muted" aria-live="polite">
        <span>{isRtl ? 'الصفوف المعروضة' : 'Visible rows'}: <strong className="tabular-nums text-ui-text">{displayData.length}</strong></span>
        {displayData.length > 0 && visibleTotals.map((total) => (
          <span key={total.key} data-table-mobile-total="" className="inline-flex items-center gap-2 sm:hidden">
            {total.label}: <strong className="tabular-nums text-ui-text">{total.format(total.sum)}</strong>
          </span>
        ))}
      </div>
    </div>
  );
}
