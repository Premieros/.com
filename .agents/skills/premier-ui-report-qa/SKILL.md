---
name: premier-ui-report-qa
description: Verify PremierOS, Johna-s, or Ledge sidebar, responsive pages, report output and Excel export changes with local synthetic fixtures. Use for UI regression or report QA before release, not for live load tests or new database permissions.
---

# Premier UI and report QA

## Choose evidence for the requested change

- Trace shared navigation and rendering with rg and the central route/menu definitions. Record the existing allowed destinations for each relevant role, then assert the new groups contain exactly those same routes (no duplicates, missing permitted links, or added grants).
- Run targeted Vitest, app **and test** TypeScript, build, then existing exact-head CI. For UI, use Playwright Chromium and WebKit (actual engines, not merely resized screenshots). Keep Arabic RTL and English LTR, 320/390/768/1440 widths, keyboard focus, one-click actions, and scroll ownership. A mouse-wheel test belongs in a desktop browser context; do not reinterpret unsupported mobile WebKit mouse input as an application failure.
- For a visible design change, use [Playwright screenshots](https://playwright.dev/docs/test-snapshots) and [traces](https://playwright.dev/docs/trace-viewer) of the same synthetic role and data. Fix viewport, fonts, and motion. Review differences rather than automatically refreshing every baseline. Keep artifacts private.
- [axe-core](https://github.com/dequelabs/axe-core) can flag accessibility violations on the changed UI. Use a pinned, reviewed test-only copy, select the changed surface, and inspect findings manually; distinguish new from unrelated pre-existing issues. Do not claim its scan alone establishes accessibility.
- For reports, select an authorized report, verify visible rows, totals, branch and period filters, and the actual downloaded workbook. Read every worksheet, not just metadata, compare known included/excluded fixture rows and numeric values, and verify no unrelated branch is present. Existing XLSX parser is sufficient for the initial check; [ExcelJS](https://github.com/exceljs/exceljs) is an independent candidate if parity needs a second reader. Never infer totals from a partial page.
- Use [dependency-cruiser](https://github.com/sverweij/dependency-cruiser) only when tracing imports or architecture; review a limited rule before adoption. Use [Lighthouse](https://github.com/GoogleChrome/lighthouse) only for relevant frontend performance, local synthetic data, matching conditions and repeated measurements. Treat these as optional candidate tools, not installed production requirements.

## Isolate and release

Use non-resolving fixture API URL and non-production key with network routes mocked. Never run synthetic financial operations or accessibility/performance scans against customers' live sessions. Never upload private traces, test output or code to external services. Pin new tooling in an isolated dev workspace first; no paid services or runtime dependencies for QA.

Record exact project, base/head, tested roles and viewports, failures with causes, and corrected results. A failed applicable check blocks release until fixed and retested. A local pass alone is not a publication: verify exact-head CI, post-merge CI and canonical deployment, with no permission or database changes unless separately in scope.
