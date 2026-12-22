import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

describe('Premier UI migration acceptance guard',()=>{
 it('preserves all existing page files and pilot cards/actions/test IDs',()=>{
   const result=execFileSync(process.execPath,['scripts/design/ui-preservation-audit.mjs'],{encoding:'utf8'});
   expect(result).toContain('85 baseline page files remain');
   expect(result).toContain('protected JSX fingerprints');
 });
 it('keeps original filters and scope on the audited invoice register',()=>{
   const sales=readFileSync('src/features/trade/pages/SalesPage.tsx','utf8');
   expect(sales).toContain('renderDesktopTable={(presentation) => <PremierSalesAntTable {...presentation} />}');
   expect(sales).toContain('onRowClick={openViewSale} showCheckbox selectedIds={selectedIds} onSelectionChange={setSelectedIds}');
   expect(sales).toContain('columnTotals={branchScope.selectedBranchIds.length === 1');
   expect(sales).toContain('<DesignPagination loaded={items.length} total={total} hasMore={hasMore}');
   expect(sales.match(/<StatCard\b/g)).toHaveLength(4);
   const table=readFileSync('src/components/DataTable.tsx','utf8');
   expect(table).toContain('renderDesktopTable && desktopPresentationVisible');
   expect(table).toContain('renderOpenFilterPanel()');
   expect(table).toContain('data-table-mobile-filters');
   expect(table).toContain('data-table-cards');
 });
});
