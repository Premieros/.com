import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { PremierReportAntTable } from '@/components/design/PremierReportAntTable';

describe('report render-only Ant adapter',()=>{
 it('preserves full filtered report totals across presented pages, sorting and actionable source cells',()=>{
   if(!window.matchMedia)Object.defineProperty(window,'matchMedia',{configurable:true,value:vi.fn().mockImplementation(q=>({matches:false,media:q,onchange:null,addListener:vi.fn(),removeListener:vi.fn(),addEventListener:vi.fn(),removeEventListener:vi.fn(),dispatchEvent:vi.fn()}))});
   const sort=vi.fn(),open=vi.fn();
   const suppliedTotals=new Map([['Amount',1000]]);
   const props={
     rows:[{Invoice:'#101',Amount:10},{Invoice:'#102',Amount:20}],columns:['Invoice','Amount'],
     paginationKey:1,isRtl:false,sort:'Invoice',direction:'asc' as const,changeSort:sort,
     renderCell:(row:Record<string,unknown>,key:string)=>key==='Invoice'?<button onClick={()=>open(row[key])}>{String(row[key])}</button>:String(row[key]),
     totals:suppliedTotals,totalLabel:'Filtered results total',formatTotal:(v:number)=>String(v),
   };
   const { rerender }=render(<PremierReportAntTable {...props}/>);
   const table=within(screen.getByTestId('report-results-table'));
   expect(table.getByRole('button',{name:'Sort by Invoice'}).closest('th')).toHaveAttribute('aria-sort','ascending');
   expect(table.getByTestId('data-table-total-Amount')).toHaveTextContent('1000');
   expect(table.getByText('Filtered results total')).toBeInTheDocument();
   fireEvent.click(table.getByRole('button',{name:'Sort by Amount'}));expect(sort).toHaveBeenCalledExactlyOnceWith('Amount');
   fireEvent.click(table.getByRole('button',{name:'#101'}));expect(open).toHaveBeenCalledExactlyOnceWith('#101');
   rerender(<PremierReportAntTable {...props} paginationKey={2} rows={[{Invoice:'#103',Amount:30}]}/>);
   expect(table.queryByRole('button',{name:'#101'})).not.toBeInTheDocument();
   expect(table.getByRole('button',{name:'#103'})).toBeInTheDocument();
   expect(table.getByTestId('data-table-total-Amount')).toHaveTextContent('1000');
 });
});
