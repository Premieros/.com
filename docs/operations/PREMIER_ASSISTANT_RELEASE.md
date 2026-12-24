# Premier embedded assistant release

Scope: the existing Premier Cloudflare Pages project and its current Premier Supabase project only. The release installs no credentials or financial data and leaves the server capability disabled by default. Former MCP OAuth access, branch and business-operation rules remain enforced. No Vercel resource or paid API fallback is needed.

## Before publication

- Exact full Verify main (including disposable PostgreSQL and browser) must pass on the final release commit.
- Review migration 20261224211851. The hosted migration API recorded this version and its recorded SQL Git blob equals the tested SQL blob 417d26a62c9610ee185130db17458e75f7772313; the repository filename follows hosted history. Its preflight rejects any drift from the existing recorded MCP function bodies and rejects partial prior installation. The short lock timeout lets an active system fail safely instead of waiting for long locks.
- Verify the existing production migration history and obtain the owner's approval for the exact migration. Apply only the reviewed migration to Premier, transactionally. Verify its migration history, public RPC signatures, RLS/table grants, and existing OAuth gateway. Do not modify operational records.
- Only then publish the same existing site via the production parity workflow. The parity contract explicitly includes the six authenticated assistant RPCs.
- Configure new production-only server secrets for the vault master and runtime capability; configure only the canonical project's publishable API key. Keep the runtime proof hash in the private table; never log the raw proof or master key. No service-role token is required.
- Start with the runtime disabled and no provider active. The admin panel stores only encrypted key envelopes and metadata. For OpenRouter, use a dedicated free-tier key with a zero-dollar limit and no BYOK. Apply the dedicated strict privacy guardrail to that key only; no changes to existing provider keys or account-wide defaults. Check the provider's live key metadata, zero-price model routing and current applicable privacy settings using a fixed synthetic message before activating that exact key revision. No private ERP records are passed to model providers. If all verified free routes are unavailable, stop and show the user a clear message. Other provider adapters remain inactive until provider-backed free-account and privacy guarantees are verified.

## Rollback

If any approval, parity, real synthetic provider test or business integrity check fails, stop deployment/activation. Disable the embedded runtime by setting its dedicated private capability row to disabled using the authorized database administration path. Disable each affected provider activation; existing verified MFA and OAuth links are unaffected. Revert the specific UI release to its prior verified commit if required. Neither step deletes documents, encrypted keys, audit history, invoices or other operational records. If gateway incompatibility is confirmed, restore the three original reviewed MCP function definitions from the prior canonical migrations in a separately approved forward repair, then verify OAuth and branch access again. Do not drop the assistant schema or delete accounting history as rollback.

