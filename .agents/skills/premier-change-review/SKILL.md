---
name: premier-change-review
description: Trace and verify changes to Premier OS (Premieros/.com), especially POS, kitchen, printing, payment, feature imports, React/Vite build changes and Supabase RPCs or migrations. Use for defect investigation, architectural cleanup, or reviewing a Premier pull request.
---

1. Confirm the Premier checkout and record its SHA. Read the repository's instructions, the diff and the relevant feature entry points.
2. Trace the behavior using existing source. Use the local Graphify command in `docs/GRAPHIFY_LOCAL.md` to find callers if useful. Confirm asynchronous sequencing, permissions and error branches directly in TypeScript. Match RPC names to Supabase definitions and read subsequent migrations in order. A graph edge does not verify runtime behavior.
3. For moved files or changed imports, run the advisory dependency report in `docs/PREMIER_ENGINEERING_WORKFLOW.md`. Compare the base and candidate using the same configuration. Inspect the actual import chain before suggesting changes.
4. Check the version in the lockfile before relying on library documentation. Context7 can fetch upstream documentation when available. Send only library names, versions and generic API questions. Use official documentation as a fallback.
5. Preserve legitimate branch, payment and print boundaries. Select existing tests that cover the changed flow, run the relevant app checks and use disposable PostgreSQL for database changes. For printing distinguish queue state from physical device results.
6. Report the relevant paths, exact checks and any gaps. Keep work on Premier, and follow the task's merge and release authorization.
