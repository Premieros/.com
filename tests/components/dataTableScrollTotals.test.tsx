import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/lib/branchScope', () => ({
  useBranchScope: () => ({
    branches: [{ id: 'a', name: 'Branch A', name_en: 'Branch A' }],
    selectedBranchIds: ['a'],
    selectedBranchSet: new Set(['a']),
    scopeKey: 'a',
  }),
}));

import { DataTable, type Column } from '@/components/DataTable';

type Row = { id: string; branch_id: string; amount: number };
const rows: Row[] = [
  { id: 'a1', branch_id: 'a', amount: 12 },
  { id: 'a2', branch_id: 'a', amount: 23 },
  { id: 'b1', branch_id: 'b', amount: 999 },
];
const columns: Column<Row>[] = [
  { key: 'id', header: 'Reference', render: (r) => r.id },
  { key: 'amount', header: 'Amount', render: (r) => r.amount },
];

describe('shared DataTable scrolling and scoped footer', () => {
  it('keeps sticky headings and aligned totals inside the table, with the row count outside', () => {
    const { container } = render(
      <DataTable columns={columns} data={rows} tableId="table-scoped-test"
        columnTotals={[{ key: 'amount', label: 'Visible amount', value: (r) => r.amount, format: (v) => v.toFixed(2) }]} />,
    );
    const scroll = screen.getByTestId('data-table-scroll');
    const footer = screen.getByTestId('data-table-footer');
    expect(scroll.className).toContain('overflow-auto');
    expect(scroll).toHaveAttribute('data-table-viewport');
    expect(scroll.querySelector('tfoot')?.className).toContain('sticky');
    expect(scroll.querySelector('thead')?.className).toContain('sticky');
    expect(scroll.contains(footer)).toBe(false);
    expect(footer).toHaveTextContent('Visible rows: 2');
    expect(scroll.querySelector('tfoot tr')?.children[1]).toContainElement(screen.getByTestId('data-table-total-amount'));
    expect(screen.getByTestId('data-table-total-amount')).toHaveTextContent('35.00');
    expect(container.textContent).not.toContain('999');
  });

  it('recomputes totals after column filtering without clipping its menu into the scroll area', () => {
    render(
      <DataTable columns={columns} data={rows} tableId="table-filter-test"
        columnTotals={[{ key: 'amount', label: 'Visible amount', value: (r) => r.amount, format: String }]} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Filter: Amount' }));
    const menu = screen.getByTestId('data-table-filter-menu');
    expect(screen.getByTestId('data-table-scroll').contains(menu)).toBe(false);
    fireEvent.change(screen.getByLabelText('Text filter in column'), { target: { value: '23' } });
    expect(screen.getByTestId('data-table-footer')).toHaveTextContent('Visible rows: 1');
    expect(screen.getByTestId('data-table-total-amount')).toHaveTextContent('23');
  });

  it('selects any visible filter column from the mobile picker and keeps the filter when its panel closes', () => {
    render(<DataTable columns={columns} data={rows} enableColumnVisibility={false} />);
    const picker = screen.getByRole('combobox', { name: 'Filter by column' });
    fireEvent.change(picker, { target: { value: 'amount' } });
    fireEvent.change(screen.getByLabelText('Text filter in column'), { target: { value: '23' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close column filter' }));
    expect(picker).toHaveValue('');
    expect(screen.getByRole('option', { name: 'Amount · Filtered' })).toBeInTheDocument();
    expect(screen.getByTestId('data-table-footer')).toHaveTextContent('Visible rows: 1');
    fireEvent.click(screen.getByRole('button', { name: 'Clear all filters' }));
    expect(screen.getByTestId('data-table-footer')).toHaveTextContent('Visible rows: 2');
  });

  it('opens an actionable record with the keyboard or card button without intercepting its checkbox', () => {
    const open = vi.fn();
    render(<DataTable columns={columns} data={rows} onRowClick={open} showCheckbox />);
    const desktopRow = screen.getByTestId('data-table-scroll').querySelector('tbody tr')!;
    expect(desktopRow).toHaveAttribute('tabindex', '0');
    fireEvent.keyDown(desktopRow.querySelector('input')!, { key: ' ' });
    expect(open).not.toHaveBeenCalled();
    fireEvent.keyDown(desktopRow, { key: 'Enter' });
    fireEvent.keyDown(desktopRow, { key: ' ', repeat: true });
    expect(open).toHaveBeenCalledExactlyOnceWith(rows[0]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Open record' })[1]);
    expect(open).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenLastCalledWith(rows[1]);
  });
});
