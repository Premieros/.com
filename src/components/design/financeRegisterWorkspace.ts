import { APP_ROUTES } from '@/core/navigation/routes';

// Finance presentation only. The mixed finance center, operations/shifts,
// reports, POS, sales and print/device settings are deliberately excluded.
export const FINANCE_REGISTER_ROUTES: readonly string[] = [
  APP_ROUTES.treasury, APP_ROUTES.expenses, APP_ROUTES.payments,
  APP_ROUTES.openingBalances, APP_ROUTES.accounts, APP_ROUTES.journal,
  APP_ROUTES.reconciliation, APP_ROUTES.employeeReceivables, APP_ROUTES.costingCenter,
];

export function isFinanceRegisterWorkspace(pathname: string): boolean {
  return FINANCE_REGISTER_ROUTES.includes(pathname);
}
