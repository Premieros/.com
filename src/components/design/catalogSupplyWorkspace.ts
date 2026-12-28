import { APP_ROUTES } from '@/core/navigation/routes';

// Visual opt-in only: do not infer membership from a path prefix, role or
// permissions. Reports, sales, POS, printing and settings remain untouched.
export const CATALOG_SUPPLY_WORKSPACE_ROUTES: readonly string[] = [
  APP_ROUTES.products, APP_ROUTES.categories, APP_ROUTES.pricing,
  APP_ROUTES.productModifiers, APP_ROUTES.productModifierOptions,
  APP_ROUTES.rawMaterials, APP_ROUTES.inventoryUnits, APP_ROUTES.production,
  APP_ROUTES.inventoryCenter, APP_ROUTES.inventory, APP_ROUTES.stockBalances,
  APP_ROUTES.stockHealth, APP_ROUTES.warehouses, APP_ROUTES.inventoryLedger,
  APP_ROUTES.transfers, APP_ROUTES.stockCounts, APP_ROUTES.inventoryBatches,
  APP_ROUTES.stockValuation, APP_ROUTES.lowStockAlerts, APP_ROUTES.wasteCenter,
  APP_ROUTES.procurementCenter, APP_ROUTES.purchases, APP_ROUTES.purchaseRequests,
  APP_ROUTES.rfqs, APP_ROUTES.receiving, APP_ROUTES.suppliers,
];

export function isCatalogSupplyWorkspace(pathname: string): boolean {
  return CATALOG_SUPPLY_WORKSPACE_ROUTES.includes(pathname)
    || /^\/products\/[^/]+$/.test(pathname);
}
