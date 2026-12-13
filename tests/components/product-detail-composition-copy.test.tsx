import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProductDetailCompositionCopy } from '@/features/catalog/components/ProductDetailCompositionCopy';

const { rpc, readProducts, invalidateCache } = vi.hoisted(() => ({
  rpc: vi.fn(), readProducts: vi.fn(), invalidateCache: vi.fn(),
}));
vi.mock('@/api/domains/product-component-copy', () => ({ productComponentCopy: { run: rpc } }));
vi.mock('@/api', () => ({ supabase: { from: () => readProducts() } }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'en' }) }));
vi.mock('@/lib/permissions', () => ({ useCan: () => () => true }));
vi.mock('@/core/offline/invalidatePosCatalogCache', () => ({ invalidatePosCatalogCache: invalidateCache }));

const source = {
  id: 'source', name: 'Source', yield_quantity: 2,
  rows: [
    { key: 'raw:flour', kind: 'raw', ref_id: 'flour', name: 'Flour', unit_name: 'g', quantity: 6, wastage_percent: 15, available: true },
    { key: 'raw:salt', kind: 'raw', ref_id: 'salt', name: 'Salt', unit_name: 'g', quantity: 2, wastage_percent: 5, available: true },
  ],
};
const target = { id: 'target', name: 'Target product', yield_quantity: 1, rows: [] };
const proof = { target_yield: 1, read_version: 2 };
const preview = { source, target, proof, changes: [{
  key: 'raw:flour', kind: 'raw', name: 'Flour', unit_name: 'g', quantity: 3, wastage_percent: 12,
  old_quantity: 1, old_wastage_percent: 12, operation: 'replace',
}] };

describe('copy selected product components panel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const chain = {
      select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), neq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), ilike: vi.fn().mockReturnThis(),
      abortSignal: vi.fn().mockResolvedValue({ data: [{ id: target.id, name: target.name, name_en: null }], error: null }),
    };
    readProducts.mockReturnValue(chain);
    invalidateCache.mockResolvedValue(undefined);
  });

  async function choose(){
    render(<ProductDetailCompositionCopy productId={source.id} branchId="branch-a" />);
    expect(rpc).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Copy selected components to another product' }));
    const flour = await screen.findByRole('checkbox', { name: /Flour/ });
    expect(screen.getByText('6 g +15%')).toBeInTheDocument();
    fireEvent.click(flour);
    expect(screen.getByRole('checkbox', { name: /Salt/ })).not.toBeChecked();
    await screen.findByRole('option', { name: target.name });
    const list = screen.getByLabelText('Destination product in this branch');
    await waitFor(() => expect(list).toBeEnabled());
    fireEvent.change(list, { target: { value: target.id } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview copy' }));
    await screen.findByTestId('composition-copy-preview');
  }

  it('previews replacement without writing, then applies only the selected row using its proof', async () => {
    rpc.mockResolvedValueOnce({ data: { source }, error: null })
      .mockResolvedValueOnce({ data: preview, error: null })
      .mockResolvedValueOnce({ data: { success: true, target_id: target.id, changed_rows: 1 }, error: null });
    await choose();
    expect(readProducts.mock.results[0].value.eq).toHaveBeenCalledWith('branch_id', 'branch-a');
    expect(screen.getByText('Flour · Replace')).toBeInTheDocument();
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenNthCalledWith(2, {
      p_branch_id: 'branch-a', p_source_id: source.id, p_target_id: target.id,
      p_selection: ['raw:flour'], p_expected_preview: null,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm selected copy' }));
    await screen.findByText('Selected components copied. The source and unselected destination rows were not changed.');
    expect(rpc).toHaveBeenNthCalledWith(3, {
      p_branch_id: 'branch-a', p_source_id: source.id, p_target_id: target.id,
      p_selection: ['raw:flour'], p_expected_preview: proof,
    });
    expect(invalidateCache).toHaveBeenCalledWith('branch-a');
  });

  it('removes the confirmation and does not signal success if the preview is stale', async () => {
    rpc.mockResolvedValueOnce({ data: { source }, error: null })
      .mockResolvedValueOnce({ data: preview, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'COMPONENT_COPY_REFRESH_REQUIRED' } });
    await choose();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm selected copy' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The components changed.');
    expect(screen.queryByRole('button', { name: 'Confirm selected copy' })).not.toBeInTheDocument();
    expect(invalidateCache).not.toHaveBeenCalled();
  });
});
