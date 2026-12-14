import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ProductionOrdersPage } from '@/features/manufacturing/pages/ProductionOrdersPage';

const { rpc, scope } = vi.hoisted(() => ({ rpc: vi.fn(), scope: { key: 'restaurant' } }));
vi.mock('@/core/modules/OrganizationModulesContext', () => ({ useOrganizationModules: () => ({ runtime: scope }) }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'en' }) }));
vi.mock('@/lib/permissions', () => ({ useCan: () => () => true }));
vi.mock('@/lib/useBranchFilter', () => ({ useBranchFilter: () => 'qa-branch' }));
vi.mock('@/hooks/useBranches', () => ({ useBranches: () => ({ branches: [] }) }));
vi.mock('@/api', () => ({
  inventory: {manageCartonProduction: (p:unknown)=>rpc('manage_carton_production',p)},
  supabase: {
    rpc,
    from: (table: string) => {
      const data = table === 'inventory_units' ? [{ id: 'unit', name: 'QA Group' }]
        : table === 'warehouses' ? [{ id: 'warehouse', name: 'QA Warehouse' }] : [];
      const query = {
        select: () => query,
        eq: () => query,
        order: () => Object.assign(Promise.resolve({ data }), { limit: () => Promise.resolve({ data }) }),
      };
      return query;
    },
  },
}));

it('confirms the selected warehouse and quantity before sending production to Premier', async () => {
  scope.key='restaurant';
  rpc.mockClear().mockResolvedValue({ data: 'production-id', error: null });
  render(<ProductionOrdersPage />);
  await screen.findByRole('option', { name: 'QA Group' });
  fireEvent.change(screen.getByRole('combobox', { name: 'Manufactured group' }), { target: { value: 'unit' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Warehouse' }), { target: { value: 'warehouse' } });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Quantity' }), { target: { value: '2' } });
  fireEvent.click(screen.getByRole('button', { name: 'Complete production' }));
  const modal = within(screen.getByRole('dialog', { name: 'Confirm production' }));
  expect(modal.getByText('QA Group · QA Warehouse · 2')).toBeInTheDocument();
  expect(rpc).not.toHaveBeenCalled();
  fireEvent.click(modal.getByRole('button', { name: 'Confirm production' }));
  expect(await screen.findByText('Production completed; raw and manufactured stock updated.')).toBeInTheDocument();
  expect(rpc).toHaveBeenCalledExactlyOnceWith('produce_inventory_unit', {
    p_branch_id: 'qa-branch', p_unit_id: 'unit', p_warehouse_id: 'warehouse', p_quantity: 2, p_notes: null,
  });
});

it('uses carton phase controls and sends explicit actual output on the real production page', async()=>{
 scope.key='carton_manufacturing';
 let phase='planned';
 rpc.mockClear().mockImplementation(async(_name:string,p:{p_action:string})=>{
  if(p.p_action==='list')return {data:{success:true,orders:[{id:'order',order_number:'P-1',product_name:'Carton',planned_quantity:10,phase,status:phase==='completed'?'completed':'in_progress'}]},error:null};
  phase=p.p_action==='print'?'printed':p.p_action==='cut'?'cut':'completed';
  return {data:{success:true},error:null};
 });
 render(<ProductionOrdersPage />);
 fireEvent.click(await screen.findByRole('button',{name:'Mark printing complete'}));
 fireEvent.click(await screen.findByRole('button',{name:'Mark cutting complete'}));
 fireEvent.click(await screen.findByRole('button',{name:'Record output and waste'}));
 fireEvent.change(screen.getByRole('spinbutton',{name:'Actual good output'}),{target:{value:'8'}});
 fireEvent.click(screen.getByRole('button',{name:'Post actual output'}));
 expect(await screen.findByText('Production posted.')).toBeVisible();
 expect(rpc).toHaveBeenCalledWith('manage_carton_production',{p_branch_id:'qa-branch',p_action:'complete',p_order_id:'order',p_quantity:8,p_waste:[]});
});
