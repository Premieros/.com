import { BarChart3, BookOpenText, Calculator, CircleDollarSign, ClipboardList, Landmark, ReceiptText, Scale, WalletCards } from 'lucide-react';
import { PageHeader } from '@/components/PageHeader';
import { IncomingChequeRegister } from '../components/IncomingChequeRegister';
import { IncomingChequeRuntime, type IsolatedChequeRuntimeConfig } from '../components/IncomingChequeRuntime';
import type { IncomingChequeLoader } from '../services/incomingChequeRead';
import { ErpAgentReadinessPanel } from '../components/ErpAgentReadinessPanel';
import { CenterGrid, type CenterTileItem } from '@/components/design/CenterTile';
import { useLanguage } from '@/context/LanguageContext';
import { useCan } from '@/lib/permissions';
import { moduleForRoute } from '@/core/modules/module.config';
import { APP_ROUTES } from '@/core/navigation/routes';
import { useOrganizationModules } from '@/core/modules/OrganizationModulesContext';

export function FinanceCenterPage({ isolatedIncomingChequeLoader, isolatedIncomingChequeRuntime }: { isolatedIncomingChequeLoader?: IncomingChequeLoader; isolatedIncomingChequeRuntime?: IsolatedChequeRuntimeConfig } = {}) {
  const { lang } = useLanguage();
  const can = useCan();
  const { runtime, canAccessPath, canAccessModule } = useOrganizationModules();
  const ar = lang === 'ar';
  const canOpenPayments = can('accounts.view') && canAccessPath(APP_ROUTES.payments)
    && canAccessModule(moduleForRoute(APP_ROUTES.payments));

  const actions: CenterTileItem[] = [
    { id: 'treasury', ar: 'الخزينة', en: 'Treasury', descriptionAr: 'حركة النقد والبنك والتحويلات اليومية.', descriptionEn: 'Cash, bank and treasury transfers.', route: APP_ROUTES.treasury, permission: can('accounts.view') && canAccessPath(APP_ROUTES.treasury), icon: WalletCards, accent: 'finance' },
    { id: 'accounts', ar: 'دليل الحسابات', en: 'Chart of Accounts', descriptionAr: 'الحسابات الرئيسية والفرعية المستخدمة في القيود.', descriptionEn: 'Manage the accounting chart and account structure.', route: APP_ROUTES.accounts, permission: can('accounts.view') && canAccessPath(APP_ROUTES.accounts), icon: BookOpenText, accent: 'finance' },
    { id: 'opening-balances', ar: 'الأرصدة الافتتاحية', en: 'Opening Balances', descriptionAr: 'مراجعة قيم افتتاح المخزون وترحيل القيد الافتتاحي مرة واحدة لكل فرع.', descriptionEn: 'Preview inventory opening values and post a one-time journal by branch.', route: APP_ROUTES.openingBalances, permission: can('accounts.view') && canAccessPath(APP_ROUTES.openingBalances), icon: BookOpenText, accent: 'finance' },
    { id: 'journal', ar: 'القيود اليومية', en: 'Journal', descriptionAr: 'عرض ومراجعة القيود المحاسبية.', descriptionEn: 'Review accounting journal entries.', route: APP_ROUTES.journal, permission: can('accounts.view') && canAccessPath(APP_ROUTES.journal), icon: ClipboardList, accent: 'finance' },
    { id: 'collections', ar: 'تحصيل العملاء', en: 'Customer Collections', descriptionAr: 'أرصدة العملاء وحركات التحصيل.', descriptionEn: 'Customer balances and collections.', route: APP_ROUTES.payments, permission: canOpenPayments, icon: CircleDollarSign, accent: 'finance' },
    { id: 'supplier-payments', ar: 'سداد الموردين', en: 'Supplier Payments', descriptionAr: 'مستحقات الموردين وحركات السداد.', descriptionEn: 'Supplier balances and payments.', route: APP_ROUTES.payments, inlineSearch: { view: 'ap' }, permission: canOpenPayments, icon: WalletCards, accent: 'finance' },
    { id: 'reconciliation', ar: 'التسويات البنكية', en: 'Reconciliation', descriptionAr: 'مطابقة حركة البنك مع القيود المسجلة.', descriptionEn: 'Reconcile bank activity with recorded entries.', route: APP_ROUTES.reconciliation, permission: can('accounts.view') && canAccessPath(APP_ROUTES.reconciliation), icon: Scale, accent: 'finance' },
    { id: 'employee-receivables', ar: 'ذمم الموظفين', en: 'Employee Receivables', descriptionAr: 'متابعة أرصدة ومديونيات الموظفين.', descriptionEn: 'Track employee balances and receivables.', route: APP_ROUTES.employeeReceivables, permission: can('accounts.view') && canAccessPath(APP_ROUTES.employeeReceivables), icon: Landmark, accent: 'finance' },
    { id: 'expenses', ar: 'المصروفات', en: 'Expenses', descriptionAr: 'تسجيل ومراجعة مصروفات الفروع.', descriptionEn: 'Record and review branch expenses.', route: APP_ROUTES.expenses, permission: can('expenses.view') && canAccessPath(APP_ROUTES.expenses), icon: ReceiptText, accent: 'alert' },
    { id: 'sales', ar: 'فواتير المبيعات', en: 'Sales', descriptionAr: 'عرض فواتير المبيعات والمرتجعات.', descriptionEn: 'Review sales invoices and returns.', route: APP_ROUTES.sales, permission: can('sales.view') && canAccessPath(APP_ROUTES.sales), icon: BarChart3, accent: 'finance' },
    { id: 'shifts', ar: 'الشفتات', en: 'Shifts', descriptionAr: 'مراجعة الورديات والإغلاق والتقارير المرتبطة.', descriptionEn: 'Review shifts, closing and related reports.', route: APP_ROUTES.shifts, permission: can('shifts.view') && canAccessPath(APP_ROUTES.shifts), icon: ClipboardList, accent: 'system' },
    { id: 'costing', ar: 'التكاليف', en: 'Costing', descriptionAr: 'تكلفة المنتجات والخامات وتحليل الهوامش.', descriptionEn: 'Product/raw cost and margin analysis.', route: APP_ROUTES.costingCenter, permission: can('reports.costing') && canAccessPath(APP_ROUTES.costingCenter), icon: Calculator, accent: 'finance' },
    { id: 'reports', ar: 'التقارير', en: 'Reports', descriptionAr: 'التقارير التشغيلية والمالية الموحدة.', descriptionEn: 'Unified operational and financial reporting.', route: APP_ROUTES.reports, permission: (can('reports.view') || can('reports.financial')) && canAccessPath(APP_ROUTES.reports), icon: BarChart3, accent: 'finance' },
  ];

  return (
    <div className="space-y-6">
      <PageHeader title={runtime.navigation.menuLabels['finance-center']?.[ar ? 'ar' : 'en'] || (ar ? 'المركز المالي' : 'Finance Center')} subtitle={ar ? `الحسابات والتدفقات المالية المرتبطة بنشاط ${runtime.title.ar}.` : `Finance and accounting flows for the active ${runtime.title.en} profile.`} />
      <CenterGrid items={actions} testIdPrefix="finance-center" columns={4} />
      {canOpenPayments && (isolatedIncomingChequeRuntime ? <IncomingChequeRuntime config={isolatedIncomingChequeRuntime} /> : isolatedIncomingChequeLoader ? <IncomingChequeRegister load={isolatedIncomingChequeLoader} /> : null)}
      <ErpAgentReadinessPanel />
    </div>
  );
}
