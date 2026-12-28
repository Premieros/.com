# Premier OS — quiet operations design direction

Unslop design method by Damir Sokolovsky ([@heydamir](https://x.com/heydamir)), CC BY 4.0. Adapted to Premier's authorized back-office redesign on 28 December 2026.

- Product: records, stock, payments and accounting for branch operators and managers.
- Character: calm, exact, practical.
- World: a paper ledger and a well-organized counter, with cool neutral ink/paper surfaces and Premier cobalt.
- Moments: the actual readable register and the financial values that explain what was recorded; no decorative chart on report pages.
- Signature: the current status underlined in cobalt and a full-width record with visible totals and stable 40/44px controls.

## Audit of actual rendered workspaces (synthetic test session, never client data)
- The earlier raw-stock screenshot had three boundaries: center navigation frame, titled card and table border, plus a separate filter box; rebuild the register flat.
- Products opened as grids; use table by default with grid/card modes explicit and retained.
- Four product / treasury metric cards consumed an extra visual layer; keep all values in a single light strip instead.
- Pill-on-pill controls in the header and tool row compete with the primary action; use ordinary 8–10px radii for reviewed local controls, preserve action/focus states.
- The old stagger animation physically moved a metric by 1–2px during loading; remove animation from quiet summaries and fixed control geometry.
- Use the original Arabic Cairo choice, logical layout, Latin digits, zero Arabic letter spacing and readable line height. Preserve all formatters and numerical authority.
- Existing light greenish surface mix and section accents are noisy; pilot one cool neutral ramp on the finance route opt-in, keep brand cobalt and meaningful semantic states. Do not recolor live POS/KDS, public landing or printed output.
- Existing icon system is Lucide; reduce visual emphasis for summary-only icons, preserve action icons and their accessible control names.

This is a screen-by-screen migration, not a claim of full visual parity. Evidence: actual authenticated synthetic Chromium/WebKit checks, screenshots, no page overflow, unchanged branch/role scope, unchanged rows/totals/actions, all previous protected JSX fingerprints. Preserve existing operational flows.
