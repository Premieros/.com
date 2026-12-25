import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ALL_PERMISSIONS, OPERATIONAL_PERMISSION_SECTIONS, PERMISSION_LABELS, type Permission } from '@/lib/permissionDefs';
import { permissionMatrixColumn, RolePermissionsMatrix } from '@/features/admin/components/RolePermissionsMatrix';

const group = { key: 'fixture', ar: 'الأصناف', en: 'Products', permissions: ['products.view', 'products.create', 'products.edit', 'products.delete', 'products.print', 'categories.manage'] as Permission[] };
describe('role permission matrix', () => {
  it('renders and classifies every existing actual key once without inventing grants', () => {
    const groups = OPERATIONAL_PERMISSION_SECTIONS;
    const {container} = render(<RolePermissionsMatrix groups={groups} permissions={[]} lang="en" editable onToggle={vi.fn()} />);
    const keys = [...container.querySelectorAll('[data-permission]')].map(element => element.getAttribute('data-permission'));
    expect(new Set(keys).size).toBe(keys.length);
    expect([...keys].sort()).toEqual([...ALL_PERMISSIONS].sort());
    expect(permissionMatrixColumn('products.view')).toBe('view');
    expect(permissionMatrixColumn('products.delete')).toBe('remove');
    expect(permissionMatrixColumn('pos.print_kitchen')).toBe('output');
    expect(permissionMatrixColumn('inventory.count.approve')).toBe('approve');
    expect(permissionMatrixColumn('categories.manage')).toBe('edit');
  });
  it('toggles exactly one real key; filters only presentation, not the grant', () => {
    const onToggle = vi.fn();
    const {container} = render(<RolePermissionsMatrix groups={[group]} permissions={['products.view']} lang="en" editable onToggle={onToggle} />);
    const view = container.querySelector('[data-permission="products.view"]')!;
    const edit = container.querySelector('[data-permission="products.edit"]')!;
    expect(within(view as HTMLElement).getByRole('checkbox')).toBeChecked();
    expect(within(edit as HTMLElement).getByRole('checkbox')).not.toBeChecked();
    fireEvent.click(within(edit as HTMLElement).getByRole('checkbox'));
    expect(onToggle).toHaveBeenCalledExactlyOnceWith('products.edit');
    fireEvent.click(screen.getByRole('button', { name: 'Granted' }));
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    expect(onToggle).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Not granted' }));
    expect(screen.getAllByRole('checkbox')).toHaveLength(5);
    expect(screen.getByText('Combined management')).toBeVisible();
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
  it('never renders unavailable keys or allows a readonly grant', () => {
    const onToggle = vi.fn();
    const {container} = render(<RolePermissionsMatrix groups={[{...group, permissions: ['products.view']}]} permissions={['products.view']} lang="ar" editable={false} onToggle={onToggle} />);
    const input = screen.getByRole('checkbox', { name: PERMISSION_LABELS['products.view'].ar });
    expect(input).toBeDisabled();
    fireEvent.click(input);
    expect(onToggle).not.toHaveBeenCalled();
    expect(container.querySelector('[data-permission="products.edit"]')).toBeNull();
  });
});
