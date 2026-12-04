# PremierOS agent toolkit

Use this workflow from any coding agent or shell with access to this checkout. Follow the root [AGENTS.md](../../AGENTS.md) first. Choose the tools that match each task at the start of the session and report any useful tool that the environment could not run.

| Task | Tools | How to apply them |
| --- | --- | --- |
| Trace POS, inventory, reporting, or printing code across files | Graphify and `rg` | Map related calls, then verify files, RPC names, migrations, permissions, and execution order directly in source. |
| Refine or audit UI | [Taste Skill](https://github.com/Leonxlnx/taste-skill), [Impeccable](https://github.com/pbakaus/impeccable), and Unslop where available | Inspect the existing Premier screens and shared components. Preserve branding, tokens, Arabic RTL, and English LTR. Apply the relevant design checks and validate the rendered result. |
| Study reference design systems | [Designlang](https://github.com/tobiags/designlang) | Review its guidance. Run the CLI only in an environment that allows it and only against an authorized public reference. Never submit a private URL or session data. |
| Select a React component | [React Bits](https://reactbits.dev/get-started/installation) | Check existing Premier components first. When a component is needed, review its source and license and import only the selected component. Adapt it to existing tokens and accessibility behavior. |
| Implement interface motion | [GSAP Skills](https://github.com/greensock/gsap-skills) and [Transitions.dev](https://transitions.dev/skill) | Prefer existing animations and CSS for simple transitions. Evaluate GSAP for coordinated timelines. Check reduced-motion behavior, keyboard interaction, RTL, and cleanup. |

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
