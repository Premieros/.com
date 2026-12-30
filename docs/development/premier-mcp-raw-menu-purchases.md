# MCP catalog and raw purchasing extension — 2026-12-30

## Request and scope

La Grill needs actual material, menu, recipe and supplier invoice entry from the Premier MCP connection. Existing ready-product tools are not substitutes. This is a platform capability scoped to each authorized branch, not a branch data seed, POS change, or grant of new user permissions.

Nine new tools:
- Reads: list_measurement_units, list_raw_materials, list_raw_stock, get_menu_recipe, get_purchase.
- Writes: create_raw_material, create_menu_product, replace_menu_recipe, create_purchase_with_raw_materials.

Existing global measurement unit IDs are required. Material creation uses the same create_raw_material RPC as the app; menu creation uses create_product_operational with direct raw items, atomic recipe creation, mandatory category and persisted item check. Recipe replacement uses edit_product_operational_composition and both current product timestamp and recipe version, plus explicit replacement confirmation. Recorded yield is preserved; no group/legacy component rewrite. Raw and mixed purchase invoices use next_purchase_document_number and guard_purchase_save, canonical compatible unit conversion, exact totals including optional tax/discount, cash/credit settlement, and persisted invoice/line readback. Source invoice values must be supplied, not fabricated.

The gateway's existing live user/session, OAuth link, role, branch, organization-module, operation ID, audit and read-only RLS boundaries remain authoritative. Menu writes also require recipes.manage and raw_materials.view; the relevant catalog, inventory and recipes modules must be enabled. Raw purchases require purchases.manage, raw_materials.view, purchases and inventory modules. No direct OAuth table grants or new public RPC. The private helper is inaccessible to browser/OAuth/reader roles. Existing ready-product actions stay unchanged.

## Verification

- Base: main 87bf231d446e31868caa730d8bdc2b706b8778a1.
- New migration generated via Supabase CLI 3.8.0: 20261230121853_premier_mcp_raw_menu_purchases.sql.
- Clean isolated native PostgreSQL 17.6 migration replay: 769 migrations applied after CI auth stub; exact gateway body preflight succeeded.
- Four targeted native integration suites passed, including real restricted staff scope/permission/module checks, OAuth revocation, missing unit rejection, recipe version protection, same-operation replay, real credit mixed invoice + cash raw invoice, unit conversion from 2 kg to 2,000 g, actual inventory/batches, price-event recording, and balanced journal lines. All fixtures rollback.
- 30 targeted transport and embedded-assistant unit cases passed. Frontend RPC contract remains unchanged (264 RPCs, 63 tables); targeted ESLint passed. No independent fresh-context review or signed real HTTP PostgREST/client acceptance performed in this environment; full exact-head CI and deployment smoke remain release gates.
- No production database access or write, no merge, no deployment. No provider or Vercel changes.

## Important limits and release gate

Only direct raw recipes and standard unit-compatible cash/credit purchases are included. Manufactured group composition editing, repair of legacy material units, arbitrary purchasing units, backdated purchases, returns, bulk edits, kitchen/POS/printer workflows remain outside this slice. Do not falsely advertise these.

Release only after exact CI passes and explicit owner approval of the targeted Premier database migration and current Cloudflare Pages deployment. Then verify MCP capability discovery on La Grill without writing synthetic business records. If gateway fingerprint differs in production, abort rather than replacing an unreviewed definition. A reviewed forward rollback may restore the prior manifest and business gateway functions (from 20261224211851), keeping all committed historical business records intact; never delete actual invoices or recipes to roll back the software. Refresh the connector's tool list after release.
