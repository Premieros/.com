import { Link, useSearchParams } from 'react-router-dom';
import { canEmbedCenterPage, CenterPageContent } from './CenterPageContent';
import { EmbeddedCenterPage } from './EmbeddedCenterPage';
import { WorkspaceScrollRow } from '@/components/WorkspaceToolbar';
import { useLanguage } from '../../context/LanguageContext';
import type { LucideIcon } from 'lucide-react';
import { APP_ROUTES } from '@/core/navigation/routes';
import { useOrganizationModules } from '@/core/modules/OrganizationModulesContext';
import { moduleForPath } from '@/core/modules/module.config';

export type CenterTileItem = {
  id: string;
  accent?: 'primary' | 'purchase' | 'inventory' | 'finance' | 'alert' | 'system' | 'neutral';
  labelKey?: string;
  ar?: string;
  en?: string;
  descriptionAr?: string;
  descriptionEn?: string;
  route: string;
  inlineSearch?: Readonly<Record<string, string>>;
  permission?: boolean;
  icon: LucideIcon;
  badge?: string;
};

type CenterTileProps = {
  item: CenterTileItem;
  testIdPrefix: string;
  inline?: boolean;
  selected?: boolean;
};

/** Compact navigation tab: every center opens its pages by clicking the top row. */
export function CenterTile({ item, testIdPrefix, inline = false, selected = false }: CenterTileProps) {
  const { lang } = useLanguage();
  const ar = lang === 'ar';
  const Icon = item.icon;
  const label = (ar ? item.ar ?? item.en : item.en ?? item.ar) || item.id;
  const description = ar ? item.descriptionAr : item.descriptionEn;
  const inlineParams = inline ? new URLSearchParams({ ...item.inlineSearch, page: item.route }) : null;

  return (
    <Link
      data-testid={`${testIdPrefix}-${item.id}`}
      to={inlineParams ? `?${inlineParams.toString()}` : { pathname: item.route, search: item.inlineSearch ? new URLSearchParams(item.inlineSearch).toString() : undefined }}
      title={description || label}
      aria-current={selected ? 'page' : undefined}
      className={
        `premier-center-tab inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1.5 text-[13px] font-semibold transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-ring ${selected
          ? 'bg-ui-text text-ui-surface shadow-ui-sm'
          : 'text-ui-muted hover:bg-ui-surface hover:text-ui-text'}`
      }
    >
      <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
      <span>{label}</span>
      {item.badge && <span className="rounded-full bg-ui-page-alt px-2 py-0.5 text-xs">{item.badge}</span>}
    </Link>
  );
}

// Opt-in styling only for known reviewed screens. Never apply it to
// embedded POS/live operations, kitchen stations, or general settings.
const reviewedContent = new Set<string>([
  APP_ROUTES.stockHealth, APP_ROUTES.stockBalances, APP_ROUTES.warehouses,
  APP_ROUTES.inventoryLedger, APP_ROUTES.transfers, APP_ROUTES.stockCounts,
  APP_ROUTES.inventoryBatches, APP_ROUTES.lowStockAlerts, APP_ROUTES.stockValuation,
  APP_ROUTES.wasteCenter, APP_ROUTES.purchases, APP_ROUTES.purchaseRequests,
  APP_ROUTES.rfqs, APP_ROUTES.receiving, APP_ROUTES.customers, APP_ROUTES.suppliers,
  APP_ROUTES.businessRecords, APP_ROUTES.treasury, APP_ROUTES.accounts, APP_ROUTES.openingBalances,
  APP_ROUTES.journal, APP_ROUTES.payments, APP_ROUTES.reconciliation, APP_ROUTES.employeeReceivables,
  APP_ROUTES.expenses, APP_ROUTES.sales, APP_ROUTES.shifts, APP_ROUTES.costingCenter,
  APP_ROUTES.reports, APP_ROUTES.financialReports, APP_ROUTES.branches, APP_ROUTES.users,
  APP_ROUTES.permissions, APP_ROUTES.approvals, APP_ROUTES.auditLog, APP_ROUTES.systemHealth,
  APP_ROUTES.importExport, APP_ROUTES.integrations,
]);

type CenterGridProps = {
  items: CenterTileItem[];
  testIdPrefix: string;
  columns?: 2 | 3 | 4;
};

/** Retain the existing component API so every center gets the same tab row. */
export function CenterGrid({ items, testIdPrefix }: CenterGridProps) {
  const { canAccessModule, canAccessPath } = useOrganizationModules();
  const { lang } = useLanguage();
  const [params] = useSearchParams();
  const visibleItems = items.filter(
    item => item.permission !== false && canAccessModule(moduleForPath(item.route)) && canAccessPath(item.route),
  );

  const selectedRoute = params.get('page');
  const firstEmbeddable = visibleItems.find(item => canEmbedCenterPage(item.route));
  const routeItems = visibleItems.filter(item => item.route === selectedRoute && canEmbedCenterPage(item.route));
  const selected = routeItems.find(item => item.inlineSearch && Object.entries(item.inlineSearch).every(([key, value]) => params.get(key) === value))
    ?? routeItems.find(item => !item.inlineSearch) ?? routeItems[0] ?? firstEmbeddable;
  return (
    <div className="premier-center-frame overflow-hidden rounded-[22px] border border-ui-border bg-ui-surface shadow-ui">
    <nav
      aria-label={lang === 'ar' ? 'صفحات المركز' : 'Center pages'}
      data-testid={`${testIdPrefix}-navigation`}
      className="premier-center-navigation w-full border-b border-ui-border bg-ui-surface px-3 py-2.5"
    >
      <WorkspaceScrollRow className="premier-center-tabs" activePath={params.toString()}>
        {visibleItems.map(item => (
          <CenterTile key={item.id} item={item} selected={selected?.id === item.id} inline={canEmbedCenterPage(item.route)} testIdPrefix={testIdPrefix} />
        ))}
      </WorkspaceScrollRow>
      {visibleItems.length === 0 && (
        <p className="px-3 py-2 text-sm text-ui-muted">
          {lang === 'ar' ? 'لا توجد صفحات متاحة لصلاحياتك الحالية' : 'No pages available with your current permissions'}
        </p>
      )}
    </nav>
    {selected && <section data-premier-fluid-workspace={reviewedContent.has(selected.route) ? "true" : undefined} aria-label={lang === 'ar' ? 'محتوى الشاشة المحددة' : 'Selected page content'} className="premier-center-content min-w-0 px-3 pb-3 pt-2 sm:px-4"><EmbeddedCenterPage><CenterPageContent route={selected.route} /></EmbeddedCenterPage></section>}
    </div>
  );
}
