# Shared behavior in Premier administration

Use one implementation when two surfaces have the same behavior and meaning. Share the component or policy, not the records or configuration. Each list still owns its allowed fields, authorization, branch and history filters, and whether it queries the server.

- Server-backed search in Products, Purchases, Customers, Suppliers, Warehouses, Raw Materials, Stock Counts, Expenses, Purchase Requests, and RFQs uses `useServerListSearch` with `DesignSearch`: one typing delay, and Enter submits immediately. Local search and forms may intentionally use a different behavior. Add a browser assertion for the route's actual request when extending the shared hook to more screens.
- List layout and paging use the existing design primitives (`DesignListPanel`, `DesignPagination`, `WorkspaceControls`) where the resulting spacing and interactions still fit. Keep the decision to show or enable an action in its owning feature.
- Do not reuse financial metrics solely because their labels look alike. Define the date range, currency, organization/branch scope, permissions, and stored source before consolidating a report. An accounting correction is not the same as silently recalculating an old report.
- Do not change POS checkout, scanning, KDS or printing by applying an administration-screen default. Preserve tenant boundaries, historical records, and branch-specific configuration.
