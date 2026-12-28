import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { InventoryRegisterTools } from '@/features/inventory/components/InventoryRegisterTools';
import { EmbeddedCenterPage } from '@/components/design/EmbeddedCenterPage';
import { WorkspaceFilterTarget, WorkspaceToolbarTarget } from '@/components/WorkspaceToolbar';

const tools=<InventoryRegisterTools search={<input aria-label="Search inventory"/>} testId="inventory-filters" filterClassName="flex flex-col" searchInitiallyInFilters><select aria-label="Inventory status"><option>All</option></select></InventoryRegisterTools>;

describe('inventory register search placement',()=>{
  it('renders one direct search in the toolbar, and preserved dropdown controls',()=>{
    const target=document.createElement('div'),filter=document.createElement('div');document.body.append(target,filter);
    try {
      const result=render(<WorkspaceToolbarTarget.Provider value={target}><WorkspaceFilterTarget.Provider value={filter}>{tools}</WorkspaceFilterTarget.Provider></WorkspaceToolbarTarget.Provider>);
      expect(within(target).getByLabelText('Search inventory')).toBeVisible();expect(within(filter).queryByLabelText('Search inventory')).toBeNull();expect(within(filter).getByLabelText('Inventory status')).toBeVisible();expect(screen.getAllByLabelText('Search inventory')).toHaveLength(1);
      result.unmount();expect(target).toBeEmptyDOMElement();expect(filter).toBeEmptyDOMElement();
    } finally {target.remove();filter.remove();}
  });
  it('preserves the previous advanced-search arrangement in embedded and standalone panels',()=>{
    const target=document.createElement('div'),filter=document.createElement('div');document.body.append(target,filter);
    try {
      const result=render(<WorkspaceToolbarTarget.Provider value={target}><WorkspaceFilterTarget.Provider value={filter}><EmbeddedCenterPage>{tools}</EmbeddedCenterPage></WorkspaceFilterTarget.Provider></WorkspaceToolbarTarget.Provider>);
      expect(target).toBeEmptyDOMElement();expect(within(filter).getByLabelText('Search inventory')).toBeVisible();expect(within(filter).getByLabelText('Inventory status')).toBeVisible();result.unmount();
      const standalone=render(tools);expect(within(standalone.getByTestId('inventory-filters')).getByLabelText('Search inventory')).toBeVisible();
    } finally {target.remove();filter.remove();}
  });
});
