import { describe, expect, it } from 'vitest';
import { APP_ROUTES } from '@/core/navigation/routes';
import { FINANCE_REGISTER_ROUTES, isFinanceRegisterWorkspace } from '@/components/design/financeRegisterWorkspace';
import { isCatalogSupplyWorkspace } from '@/components/design/catalogSupplyWorkspace';

describe('finance register presentation scope', () => {
  it('matches only the nine explicit finance routes and no catalog routes', () => {
    expect(FINANCE_REGISTER_ROUTES).toHaveLength(9);
    expect(new Set(FINANCE_REGISTER_ROUTES).size).toBe(9);
    for (const path of Object.values(APP_ROUTES)) {
      expect(isFinanceRegisterWorkspace(path), path).toBe(FINANCE_REGISTER_ROUTES.includes(path));
    }
    for (const path of FINANCE_REGISTER_ROUTES) expect(isCatalogSupplyWorkspace(path), path).toBe(false);
    for (const path of ['/finance', '/shifts', '/reports', '/reports/view/id', '/financial-reports', '/sales', '/pos', '/settings/printers']) {
      expect(isFinanceRegisterWorkspace(path), path).toBe(false);
    }
  });
});
