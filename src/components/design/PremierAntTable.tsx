import { useLayoutEffect, useState, type MouseEvent, type KeyboardEvent, type ReactNode } from 'react';
import Table from 'antd/es/table';
import ConfigProvider from 'antd/es/config-provider';
import theme from 'antd/es/theme';
import arEG from 'antd/es/locale/ar_EG';
import enUS from 'antd/es/locale/en_US';
import type { ColumnsType } from 'antd/es/table';
import type { Column, DesktopTablePresentation } from '@/components/DataTable';
import './premierAntTable.css';

// Read the live application tokens (including the user's accent/dark selection).
// No global antd reset, replacement palette, or changes to the Premier shell.
function readIdentity() {
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  const style = root && typeof getComputedStyle !== 'undefined' ? getComputedStyle(root) : null;
  const read = (name: string, fallback: string) => {
    const rgb = style?.getPropertyValue(name).trim();
    return rgb && /^\d+\s+\d+\s+\d+$/.test(rgb) ? `rgb(${rgb.replace(/\s+/g, ',')})` : fallback;
  };
  return {
    dark: root?.classList.contains('dark') ?? false,
    primary: read('--ui-primary', '#2747c4'),
    text: read('--ui-text', '#18201b'),
    muted: read('--ui-muted', '#56615a'),
    surface: read('--ui-surface', '#fcfdfc'),
    pageAlt: read('--ui-page-alt', '#f3f5f2'),
    border: read('--ui-border', '#dfe3dd'),
    active: read('--ui-primary-soft', '#ebf0fd'),
  };
}

type PresentationExtras<T> = {
  renderTitle?: (column: Column<T>) => ReactNode;
  headerSort?: (column: Column<T>) => 'ascending' | 'descending' | 'none';
  totalLabel?: string;
  totalLabelKey?: string;
  testId?: string;
};

export function PremierAntTable<T extends { id?: string }>({
  rows, columns, totals, showCheckbox, allSelected, selectedIds, toggleAll,
  toggleRow, renderCell, renderFilter, onRowClick, fitColumns, density, isRtl, emptyMessage,
  renderTitle, headerSort, totalLabel, totalLabelKey, testId = 'premier-ant-table',
}: DesktopTablePresentation<T> & PresentationExtras<T>) {
  const [identity, setIdentity] = useState(readIdentity);
  useLayoutEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => setIdentity(readIdentity()));
    observer.observe(root, { attributes: true, attributeFilter: ['class', 'data-accent'] });
    return () => observer.disconnect();
  }, []);

  const checkbox = (checked: boolean, onChange: () => void, label: string) => (
    <input type="checkbox" checked={checked} onChange={onChange} aria-label={label}
      className="h-4 w-4 rounded border-ui-border-strong text-ui-primary focus:ring-ui-ring" />
  );
  const antColumns: ColumnsType<T> = [
    ...(showCheckbox ? [{
      key: '__select',
      title: checkbox(allSelected, toggleAll, isRtl ? 'تحديد كل الصفوف' : 'Select all rows'),
      width: 36,
      render: (_value: unknown, row: T) => (
        <div onClick={(event) => event.stopPropagation()}>
          {checkbox(!!(row.id && selectedIds?.has(row.id)), () => { if (row.id) toggleRow(row.id); },
            isRtl ? 'تحديد الصف' : 'Select row')}
        </div>
      ),
    }] : []),
    ...columns.map((column) => ({
      key: column.key,
      title: renderTitle ? renderTitle(column) : <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="min-w-0 break-words">{column.header}</span>
        {renderFilter(column)}
      </div>,
      className: [column.className ?? '', column.key === 'actions' ? 'premier-ant-actions' : ''].filter(Boolean).join(' '),
      onHeaderCell: headerSort ? () => ({ 'aria-sort': headerSort(column) }) : undefined,
      render: (_value: unknown, row: T) => renderCell(row, column),
    })),
  ];

  const open = (event: MouseEvent<HTMLElement>, row: T) => {
    if (event.target instanceof Element && event.target.closest('button, a, input, select, textarea, summary, [role="button"]')) return;
    onRowClick?.(row);
  };
  const keyboardOpen = (event: KeyboardEvent<HTMLElement>, row: T) => {
    if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    if (!event.repeat) onRowClick?.(row);
  };

  return (
    <ConfigProvider direction={isRtl ? 'rtl' : 'ltr'} locale={isRtl ? arEG : enUS}
      theme={{
        algorithm: identity.dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: {
          colorPrimary: identity.primary,
          colorText: identity.text,
          colorTextSecondary: identity.muted,
          colorBgContainer: identity.surface,
          colorBorderSecondary: identity.border,
          fontFamily: isRtl ? 'Cairo, Urbanist, sans-serif' : 'Urbanist, Cairo, sans-serif',
          fontSize: 14, borderRadius: 8,
        },
        components: { Table: {
          headerBg: identity.pageAlt, headerColor: identity.text,
          rowHoverBg: identity.pageAlt, rowSelectedBg: identity.active,
          borderColor: identity.border, cellPaddingInlineSM: fitColumns ? 8 : 12,
          cellPaddingBlockSM: density === 'compact' ? 6 : 10,
        } },
      }}>
      <div data-premier-ant-table="true" data-premier-ant-select={showCheckbox ? 'true' : 'false'}
        data-testid={testId} className={`min-w-0 ${fitColumns ? 'premier-ant-table-fixed' : 'premier-ant-table-auto'}`}>
        <Table<T>
          rowKey={(row) => row.id ?? String(rows.indexOf(row))}
          dataSource={rows}
          columns={antColumns}
          // Premier owns loaded/keyset pagination, sorting and filtering.
          pagination={false}
          tableLayout={fitColumns ? 'fixed' : 'auto'}
          size="small"
          locale={{ emptyText: <p data-testid="table-empty" className="py-12 text-sm font-medium text-ui-text">{emptyMessage}</p> }}
          rowClassName={(row) => [
            onRowClick ? 'cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ui-ring' : '',
            row.id && selectedIds?.has(row.id) ? 'premier-ant-selected' : '',
          ].join(' ')}
          onRow={(row) => ({
            tabIndex: onRowClick ? 0 : undefined,
            'aria-keyshortcuts': onRowClick ? 'Enter Space' : undefined,
            onClick: (event) => open(event, row),
            onKeyDown: onRowClick ? (event) => keyboardOpen(event, row) : undefined,
          })}
          summary={totals.length && rows.length ? () => (
            <Table.Summary.Row>
              {showCheckbox && <Table.Summary.Cell index={0} />}
              {columns.map((column, index) => {
                const total = totals.find((entry) => entry.key === column.key);
                return (
                  <Table.Summary.Cell key={column.key} index={index + (showCheckbox ? 1 : 0)}>
                    <div className={`font-bold tabular-nums text-ui-text ${column.className ?? ''}`}>
                      {(totalLabelKey ? column.key === totalLabelKey : index === 0) && !total && (totalLabel ?? (isRtl ? 'إجمالي الصفوف المعروضة' : 'Visible rows total'))}
                      {total && <span data-testid={`data-table-total-${total.key}`} aria-label={total.label}>{total.format(total.sum)}</span>}
                    </div>
                  </Table.Summary.Cell>
                );
              })}
            </Table.Summary.Row>
          ) : undefined}
        />
      </div>
    </ConfigProvider>
  );
}
