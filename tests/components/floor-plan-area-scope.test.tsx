import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiningArea, DiningTable } from '@/lib/types';

type ReadResult = { data: DiningArea[] | null; error: unknown };
const mock = vi.hoisted(() => ({
  actor: 'actor-a', branch: 'branch-a', reads: [] as string[],
  responses: [] as Promise<ReadResult>[],
  rename: vi.fn(), create: vi.fn(), drawing: vi.fn(), photo: vi.fn(), archive: vi.fn(), removeArea: vi.fn(), show: vi.fn(),
  t: (key: string) => key,
  live: { orders: [], tables: [] as DiningTable[], counts: { active: 0, occupied: 0, held: 0, delivery: 0, takeaway: 0 }, ordersByTable: {}, itemsByOrder: {}, loading: false, error: null, refresh: vi.fn(async () => {}) },
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: mock.actor, branch_id: mock.branch }, session: { user: { id: mock.actor } } }) }));
vi.mock('@/lib/useBranchFilter', () => ({ useBranchFilter: () => mock.branch }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'en', t: mock.t }) }));
vi.mock('@/context/SettingsContext', () => ({ useSettings: () => ({ effectiveSettings: () => ({ currency: 'EGP' }) }) }));
vi.mock('@/lib/permissions', () => ({ useCan: () => () => true }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ show: mock.show }) }));
vi.mock('@/features/qr/QrManagement', () => ({ QrManagement: () => null }));
vi.mock('@/features/pos/hooks/useActiveOrders', () => ({
  useActiveOrders: () => mock.live,
}));
vi.mock('@/features/pos/components/floor/DiningMap', () => ({ DiningMap: ({ tables, onSelect }: { tables: DiningTable[]; onSelect: (table: DiningTable) => void }) => <>{tables.map(table => <button key={table.id} onClick={() => onSelect(table)}>Select table {table.name}</button>)}</> }));
vi.mock('@/features/pos/components/floor/DiningDrawingEditor', () => ({ DiningDrawingEditor: ({ onSave }: { onSave: (v: unknown[]) => void }) => <button onClick={() => onSave([])}>Fixture save drawing</button> }));
vi.mock('@/components/Modal', () => ({ Modal: ({ open, title, children }: { open: boolean; title: string; children: React.ReactNode }) => open ? <div role="dialog" aria-label={title}>{children}</div> : null }));
vi.mock('@/api', () => ({
  floorPlan: { renameArea: mock.rename, createAreaWithTables: mock.create, saveDrawing: mock.drawing, setBackground: mock.photo, archiveTable: mock.archive, removeCustomArea: mock.removeArea },
  supabase: { from: (table: string) => {
    let branch = '';
    const query = { select: () => query, eq: (key: string, value: unknown) => { if (key === 'branch_id') branch = String(value); return query; }, order: () => query,
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
        if (table !== 'dining_areas') return Promise.resolve({ data: [], error: null }).then(resolve, reject);
        mock.reads.push(branch);
        const response = mock.responses.shift();
        if (!response) throw new Error('Unexpected floor read');
        return response.then(resolve, reject);
      },
    };
    return query;
  } }
}));

import { ActiveOrdersPage } from '@/features/pos/pages/ActiveOrdersPage';

function defer() {
  let resolve!: (value: ReadResult) => void;
  mock.responses.push(new Promise<ReadResult>(done => { resolve = done; }));
  return resolve;
}
const row = (branch_id: string, id: string, name: string) => ({ id, branch_id, name, is_default: false } as DiningArea);
function page() { return <MemoryRouter><ActiveOrdersPage /></MemoryRouter>; }
beforeEach(() => { mock.actor = 'actor-a'; mock.branch = 'branch-a'; mock.reads.length = 0; mock.responses.length = 0; mock.live.tables.length = 0; for (const fn of [mock.rename,mock.create,mock.drawing,mock.photo,mock.archive,mock.removeArea,mock.show,mock.live.refresh]) fn.mockClear(); });

describe('floor-plan visible area scope', () => {
  it('retires a named area editor across branch and actor switch, and does not send a stale write', async () => {
    const first = defer();
    const view = render(page());
    await act(async () => first({ data: [row('branch-a', 'a', 'Alpha hall')], error: null }));
    await waitFor(() => expect(screen.getByTestId('dining-area-a')).toBeVisible());
    fireEvent.click(screen.getByRole('button', { name: 'Rename area Alpha hall' }));
    expect(screen.getByTestId('floor-area-name')).toHaveValue('Alpha hall');
    const staleForm = screen.getByTestId('floor-area-save').closest('form')!;
    const next = defer();
    mock.branch='branch-b';
    view.rerender(page());
    expect(screen.queryByText('Alpha hall')).not.toBeInTheDocument();
    expect(screen.queryByTestId('floor-area-name')).not.toBeInTheDocument();
    expect(screen.getByText('Loading branch dining areas…')).toBeVisible();
    expect(screen.queryByText('No areas or tables yet')).not.toBeInTheDocument();
    fireEvent.submit(staleForm);
    expect(mock.rename).not.toHaveBeenCalled(); expect(mock.create).not.toHaveBeenCalled();
    await act(async () => next({ data: [row('branch-b', 'b', 'Beta hall')], error: null }));
    expect(screen.getByTestId('dining-area-b')).toBeVisible();
    fireEvent.click(screen.getByTestId('design-dining-area-b'));
    expect(screen.getByText('Fixture save drawing')).toBeVisible();
    const staleDrawing = screen.getByText('Fixture save drawing');
    const actorRead = defer();
    mock.actor='actor-b';
    view.rerender(page());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('Beta hall')).not.toBeInTheDocument();
    fireEvent.click(staleDrawing);
    expect(mock.drawing).not.toHaveBeenCalled(); expect(mock.photo).not.toHaveBeenCalled();
    await act(async () => actorRead({ data: [], error: null }));
    expect(screen.getByText('No areas or tables yet')).toBeVisible();
    expect(mock.reads).toEqual(['branch-a','branch-b','branch-b']);
  });

  it('keeps the new actor archive lock when an old actor archive finishes and never applies its stale completion', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const table = (id: string, area_id: string, name: string) => ({ id, branch_id: 'branch-a', area_id, name, status: 'vacant', capacity: 2 } as DiningTable);
    const oldTable = table('table-a','a','Old table');
    const newTable = table('table-b','b','New table');
    let finishOld!: (result: { data: { success: boolean }; error: null }) => void;
    let finishNew!: (result: { data: { success: boolean }; error: null }) => void;
    mock.archive.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { finishNew = resolve; }));
    try {
      mock.live.tables.push(oldTable);
      const first = defer();
      const view = render(page());
      await act(async () => first({ data: [row('branch-a', 'a', 'Alpha hall')], error: null }));
      fireEvent.click(screen.getByRole('button', { name: 'Select table Old table' }));
      fireEvent.click(screen.getByTestId('floor-archive-table'));
      expect(mock.archive).toHaveBeenCalledWith({p_table_id:'table-a'});
      expect(screen.getByTestId('floor-archive-table')).toBeDisabled();

      const second = defer();
      mock.actor = 'actor-b'; mock.live.tables.splice(0, 1, newTable);
      view.rerender(page());
      await act(async () => second({ data: [row('branch-a','b','Beta hall')], error: null }));
      fireEvent.click(screen.getByRole('button', { name: 'Select table New table' }));
      fireEvent.click(screen.getByTestId('floor-archive-table'));
      expect(mock.archive).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('floor-archive-table')).toBeDisabled();
      await act(async () => finishOld({ data: { success: true }, error: null }));
      expect(screen.getByRole('dialog',{name:'New table'})).toBeVisible();
      expect(screen.getByTestId('floor-archive-table')).toBeDisabled();
      expect(mock.live.refresh).not.toHaveBeenCalled();
      expect(mock.show).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('floor-archive-table'));
      expect(mock.archive).toHaveBeenCalledTimes(2);
      await act(async () => finishNew({ data: { success: true }, error: null }));
      expect(screen.queryByRole('dialog',{name:'New table'})).not.toBeInTheDocument();
      expect(mock.live.refresh).toHaveBeenCalledTimes(1);
      expect(mock.show).toHaveBeenCalledTimes(1);
    } finally { confirm.mockRestore(); }
  });

  it('does not render a genuine empty statement during a pending read or a settled failure; retry settles empty', async () => {
    const pending = defer();
    render(page());
    expect(screen.getByText('Loading branch dining areas…')).toBeVisible();
    expect(screen.queryByText('No areas or tables yet')).not.toBeInTheDocument();
    await act(async () => pending({ data: null, error: { message: 'fixture network error' } }));
    expect(screen.queryByText('Loading branch dining areas…')).not.toBeInTheDocument();
    expect(screen.queryByText('No areas or tables yet')).not.toBeInTheDocument();
    const retry = defer();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await act(async () => retry({ data: [], error: null }));
    expect(screen.getByText('No areas or tables yet')).toBeVisible();
    for (const fn of [mock.rename,mock.create,mock.drawing,mock.photo]) expect(fn).not.toHaveBeenCalled();
  });
});
