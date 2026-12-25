import { useLayoutEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const runtimeMocks = vi.hoisted(() => {
  let activeBranchId = 'branch-restaurant';
  const signedIn = { id: 'super-admin-user', role: 'super_admin', branch_id: 'branch-restaurant' };
  let user: typeof signedIn | null = signedIn;
  let denyRuntime = false;

  const branches = [
    { id: 'branch-restaurant', name: 'Restaurant', organization_id: 'org-restaurant' },
    { id: 'branch-tourism', name: 'Tourism', organization_id: 'org-tourism' },
  ];

  const moduleCatalog: Record<string, Array<{ feature_key: string; enabled: boolean }>> = {
    'org-restaurant': [
      { feature_key: 'pos', enabled: true },
      { feature_key: 'catalog', enabled: true },
      { feature_key: 'kds', enabled: true },
    ],
    'org-tourism': [
      { feature_key: 'pos', enabled: false },
      { feature_key: 'catalog', enabled: true },
      { feature_key: 'kds', enabled: false },
    ],
  };

  const profiles = {
    'org-restaurant': {
      name: 'Northern Hospitality',
      business_type: 'restaurant',
      business_profile: {
        preset_key: 'restaurant',
        capabilities: ['tables', 'kds'],
        runtime_fields: [],
        record_types: [],
      },
    },
    'org-tourism': {
      name: 'Travel Group',
      business_type: 'tourism',
      business_profile: {
        preset_key: 'tourism',
        capabilities: ['bookings'],
        runtime_fields: [
          { entity: 'customer', key: 'passport_number', ar: 'جواز', en: 'Passport', type: 'text' },
        ],
        record_types: [
          { key: 'booking', ar: 'حجز', en: 'Booking', customerRequired: true },
        ],
      },
    },
  } as const;

  const supabase = {
    rpc: vi.fn(async (name: string, args: { p_organization_id?: string; p_branch_id?: string }) => {
      if (name === 'get_branch_business_runtime') {
        const org = branches.find(b => b.id === args.p_branch_id)?.organization_id;
        return denyRuntime ? { data: null, error: { code: '42501', message: 'BRANCH_ACCESS_DENIED' } }
          : { data: profiles[org as keyof typeof profiles] || null, error: null };
      }
      return { data: moduleCatalog[args.p_organization_id ?? ''] || [], error: null };
    }),
    from: vi.fn(() => ({
      select: () => ({
        eq: (_column: string, organizationId: string) => ({
          maybeSingle: async () => ({
            data: profiles[organizationId as keyof typeof profiles] || null,
            error: null,
          }),
        }),
      }),
    })),
  };

  return {
    branches,
    supabase,
    get user() { return user; },
    setSignedIn(value: boolean) { user = value ? signedIn : null; },
    setOwner() { user = { id: 'branch-owner', role: 'owner', branch_id: 'branch-restaurant' }; },
    setDenied(value: boolean) { denyRuntime = value; },
    get activeBranchId() {
      return activeBranchId;
    },
    setActiveBranchId(value: string) {
      activeBranchId = value;
    },
  };
});

vi.mock('@/api', () => ({ supabase: runtimeMocks.supabase }));
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({
    user: runtimeMocks.user,
  }),
}));
vi.mock('@/hooks/useBranches', () => ({
  useBranches: () => ({
    branches: runtimeMocks.branches,
    loading: false,
  }),
}));
vi.mock('@/lib/useBranchFilter', () => ({
  useBranchFilter: () => runtimeMocks.activeBranchId,
}));

import {
  OrganizationModulesProvider,
  useOrganizationModules,
} from '@/core/modules/OrganizationModulesContext';

function Probe() {
  const runtime = useOrganizationModules();
  return (
    <div>
      <span data-testid="org">{runtime.organizationId || ''}</span>
      <span data-testid="org-name">{runtime.organizationName || ""}</span>
      <span data-testid="type">{runtime.businessType || ''}</span>
      <span data-testid="pos">{String(runtime.canAccessModule('pos'))}</span>
      <span data-testid="tables">{String(runtime.hasCapability('tables'))}</span>
      <span data-testid="kds">{String(runtime.canAccessModule('kds'))}</span>
      <span data-testid="records">{String(runtime.businessProfile?.record_types?.[0]?.key || '')}</span>
    </div>
  );
}

describe('organization runtime switching', () => {
  beforeEach(() => {
    localStorage.clear();
    runtimeMocks.setSignedIn(true);
    runtimeMocks.setDenied(false);
    runtimeMocks.setActiveBranchId('branch-restaurant');
    runtimeMocks.supabase.rpc.mockClear();
    runtimeMocks.supabase.from.mockClear();
  });

  it('waits for the authenticated organization catalog on the first signed-in render', async () => {
    runtimeMocks.setSignedIn(false);
    const snapshots: Array<{ loading: boolean; catalog: boolean }> = [];
    function RoutePermissionProbe() {
      const { loading, canAccessModule } = useOrganizationModules();
      const catalog = canAccessModule('catalog');
      const signedIn = Boolean(runtimeMocks.user);
      useLayoutEffect(() => {
        if (signedIn) snapshots.push({ loading, catalog });
      }, [loading, catalog, signedIn]);
      return <div data-testid="access">{loading ? 'loading' : catalog ? 'allowed' : 'denied'}</div>;
    }
    const renderScope = () => <OrganizationModulesProvider><RoutePermissionProbe /></OrganizationModulesProvider>;
    const view = render(renderScope());
    expect(screen.getByTestId('access')).toHaveTextContent('denied');
    runtimeMocks.setSignedIn(true);
    view.rerender(renderScope());
    await waitFor(() => expect(screen.getByTestId('access')).toHaveTextContent('allowed'));
    expect(snapshots[0]).toEqual({ loading: true, catalog: false });
    expect(snapshots).not.toContainEqual({ loading: false, catalog: false });
  });

  it('makes a super admin runtime follow the selected organization instead of enabling everything globally', async () => {
    const view = render(
      <OrganizationModulesProvider>
        <Probe />
      </OrganizationModulesProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('org')).toHaveTextContent('org-restaurant');
      expect(screen.getByTestId('type')).toHaveTextContent('restaurant');
      expect(screen.getByTestId('org-name')).toHaveTextContent('Northern Hospitality');
      expect(screen.getByTestId('pos')).toHaveTextContent('true');
      expect(screen.getByTestId('kds')).toHaveTextContent('true');
    });

    runtimeMocks.setActiveBranchId('branch-tourism');
    view.rerender(
      <OrganizationModulesProvider>
        <Probe />
      </OrganizationModulesProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('org')).toHaveTextContent('org-tourism');
      expect(screen.getByTestId('type')).toHaveTextContent('tourism');
      expect(screen.getByTestId('org-name')).toHaveTextContent('Travel Group');
      expect(screen.getByTestId('pos')).toHaveTextContent('false');
      expect(screen.getByTestId('kds')).toHaveTextContent('false');
      expect(screen.getByTestId('records')).toHaveTextContent('booking');
    });

    expect(runtimeMocks.supabase.rpc).toHaveBeenCalledWith(
      'get_organization_module_catalog',
      { p_organization_id: 'org-tourism' },
    );
  });
  it('resolves a branch-only owner to the same restaurant controls without an organization table read', async () => {
    runtimeMocks.setOwner();
    render(<OrganizationModulesProvider><Probe /></OrganizationModulesProvider>);
    await waitFor(() => {
      expect(screen.getByTestId('type')).toHaveTextContent('restaurant');
      expect(screen.getByTestId('tables')).toHaveTextContent('true');
      expect(screen.getByTestId('kds')).toHaveTextContent('true');
    });
    expect(runtimeMocks.supabase.rpc).toHaveBeenCalledWith('get_branch_business_runtime', { p_branch_id: 'branch-restaurant' });
    expect(runtimeMocks.supabase.from).not.toHaveBeenCalled();
  });

  it('does not reuse another user’s restaurant cache after explicit denial', async () => {
    const app = () => <OrganizationModulesProvider><Probe /></OrganizationModulesProvider>;
    const view = render(app());
    await waitFor(() => expect(screen.getByTestId('type')).toHaveTextContent('restaurant'));
    runtimeMocks.setOwner();
    runtimeMocks.setDenied(true);
    view.rerender(app());
    await waitFor(() => {
      expect(screen.getByTestId('type')).toBeEmptyDOMElement();
      expect(screen.getByTestId('org-name')).toBeEmptyDOMElement();
      expect(screen.getByTestId('pos')).toHaveTextContent('false');
    });
  });
});
