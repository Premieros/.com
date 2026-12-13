// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = (relative: string) => readFileSync(new URL(`../../src/${relative}`, import.meta.url), 'utf8');

describe('Premier scoped list parity', () => {
  it.each(['Customers', 'Suppliers'])('finds authorized %s by alternate name as well as name or phone', (page) => {
    const code = source(`features/parties/pages/${page}Page.tsx`);
    expect(code).toContain("columns: ['name', 'name_en', 'phone']");
    expect(code).toContain('name_en?.toLowerCase().includes(term)');
    expect(code).toContain('branch_ids: branchScope.selectedBranchIds');
  });

  it.each(['PurchaseRequests', 'Rfqs'])('shows more scoped %s without locally re-filtering the result', (page) => {
    const code = source(`features/trade/pages/${page}Page.tsx`);
    expect(code).toContain('branch_ids: branchScope.selectedBranchIds');
    expect(code).toContain('createdAtIdKeyset: true');
    expect(code).toContain('or: history.minIso');
    expect(code).toContain('data={items} loading={loading || applyingSearch}');
    expect(code).toContain('!applyingSearch && <DesignPagination');
    expect(code).toContain('onLoadMore={loadMore}');
  });
});
