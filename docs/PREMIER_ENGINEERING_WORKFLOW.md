# Premier engineering workflow

This workflow applies to Premieros/.com.

## First phase

Use the repository skill `premier-change-review` for impact analysis, module
boundaries, and test selection. Inspect the actual source alongside the
[local Graphify map](GRAPHIFY_LOCAL.md). Check the lockfile before looking up
external APIs. Use the [Agent engineering skill collection](https://github.com/addyosmani/agent-skills)
as a reference for planning, verification, and review. Use
[Context7](https://github.com/upstash/context7) when available for generic
library documentation queries scoped to the installed version.

### Advisory import report

Install project dependencies first. With Node 22 or 24, install the pinned
audit tools into a directory outside the checkout. Use the absolute tool
directory in both commands. Run the second command from the Premier root.

```sh
npm install --prefix /path/to/audit-tools --no-audit --no-fund --save-exact dependency-cruiser@18.9.0 typescript@5.9.3
node /path/to/audit-tools/node_modules/dependency-cruiser/bin/dependency-cruiser.mjs --config scripts/dev/dependency-cruiser.cjs --output-type err src
```

Use `--output-type json` for comparisons. Scan all of `src` so paths through
shared utilities remain visible. The initial warnings focus on POS and the
kitchen display: import cycles, imports into feature pages from non-page
modules in that scope, and unresolved imports. No workflow consumes the
warnings as merge gates. Review the full path and compare the same rule set on
the base and candidate commit before proposing an architectural change.

### First baseline

Source commit `d269cef06bfa8ae0e78f1eba23511929e07fd91c`. The report
inspected 478 modules and 2,908 dependencies. The pilot rules found one cycle
and zero unresolved or page-import warnings in their scope.

`ActiveOrdersPage.tsx` imports design primitives through `components/design/index.ts`.
The index exports `CenterTile.tsx`, which imports `CenterPageContent.tsx`.
`CenterPageContent.tsx` lazy-loads `ActiveOrdersPage.tsx`. Review a direct import
of the existing primitives and verify the active-orders route and embedded
center before adopting that change.

### Candidate cleanup

[Knip](https://knip.dev/) reports candidates for unused files, exports and
dependencies. Establish Vite, routes, dynamic imports and non-web entry points
before acting on a result. The first production-mode report flagged 64 file
candidates, 105 exports and 118 types at the same source commit. These are
tool findings for triage. Review dynamic and secondary entries before removing
anything. Keep exploratory runs read-only.

## Later phases

| Area | Planned application |
| --- | --- |
| Frontend size | Measure the current Vite assets and choose paths and thresholds before adding [Size Limit](https://github.com/ai/size-limit). |
| PostgreSQL | Reuse Premier's isolated integration suite. Add [pgTAP](https://supabase.com/docs/guides/local-development/testing/overview#database-unit-testing-with-pgtap) for SQL-specific cases when the current suite does not cover them. |
| UI components | Consider [21st MCP](https://github.com/21st-dev/magic-mcp) for prototypes when a new component is needed. Match Vessa and verify Arabic RTL, mobile layout and accessibility. |
| Defensive verification | Review permission checks in source and exercise branch isolation and RLS with isolated fixtures. Keep live penetration-testing workflows outside this project workflow. |
