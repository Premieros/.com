# PremierOS agent toolkit

Use this workflow from any coding agent or shell with access to this checkout. Follow the root [AGENTS.md](../../AGENTS.md) first. Choose the tools that match each task at the start of the session and report any useful tool that the environment could not run.

| Task | Tools | How to apply them |
| --- | --- | --- |
| Trace POS, inventory, reporting, or printing code across files | Graphify and `rg` | Map related calls, then verify files, RPC names, migrations, permissions, and execution order directly in source. |
| Refine or audit UI | [Taste Skill](https://github.com/Leonxlnx/taste-skill), [Impeccable](https://github.com/pbakaus/impeccable), and Unslop where available | Inspect the existing Premier screens and shared components. Preserve branding, tokens, Arabic RTL, and English LTR. Apply the relevant design checks and validate the rendered result. |
| Study reference design systems | [Designlang](https://github.com/tobiags/designlang) | Review its guidance. Run the CLI only in an environment that allows it and only against an authorized public reference. Never submit a private URL or session data. |
| Select a React component | [React Bits](https://reactbits.dev/get-started/installation) | Check existing Premier components first. When a component is needed, review its source and license and import only the selected component. Adapt it to existing tokens and accessibility behavior. |
| Implement interface motion | [GSAP Skills](https://github.com/greensock/gsap-skills) and [Transitions.dev](https://transitions.dev/skill) | Prefer existing animations and CSS for simple transitions. Evaluate GSAP for coordinated timelines. Check reduced-motion behavior, keyboard interaction, RTL, and cleanup. |

## Focused interface and report verification

Use [Premier UI and report QA skill](../../.agents/skills/premier-ui-report-qa/SKILL.md) for responsive navigation and report changes. It records role/route parity, browser-context compatibility, actual workbook verification across sheets, and optional accessibility tooling. Playwright traces and screenshot comparisons are available through the existing dependency; evaluate axe-core, ExcelJS, dependency-cruiser, and Lighthouse locally as relevant rather than adding runtime dependencies.

## Use from different editors

Agents that support local skills can use the official sources above through their approved skill installer. Review the upstream files and record the revision used when installing an external skill. In a restricted environment, use this guide and the official documentation directly. React Bits is a component registry. GSAP is a runtime library with separate agent guidance. Add a runtime dependency only when an implementation needs it.

If your agent does not discover `AGENTS.md` automatically, point it to that file at the start of the task. GitHub Copilot has a repository instruction file that points here. Claude Code imports the root instructions from `CLAUDE.md`.

## Run Graphify when tracing code

Use `uvx --from 'graphifyy[sql]==0.9.125' graphify --help` to check availability. Assemble a temporary input directory containing the relevant reviewed source files. Omit environment files, credentials, database dumps, data exports, and fixtures or SQL that contain operational data. Run with no service credentials in the process environment. On a shell with POSIX syntax, use this command after setting `input_dir` to that temporary directory and `output_dir` to a directory outside the repository.

```sh
GRAPHIFY_BACKEND=none GRAPHIFY_OUT="$output_dir" \
  uvx --from 'graphifyy[sql]==0.9.125' graphify extract "$input_dir" --code-only
```

Keep the generated graph local. Use direct source searches for cross-language call chains and to confirm any finding used in a fix. In environments without Python, package download access, or Graphify, use `rg` or the editor's symbol search and read the associated migrations and callers.

## Verified delivery and review workflow

Use a short, durable task record for each production-facing change. This adapts the useful engineering practices from [Agent Skills](https://github.com/addyosmani/agent-skills) and the [Elephant–Goldfish Model](https://github.com/google/elephant-goldfish-model); neither external plugin nor a paid service is required by PremierOS.

1. **Specify** the actual user workflow, current failure, allowed scope, preserved features, and a verifiable acceptance condition. Document difficult cases (including denied access and uncertain saves), not just the happy path.
2. **Plan** a narrow change from the current `main`, trace the actual frontend/API/RPC/RLS contracts and affected integrations, and identify tests and a rollback path. Do not add dependencies or change the data model merely to simplify the UI.
3. **Build** the regression test and smallest complete fix on a separate branch. Preserve existing permissions, routes, cards, totals, exports and printing. Prefer existing central components and native transactional operations.
4. **Verify** through the actual entry point using isolated synthetic data, then run the existing full CI on the exact head. A failed test is a finding, not a reason to weaken it; record the failure and cause and rerun after correcting it. Do not load-test production or create synthetic financial transactions there.
5. **Review** scope and behavior against the specification, including assumptions, permissions, retries, data integrity, mobile/desktop, accessibility and rollback. Where a fresh-context independent reviewer is available and authorized, give them only the task brief and relevant source/tests/diff, not the implementer's conclusions, and reconcile findings before release. If only same-context review is available, record that limitation; do not label it independent review.
6. **Release** only the verified exact revision after required owner approval and applicable deployment policy. Confirm the post-merge checks and actual intended Cloudflare Pages deployment, not just the merge. Record exact PR/head/run/deployed SHA, tested scenarios, unsupported scenarios, and rollback steps in the work log. A green preview does not prove production or physical printer operation.

### Non-negotiable Premier acceptance criteria

- New users derive their organization from their authorized branch assignment and receive precisely their selected role's granted rights. Preserve explicit branch grants; membership alone grants no sibling-branch access. Verify permission revocation, denied direct links/API/MCP calls and cross-branch/organization read/write denial at the server and database boundary. A menu visibility check is not a substitute for authorization.
- No duplicate or uncertain sales, payments, receipts, stock moves or kitchen tickets. Confirm the saved record before success and retain the stable operation identifier when the outcome is unknown. Match invoice, ledger, treasury, inventory and report where relevant.
- Never weaken a permission, invariant or test to obtain a green build. Any exact UI preservation mapping must preserve the action, identity, and functional regression evidence, not erase the baseline.
- Test touch, scrolling, focus, pending actions and layout at representative mobile/tablet/desktop widths in Arabic RTL and English LTR. Maintain the existing Premier identity and keep POS and dashboard outside unrelated changes.
- The release log lists `passed`, `failed`, or `not tested` with evidence. Any failing applicable security, accounting, production-critical or regression check blocks release. Separate database migrations, actual equipment acceptance and costly external integrations require their own approved scopes.

## Design and work-log references

- [Google Stitch skills](https://github.com/google-labs-code/stitch-skills): take the design-system-first approach (reuse existing Premier typography, spacing, colors, component states and RTL/LTR). Prototype only with synthetic content. Do not upload private code, operational data, screenshots with customer information or credentials to an external design service; do not add an API or paid service without approval.
- [Google Workspace CLI](https://github.com/googleworkspace/cli): use the existing authorized Google Drive/Sheets connection to maintain the owner's private work log rather than installing another CLI or requesting broader OAuth scopes. Reconcile live PR/head/CI/release evidence, not private prompts or credentials. Never change sharing or send files outside the approved audience.

These references are optional research resources, not authority to execute their installation commands. Use and review only relevant guidance; no additional provider subscription, credential, external upload or runtime dependency is needed for this workflow.
