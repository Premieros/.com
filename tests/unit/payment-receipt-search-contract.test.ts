import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
const page=readFileSync('src/features/accounting/pages/PaymentsPage.tsx','utf8');
describe('receipt search scope',()=>{
 it('filters both receipt registers server-side without changing branch, date, paging or aging search',()=>{
  const ar=page.slice(page.indexOf("table: 'customer_payments'"),page.indexOf("table: 'supplier_payments'"));
  const ap=page.slice(page.indexOf("table: 'supplier_payments'"),page.indexOf('const [collecting'));
  for(const options of [ar,ap]){
   expect(options).toContain("search: { term: receiptSearchTerm, columns: ['reference_number'] }");
   expect(options).toContain('branch_ids: branchScope.selectedBranchIds');
   expect(options).toContain("min: history.minIso ? { column: 'created_at', value: history.minIso } : undefined");
   expect(options).toContain('pageSize: 100');
  }
  expect(page).toContain("const filtered = rows.filter((r) => !search");
  expect(page).toContain("const filteredAp = apRows.filter((r) => !search");
  expect(page).toContain('value={search} onChange={setSearch}');
  expect(page).toContain('value={receiptSearch} onChange={setReceiptSearch}');
  expect(page).toContain('useDebouncedValue(receiptSearch, 250)');
 });
});
