# Premier engineering workflow

This workflow applies to Premieros/.com.

## Verify a change from a clean checkout

Use Node 22, the version used by CI. Run these from the repository root
in a checkout with no environment files or database credentials:

```sh
npm ci
npm run verify
npm run typecheck:all
VITE_SUPABASE_URL=https://pilot-fixture.invalid VITE_SUPABASE_ANON_KEY=dummy_anon_key_for_ci_build npm run build
```

`npm run verify` runs project identity validation, application type checking,
lint, and unit and component tests. The build uses a placeholder API endpoint.
For browser checks, use fixture responses or a disposable database. For SQL
changes, use the isolated PostgreSQL setup in the
[Fast Verify workflow](../.github/workflows/fast-verify.yml). Record the tested
SHA and separate local build, browser, and database results in the PR.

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
`CenterPageContent.tsx` lazy-loads `ActiveOrdersPage.tsx`. [PR #378](https://github.com/Premieros/.com/pull/378) uses direct imports for
the existing primitives. The advisory report then showed zero warnings across
478 modules, and Chromium verified both entry points with fixture responses.
The same rules reported 2,909 imports, zero warnings and zero errors on
merged `main` at `68182438a77b5511876a5b7bc3b33a788a08301d`.

### Candidate cleanup

[Knip](https://knip.dev/) reports candidates for unused files, exports and
dependencies. Establish Vite, routes, dynamic imports and non-web entry points
before acting on a result. The first production-mode report flagged 64 file
candidates, 105 exports and 118 types at the same source commit. These are
tool findings for triage. Review dynamic and secondary entries before removing
anything. Keep exploratory runs read-only.

## Frontend size baseline

The fixture build at `68182438` reported the following sizes. The first two files
are linked directly from `dist/index.html`. The other rows are individual
generated chunks. Their sizes cannot be added to calculate a page's download.

| Build artifact | Built size | Gzip size |
| --- | ---: | ---: |
| Entry JavaScript | 462.46 kB | 137.61 kB |
| Entry CSS | 204.83 kB | 35.59 kB |
| App chunk | 427.06 kB | 129.51 kB |
| POS workspace chunk | 314.09 kB | 88.08 kB |
| Spreadsheet chunk | 429.03 kB | 143.08 kB |
| Chart chunk | 341.25 kB | 101.27 kB |

For a frontend performance change, compare the same build and record which
chunks the login and POS routes actually request in Chromium with a cold cache.
Check offline startup separately before changing chunk boundaries, since the
service worker precaches built route assets.

## Later phases

| Area | Planned application |
| --- | --- |
| Frontend size | Measure route requests and choose thresholds before adding [Size Limit](https://github.com/ai/size-limit). |
| PostgreSQL | Reuse Premier's isolated integration suite. Add [pgTAP](https://supabase.com/docs/guides/local-development/testing/overview#database-unit-testing-with-pgtap) for SQL-specific cases when the current suite does not cover them. |
| UI components | Consider [21st MCP](https://github.com/21st-dev/magic-mcp) for prototypes when a new component is needed. Match Vessa and verify Arabic RTL, mobile layout and accessibility. |
| Defensive verification | Review permission checks in source and exercise branch isolation and RLS with isolated fixtures. Keep live penetration-testing workflows outside this project workflow. |
