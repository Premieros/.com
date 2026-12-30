import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ReportsShowcase } from '@/features/reporting/components/ReportsShowcase';
import { DashboardDataPage } from '@/features/dashboard/pages/DashboardDataPage';

const { loadSnapshot, selectedBranches, branchCurrency, tenant, tableReads, readFinance, readPriority, readBalances } = vi.hoisted(() => ({
  selectedBranches: ['branch-1'],
  tenant: { name: null as string | null, actor: 'actor-1', branchId: 'branch-1', branchIds: null as string[] | null, allMetrics: false, settingsLoading: false },
  tableReads: new Map<string, Promise<{ data: unknown[] | null; count: number | null; error: unknown }>>(),
  readFinance: vi.fn(async () => ({ data: null, error: { message: 'fixture unavailable' } })),
  readPriority: vi.fn(async () => ({ value: null as number | null, incomplete: true })),
  readBalances: vi.fn(async () => ({ credit: { value: null as number | null, incomplete: true }, payables: { value: null as number | null, incomplete: true } })),
  branchCurrency: new Map([['branch-1', 'EGP'], ['branch-2', 'USD']]),
  loadSnapshot: vi.fn(async () => ({
    current: { orders: 3, sales: 250, payments: 190, returns: 0, discounts: 0 },
    previous: { orders: 2, sales: 180, payments: 150, returns: 0, discounts: 0 },
    orderTypes: [{ key: 'takeaway', count: 3 }],
    branches: [],
    recentSales: [],
    topProducts: [],
    currentSeries: [],
    previousSeries: [],
    paymentMethods: [{ branchId: 'branch-1', method: 'cash', total: 190, count: 3 }],
    previousPaymentMethods: [],
  })),
}));

vi.mock('@/api', () => ({ supabase: { from: (table:string) => {
  const query = { select:()=>query, eq:()=>query, in:()=>query, gte:()=>query, lt:()=>query, lte:()=>query, neq:()=>query, order:()=>query, range:()=>query,
    then: (resolve:(value:unknown)=>unknown, reject:(reason:unknown)=>unknown) => (tableReads.get(table) ?? Promise.resolve({ data: [], count: 0, error: null })).then(resolve,reject) };
  return query;
} }, reporting: { getIncomeStatement: readFinance } }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: tenant.actor } }) }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({ lang: 'en' }) }));
vi.mock('@/context/SettingsContext', () => ({
  useSettings: () => ({ loading: tenant.settingsLoading, effectiveSettings: (id?: string) => ({ currency: branchCurrency.get(id ?? 'branch-1') }) }),
}));
vi.mock('@/lib/permissions', () => ({
  useCan: () => (permission: string) => ['sales.view', 'reports.view', 'history.unlimited'].includes(permission) || (tenant.allMetrics && ['purchases.view','expenses.view','inventory.view','reports.financial','reports.costing','pos.view','customers.view'].includes(permission)),
}));
vi.mock('@/lib/useBranchFilter', () => ({ useBranchFilter: () => tenant.branchId }));
vi.mock('@/lib/branchScope', () => {
  return { useBranchScope: () => { const ids=tenant.branchIds ?? selectedBranches; return { selectedBranchIds: ids, organizationBranches: [], scopeKey: ids.join(','), loading: false }; } };
});
vi.mock('@/hooks/useBranches', () => {
  const branches = [{id:'branch-1',name:'Branch One'},{id:'branch-2',name:'Branch Two'}];
  return { useBranches: () => ({ branches, loading: false }) };
});
vi.mock('@/core/modules/OrganizationModulesContext', () => ({
  useOrganizationModules: () => ({
    organizationId: 'org-1',
    organizationName: tenant.name,
    canAccessPath: () => true,
    canAccessModule: () => true,
    runtime: {
      title: { ar: 'Premier', en: 'Premier' },
      description: { ar: '', en: '' },
      recordTypes: tenant.allMetrics ? ['fixture'] : [],
      capabilities: new Set(), navigation: { menuLabels: {} },
      dashboard: { sections: new Set(tenant.allMetrics ? ['sales','purchases','expenses','inventory','finance','orders','business_records'] : ['sales']), quickActions: [] },
      reports: { hidden: new Set(), allowedCategories: null },
    },
  }),
}));
vi.mock('@/core/organizations/businessRuntime', () => ({ businessReportAllowed: () => true, businessFinancialViewAllowed:()=>true }));
vi.mock('@/features/dashboard/services/priorityIndicators', () => ({ loadPriorityIndicator: readPriority, loadOutstandingBalances: readBalances }));
vi.mock('@/features/dashboard/services/dashboardSnapshot', () => ({
  loadDashboardSalesSnapshot: loadSnapshot,
}));
vi.mock('@/features/dashboard/components/DashboardStandbyBar', () => ({
  DashboardStandbyBar: () => null,
}));
vi.mock('@/features/dashboard/components/DashboardSalesChart', () => ({
  DashboardSalesChart: ({ compare }: { compare: boolean }) => <div data-testid="sales-chart" data-compare={compare} />,
}));

function deferred<T>() {
  let resolve!:(value:T)=>void;
  let reject!:(reason:unknown)=>void;
  const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}
function fixtureSnapshot(amount:number, count=3) {
  return {
    current:{orders:count,sales:amount,payments:amount-10,returns:0,discounts:0},
    previous:{orders:0,sales:0,payments:0,returns:0,discounts:0},
    orderTypes:[{key:'takeaway',count}],branches:[],recentSales:[],topProducts:[],currentSeries:[],previousSeries:[],
    paymentMethods:[{branchId:'branch-1',method:'cash',total:amount-10,count}],previousPaymentMethods:[],
  };
}
describe('dashboard workspace controls', () => {
  it('uses the organization name rather than the business profile for its header', () => {
    tenant.name = 'CRAFTY';
    try {
      const view = render(<MemoryRouter><DashboardDataPage /></MemoryRouter>);
      expect(screen.getByRole('heading', { name: 'CRAFTY' })).toBeVisible();
      expect(screen.queryByRole('heading', { name: 'Premier Dashboard' })).not.toBeInTheDocument();
      tenant.name = null;
      view.rerender(<MemoryRouter><DashboardDataPage /></MemoryRouter>);
      expect(screen.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
    } finally {
      tenant.name = null;
      loadSnapshot.mockClear();
    }
  });

  it('selects an analysis, expands it, compares periods and opens a scoped report without refetching on presentation changes', async () => {
    render(<MemoryRouter initialEntries={['/dashboard?range=week']}><DashboardDataPage /></MemoryRouter>);

    const chart = await screen.findByTestId('sales-chart');
    fireEvent.click(screen.getByRole('button', { name: 'Compare previous period' }));
    expect(chart).toHaveAttribute('data-compare', 'true');

    fireEvent.click(screen.getByTestId('kpi-orders'));
    expect(screen.getByTestId('kpi-orders')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('heading', { name: 'Orders by type' })).toBeVisible();
    expect(screen.getByText('Takeaway')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open report' })).toHaveAttribute(
      'href', expect.stringMatching(/^\/reports\/view\?type=detailed_invoices&from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}$/),
    );

    const expand = screen.getByRole('button', { name: 'Expand view' });
    expand.focus();
    fireEvent.click(expand);
    expect(screen.getByRole('dialog', { name: 'Orders by type' })).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(expand).toHaveFocus();

    expect(screen.getByTestId('kpi-net-payments')).toHaveTextContent('Net collected');
    expect(screen.getByTestId('kpi-net-payments')).toHaveTextContent('190');
    fireEvent.click(screen.getByTestId('kpi-net-payments'));
    expect(screen.getByRole('heading', { name: 'Net payments by method' })).toBeVisible();
    expect(screen.getByText('Cash')).toBeVisible();
    expect(loadSnapshot).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /^Month$/ }));
    await waitFor(() => expect(loadSnapshot).toHaveBeenCalledTimes(2));
  });

  it('shows a verified empty period as zero for amounts and order count', async () => {
    const empty = { orders: 0, sales: 0, payments: 0, returns: 0, discounts: 0 };
    loadSnapshot.mockResolvedValueOnce({
      current: empty, previous: empty, orderTypes: [], branches: [], recentSales: [], topProducts: [],
      currentSeries: [], previousSeries: [], paymentMethods: [], previousPaymentMethods: [],
    });
    render(<MemoryRouter initialEntries={['/dashboard?range=week']}><DashboardDataPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('kpi-net-sales')).toHaveTextContent('0.00'));
    expect(screen.getByTestId('kpi-net-payments')).toHaveTextContent('0.00');
    expect(screen.getByTestId('kpi-orders')).toHaveTextContent('0');
    expect(screen.getByTestId('kpi-orders')).not.toHaveTextContent('Unavailable');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('does not display sales figures when the authoritative snapshot is unavailable', async () => {
    loadSnapshot.mockRejectedValueOnce(new Error('missing branch'));
    render(<MemoryRouter initialEntries={['/dashboard?range=week']}><DashboardDataPage /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent('completeness could not be confirmed');
    expect(screen.getByTestId('kpi-net-sales')).toHaveTextContent('Unavailable');
    expect(screen.getByTestId('dashboard-operational-overview')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open report' })).toBeVisible();
    expect(screen.queryByTestId('sales-chart')).not.toBeInTheDocument();
  });

  it('does not show summed money as a single currency when branches differ, but keeps counts and detail links', async () => {
    selectedBranches.push('branch-2');
    try {
      render(<MemoryRouter initialEntries={['/dashboard?range=week']}><DashboardDataPage /></MemoryRouter>);
      expect((await screen.findAllByText('Amounts cannot be combined across missing or different currencies.')).length).toBeGreaterThan(0);
      await waitFor(() => expect(screen.getByTestId('kpi-orders')).toHaveTextContent('3'));
      expect(screen.getByTestId('kpi-net-sales')).toHaveTextContent('Unavailable');
      expect(screen.getByTestId('kpi-net-payments')).toHaveTextContent('Unavailable');
      expect(screen.getByTestId('kpi-orders')).toHaveTextContent('3');
      expect(screen.getByRole('link', { name: 'Open report' })).toBeVisible();
      expect(screen.queryByTestId('sales-chart')).not.toBeInTheDocument();
    } finally {
      selectedBranches.pop();
    }
  });

  it('shows pending rather than unavailable or zero, retains same-scope verified values on refresh, and settles a real failure', async () => {
    const first=deferred<ReturnType<typeof fixtureSnapshot>>();
    const retry=deferred<ReturnType<typeof fixtureSnapshot>>();
    loadSnapshot.mockImplementationOnce(()=>first.promise).mockImplementationOnce(()=>retry.promise);
    render(<MemoryRouter initialEntries={['/dashboard?range=week']}><DashboardDataPage /></MemoryRouter>);
    for(const id of ['kpi-net-sales','kpi-orders','kpi-net-payments','kpi-average-order','kpi-discounts','kpi-returns']) {
      expect(screen.getByTestId(id)).toHaveTextContent('Loading…');
      expect(screen.getByTestId(id)).not.toHaveTextContent('Unavailable');
    }
    await act(async()=>{first.resolve(fixtureSnapshot(250));});
    await waitFor(()=>expect(screen.getByTestId('kpi-net-sales')).toHaveTextContent('250'));
    fireEvent.click(screen.getByRole('button',{name:'Refresh'}));
    expect(screen.getByTestId('kpi-net-sales')).toHaveTextContent('250');
    expect(screen.getByTestId('kpi-orders')).toHaveTextContent('3');
    await act(async()=>{retry.reject(new Error('fixture failure'));});
    expect(screen.getByTestId('kpi-net-sales')).toHaveTextContent('Unavailable');
    expect(screen.getByTestId('kpi-net-sales')).not.toHaveTextContent('Loading…');
    expect(screen.getByRole('alert')).toHaveTextContent('completeness could not be confirmed');
  });

  it('does not display prior branch or actor figures while the exact new scope is pending', async () => {
    const a=deferred<ReturnType<typeof fixtureSnapshot>>();
    const b=deferred<ReturnType<typeof fixtureSnapshot>>();
    const anotherActor=deferred<ReturnType<typeof fixtureSnapshot>>();
    loadSnapshot.mockImplementationOnce(()=>a.promise).mockImplementationOnce(()=>b.promise).mockImplementationOnce(()=>anotherActor.promise);
    const view=render(<MemoryRouter initialEntries={['/dashboard?range=week']}><DashboardDataPage /></MemoryRouter>);
    try {
      tenant.branchId='branch-2';tenant.branchIds=['branch-2'];
      view.rerender(<MemoryRouter initialEntries={['/dashboard?range=week']}><DashboardDataPage /></MemoryRouter>);
      await waitFor(()=>expect(loadSnapshot).toHaveBeenCalledWith(expect.objectContaining({branchIds:['branch-2']})));
      await act(async()=>{a.resolve(fixtureSnapshot(111));});
      expect(screen.getByTestId('kpi-net-sales')).toHaveTextContent('Loading…');
      expect(screen.getByTestId('kpi-net-sales')).not.toHaveTextContent('111');
      await act(async()=>{b.resolve(fixtureSnapshot(420));});
      await waitFor(()=>expect(screen.getByTestId('kpi-net-sales')).toHaveTextContent('420'));
      tenant.actor='actor-2';
      view.rerender(<MemoryRouter initialEntries={['/dashboard?range=week']}><DashboardDataPage /></MemoryRouter>);
      expect(screen.getByTestId('kpi-net-sales')).toHaveTextContent('Loading…');
      expect(screen.getByTestId('kpi-net-sales')).not.toHaveTextContent('420');
      await act(async()=>{anotherActor.resolve(fixtureSnapshot(730));});
      await waitFor(()=>expect(screen.getByTestId('kpi-net-sales')).toHaveTextContent('730'));
    } finally {
      view.unmount();tenant.branchId='branch-1';tenant.branchIds=null;tenant.actor='actor-1';
    }
  });

  it('does not relabel a retained amount when the same branch currency changes before the new metric settles', async () => {
    const next=deferred<ReturnType<typeof fixtureSnapshot>>();
    loadSnapshot.mockResolvedValueOnce(fixtureSnapshot(315)).mockImplementationOnce(()=>next.promise);
    const view=render(<MemoryRouter initialEntries={['/dashboard?range=week']}><DashboardDataPage /></MemoryRouter>);
    try {
      await waitFor(()=>expect(screen.getByTestId('kpi-net-sales')).toHaveTextContent('315'));
      branchCurrency.set('branch-1','USD');
      view.rerender(<MemoryRouter initialEntries={['/dashboard?range=week']}><DashboardDataPage /></MemoryRouter>);
      expect(screen.getByTestId('kpi-net-sales')).toHaveTextContent('Loading…');
      expect(screen.getByTestId('kpi-net-sales')).not.toHaveTextContent('315');
      await act(async()=>{next.resolve(fixtureSnapshot(62));});
      await waitFor(()=>expect(screen.getByTestId('kpi-net-sales')).toHaveTextContent('62'));
    } finally { view.unmount();branchCurrency.set('branch-1','EGP'); }
  });

  it('settles each independent metric honestly while unrelated sales and expenses are still pending', async () => {
    tenant.allMetrics=true;
    const sales=deferred<ReturnType<typeof fixtureSnapshot>>();
    const expense=deferred<{data:unknown[]|null;count:number|null;error:unknown}>();
    loadSnapshot.mockImplementationOnce(()=>sales.promise);
    tableReads.set('purchases',Promise.resolve({data:null,count:null,error:{message:'fixture read failed'}}));
    tableReads.set('expenses',expense.promise);
    try {
      const view=render(<MemoryRouter initialEntries={['/dashboard?range=week']}><DashboardDataPage /></MemoryRouter>);
      try {
        expect(screen.getByTestId('kpi-purchases')).toHaveTextContent('Loading…');
        expect(screen.getByTestId('kpi-expenses')).toHaveTextContent('Loading…');
        expect(screen.getByTestId('kpi-accounting-expenses')).toHaveTextContent('Loading…');
        expect(screen.getByTestId('kpi-low-stock-count')).toHaveTextContent('Loading…');
        expect(screen.getByTestId('kpi-consumption-value')).toHaveTextContent('Loading…');
        expect(screen.getByTestId('kpi-customer-credit')).toHaveTextContent('Loading…');
        await waitFor(()=>expect(screen.getByTestId('kpi-purchases')).toHaveTextContent('Unavailable'));
        expect(screen.getByTestId('kpi-expenses')).toHaveTextContent('Loading…');
        expect(screen.getByTestId('kpi-net-sales')).toHaveTextContent('Loading…');
        await act(async()=>{expense.resolve({data:[{amount:17,branch_id:'branch-1',status:'posted'}],count:1,error:null});});
        await waitFor(()=>expect(screen.getByTestId('kpi-expenses')).toHaveTextContent('17'));
        expect(screen.getByTestId('kpi-purchases')).toHaveTextContent('Unavailable');
        await act(async()=>{sales.resolve(fixtureSnapshot(250));});
      } finally { view.unmount(); }
    } finally {tenant.allMetrics=false;tableReads.clear();}
  });

});

describe('reports overview interactions', () => {
  it('explains nonzero accounting revenue when the sales register has no visible invoices', async () => {
    const empty = { orders: 0, sales: 0, payments: 0, returns: 0, discounts: 0 };
    loadSnapshot.mockResolvedValueOnce({
      current: empty, previous: empty, orderTypes: [], branches: [], recentSales: [],
      topProducts: [], currentSeries: [], previousSeries: [], paymentMethods: [], previousPaymentMethods: [],
    });
    render(<MemoryRouter><ReportsShowcase isAr={false} allowedReportTypes={new Set(['sales', 'sales_by_payment'])}
      from="2026-11-08" to="2026-12-07" hasAuthorizedBranches canViewIncome verifiedIncome={{
        scopeKey: 'branch-1', from: '2026-11-08', to: '2026-12-07', currency: 'EGP',
        values: { revenue: 38, discount: 0, net_revenue: 38, cogs: 4, gross_profit: 34, expenses: 0, net_income: 34 },
      }} /></MemoryRouter>);

    const notice = await screen.findByTestId('reports-revenue-without-invoices');
    expect(notice).toHaveTextContent(/38.*returned no invoices/);
    expect(screen.getByTestId('overview-kpi-sales')).toHaveTextContent('0.00');
    expect(screen.getByTestId('overview-kpi-net')).toHaveTextContent('34.00');
    expect(screen.queryByTestId('report-shortcut-payment')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Income statement' })).toHaveAttribute(
      'href', '/reports/view?section=financial&view=income&from=2026-11-08&to=2026-12-07',
    );
  });

  it('keeps invoice counts and payment amounts distinct while switching analyses locally', async () => {
    loadSnapshot.mockClear();
    render(<MemoryRouter><ReportsShowcase isAr={false} allowedReportTypes={new Set(['sales', 'sales_by_payment', 'detailed_invoices'])}
      from="2026-11-19" to="2026-11-25" hasAuthorizedBranches verifiedIncome={null} /></MemoryRouter>);

    expect(await screen.findByText('Cash')).toBeVisible();
    expect(screen.getByText('Takeaway')).toBeVisible();

    expect(screen.getByTestId('overview-kpi-orders')).toHaveAttribute('href', '/reports/view?type=detailed_invoices&from=2026-11-19&to=2026-11-25');
    expect(screen.getByTestId('report-detail-shortcut-payment')).toHaveAttribute('href', '/reports/view?type=sales_by_payment&from=2026-11-19&to=2026-11-25');
    expect(screen.getByTestId('overview-kpi-net').tagName).toBe('DIV');
    fireEvent.click(screen.getByRole('button', { name: 'Focus chart: Orders by type' }));
    expect(screen.getByRole('button', { name: 'Focus chart: Orders by type' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Takeaway')).toBeVisible();
    expect(screen.queryByText('Cash')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'All analyses' }));
    fireEvent.click(screen.getByRole('button', { name: 'Focus chart: Net payments by method' }));
    expect(screen.getByText('Cash')).toBeVisible();
    expect(screen.queryByText('Takeaway')).toBeNull();
    expect(loadSnapshot).toHaveBeenCalledTimes(1);
  });
});
