import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { DataTable, type Column } from '@/components/DataTable';
import { PremierAntTable } from '@/components/design/PremierAntTable';

vi.mock('@/lib/branchScope', () => ({
  useBranchScope: () => ({
    branches: [{ id: 'a', name: 'Branch A', name_en: 'Branch A' }, { id: 'b', name: 'Branch B', name_en: 'Branch B' }],
    selectedBranchIds: ['a'], selectedBranchSet: new Set(['a']), scopeKey: 'a',
  }),
}));
const exportExcel = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/lib/excel', () => ({ exportToExcel: exportExcel, downloadTemplate: vi.fn() }));
type Row={id: string; branch_id: string; amount: number; paid: number; channel: string};
const rows: Row[] = [
  {id:'a1',branch_id:'a',amount:12,paid:10,channel:'Cash'},
  {id:'a2',branch_id:'a',amount:23,paid:23,channel:'Card'},
  {id:'b1',branch_id:'b',amount:999,paid:999,channel:'Cash'},
];
const open=vi.fn(),action=vi.fn();
const columns: Column<Row>[]=[
  {key:'id',header:'Reference',render:r=>r.id,mobilePriority:true},
  {key:'branch_id',header:'Branch',render:r=>r.branch_id},
  {key:'amount',header:'Amount',render:r=>r.amount,mobilePriority:true},
  {key:'paid',header:'Paid',render:r=>r.paid},
  {key:'channel',header:'Channel',render:r=>r.channel},
  {key:'actions',header:'Actions',render:r=><button onClick={()=>action(r.id)}>Permitted action {r.id}</button>},
];
beforeEach(()=>{
  localStorage.clear();open.mockClear();action.mockClear();exportExcel.mockClear();
  Object.defineProperty(window,'matchMedia',{configurable:true,value:vi.fn().mockImplementation(q=>({matches:true,media:q,onchange:null,addListener:vi.fn(),removeListener:vi.fn(),addEventListener:vi.fn(),removeEventListener:vi.fn(),dispatchEvent:vi.fn()}))});
});
function Harness(){
 const [ids,setIds]=useState(new Set<string>());
 return <DataTable<Row> columns={columns} data={rows} tableId="renderer-parity" onRowClick={open}
   showCheckbox selectedIds={ids} onSelectionChange={setIds} enableExport
   columnTotals={[{key:'amount',label:'Visible amount',value:r=>r.amount,format:String},{key:'paid',label:'Visible paid',value:r=>r.paid,format:String}]}
   renderDesktopTable={presentation=><PremierAntTable {...presentation}/>}/>;
}
const scroll=()=>within(screen.getByTestId('data-table-scroll'));
describe('opted-in Premier Ant desktop renderer uses the same DataTable behavior',()=>{
 it('does not leak another branch, keeps all supplied columns, totals, row controls and visible-row count',()=>{
   const {container}=render(<Harness/>);
   expect(scroll().getByTestId('premier-ant-table')).toBeInTheDocument();
   for(const column of columns)expect(scroll().getByText(column.header,{exact:true})).toBeInTheDocument();
   expect(scroll().getByTestId('data-table-total-amount')).toHaveTextContent('35');
   expect(scroll().getByTestId('data-table-total-paid')).toHaveTextContent('33');
   expect(screen.getByTestId('data-table-footer')).toHaveTextContent('Visible rows: 2');
   expect(container).not.toHaveTextContent('999');
   fireEvent.click(scroll().getByRole('button',{name:'Permitted action a1'}));
   expect(action).toHaveBeenCalledExactlyOnceWith('a1');expect(open).not.toHaveBeenCalled();
   const row=screen.getByTestId('premier-ant-table').querySelector('tbody tr[data-row-key="a1"]')!;
   expect(row).toHaveAttribute('tabindex','0');
   fireEvent.keyDown(row,{key:'Enter'});expect(open).toHaveBeenCalledExactlyOnceWith(rows[0]);
 });
 it('does not paginate the already-loaded rows again; filtering, totals, sorting and export share existing scope',async()=>{
   render(<Harness/>);
   fireEvent.click(scroll().getByRole('button',{name:'Filter: Amount'}));
   expect(screen.getByTestId('data-table-scroll').contains(screen.getByTestId('data-table-filter-menu'))).toBe(false);
   fireEvent.click(screen.getByRole('button',{name:'Sort descending'}));
   expect(screen.getByTestId('premier-ant-table').querySelector('tbody tr[data-row-key]')).toHaveAttribute('data-row-key','a2');
   fireEvent.change(screen.getByLabelText('Text filter in column'),{target:{value:'23'}});
   expect(scroll().getByTestId('data-table-total-amount')).toHaveTextContent('23');
   expect(scroll().getByTestId('data-table-total-paid')).toHaveTextContent('23');
   fireEvent.click(screen.getByRole('button',{name:'Export'}));
   await waitFor(()=>expect(exportExcel).toHaveBeenCalledWith([expect.objectContaining({Reference:'a2',Amount:23,Paid:23})],'renderer-parity'));
   fireEvent.click(screen.getByRole('button',{name:'Close column filter'}));
   fireEvent.click(screen.getByRole('button',{name:'Clear all filters'}));
   expect(screen.getByTestId('data-table-footer')).toHaveTextContent('Visible rows: 2');
 });
 it('preserves selection, the column controls, the mobile picker and card details',()=>{
   render(<Harness/>);
   fireEvent.click(scroll().getByRole('checkbox',{name:'Select all rows'}));
   expect(scroll().getAllByRole('checkbox',{name:'Select row'}).every(c=>(c as HTMLInputElement).checked)).toBe(true);
   fireEvent.click(scroll().getAllByRole('checkbox',{name:'Select row'})[0]);
   expect(scroll().getByRole('checkbox',{name:'Select all rows'})).not.toBeChecked();expect(open).not.toHaveBeenCalled();
   fireEvent.click(screen.getByText('Columns',{exact:true}));
   const fields=screen.getByTestId('data-table-toolbar');
   fireEvent.click(within(fields).getByRole('checkbox',{name:'Channel'}));
   expect(scroll().queryByText('Channel',{exact:true})).not.toBeInTheDocument();
   expect(JSON.parse(localStorage.getItem('datatable:renderer-parity:hidden-columns')||'[]')).toContain('channel');
   fireEvent.click(within(fields).getByRole('checkbox',{name:'Channel'}));
   expect(scroll().getByText('Channel',{exact:true})).toBeInTheDocument();
   expect(screen.getByRole('combobox',{name:'Filter by column'})).toHaveTextContent('Channel');
   fireEvent.click(screen.getByTitle('Cards'));
   expect(screen.getByTestId('data-table-cards')).toHaveTextContent('Details');
   expect(screen.getByTestId('data-table-cards')).toHaveTextContent('Permitted action a1');
 });
 it('keeps the legacy table functional when the optional renderer throws',()=>{
   const error=vi.spyOn(console,'error').mockImplementation(()=>{});
   const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
   function Broken(): never { throw new Error('simulated missing optional chunk'); }
   try {
     render(<DataTable columns={columns} data={rows} onRowClick={open} renderDesktopTable={()=> <Broken/>}/>);
     expect(screen.queryByTestId('premier-ant-table')).not.toBeInTheDocument();
     const row=screen.getByTestId('data-table-scroll').querySelector('tbody tr')!;
     fireEvent.keyDown(row,{key:'Enter'});
     expect(open).toHaveBeenCalledExactlyOnceWith(rows[0]);
   } finally {error.mockRestore();warn.mockRestore();}
 });
 it('keeps the legacy renderer for all pages which did not opt in',()=>{
   render(<DataTable columns={columns} data={rows}/>);
   expect(screen.queryByTestId('premier-ant-table')).not.toBeInTheDocument();
   expect(screen.getByTestId('data-table-scroll').querySelector('thead')).toBeInTheDocument();
 });
});
