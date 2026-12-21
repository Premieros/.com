# Premier MCP connection

User entry point: Premier account → **Connect AI** (ربط الذكاء الاصطناعي). The intended MCP endpoint is
`https://premieros.pages.dev/api/mcp`. It uses Streamable HTTP, OAuth authorization-code + PKCE via the existing Supabase Auth identity provider, with native client registration. No service-role key is used. The link should not be advertised as ready until the release gate below passes.

## Scope and operation safety

- The first tool set covers the branch list, catalog, stock, warehouses, sales, purchases, customers, suppliers, shifts, expenses, financial reconciliation, product creation, straightforward cash/card in-store sales, ready-product purchases, customer receipts, and supplier payments.
- Advanced diagnosis is returned only for the live platform-admin role; every call checks the actual actor, OAuth client, live session, active Premier connection, explicit branch, current RBAC, and enabled module. Read queries run with existing RLS as the user, not as service role.
- A client must keep a unique operation UUID per intended write. Same actor + same UUID + same payload returns the stored result; a mismatch fails. Check operation status if a response was lost. Never allocate a new UUID for the same financial action or automatically re-send it.
- The write gateway uses the existing application RPCs, not raw direct table insertion for business transactions. Direct sale deliberately does not support split, credit, discounts, modifiers or kitchen preparation. It records money already received; it does not charge cards. Purchases are ready products only. No printer routing, automatic receipt preview or changes to F2.
- Each OAuth client must be individually approved in the actual Premier consent page. The grant is checked on each MCP call and can be disabled independently before revoking the native OAuth session. The new private audit log contains actor, client, branch, action, operation reference and outcome, never input payload, passwords or tokens. It does not monitor activity performed outside this MCP endpoint. Existing application APIs and their logs remain separate.
- Native Supabase OAuth access tokens also carry the account's existing Data API privileges. The migration installs a narrow PostgREST pre-request guard for OAuth tokens (refuses to replace a different existing hook). Before enabling native registration in production, verify the guard actually rejects direct Data API paths, review existing client scope and Storage/Realtime protections, and perform isolated end-to-end OAuth acceptance including revocation. Do not represent this endpoint as a general isolation boundary for other Supabase endpoints. No generic SQL, unrestricted RPC tool, service key, repository write or deployment tool is exposed to users.
- Other workflow tools (linked restaurant orders, kitchen dispatch, returns, expenses writes, manufacturing, transfers, close, and other administrative actions) remain to be implemented and individually verified. Software repair itself is a separate GitHub task.

## Production release gate

1. Verify exact-head unit/TypeScript/build, native PostgreSQL integration, browser and CI checks.
2. Rehearse UI OAuth in an isolated environment with an actual Auth server: browser login, DCR, PKCE, validate issuer/audience and client session; normal cashier/owner, Super Admin; branch isolation, role downgrade, disable and revoke; real MCP client discovery and call. Never create test financial records in an operational branch.
3. Inspect the existing Supabase Auth Site URL and OAuth configuration. Existing OAuth server was disabled at review. Configure the official native provider consent path `/oauth/consent` and registration only after the isolated gate succeeds. Do not change JWT signing keys or existing authentication behavior; if other clients or callback URLs may be affected, stop and review.
4. Apply only the reviewed migration `20261221160357_premier_mcp_connection_gateway.sql` using the existing protected release process, verify its canonical version and exact contents, then merge and confirm canonical Pages release. Do not force or bypass production parity. Verify discovery on the exact original Pages URL and have an authorized test actor connect from a real client.
5. Rollback: disable/revoke OAuth grants, disable native OAuth registration if introduced solely for this feature, revert UI/transport release following existing CI. Retain operation references and immutable evidence; do not drop financial idempotency ledgers or erase records.

## References
- [Supabase app MCP + OAuth](https://supabase.com/docs/guides/ai-tools/byo-mcp)
- [OAuth token security and RLS](https://supabase.com/docs/guides/auth/oauth-server/token-security)
- [MCP authorization specification](https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization)

## Local verification evidence (2026-12-21)

- Native PostgreSQL 16.16: ordered canonical migration replay, existing CI candidate fixtures, and new integration test passed. The fixture proves exactly one created product, purchase inventory effect, sale inventory effect, customer receipt and supplier payment on repeated operation UUID; balanced purchase/sale journal, permission isolation, inactive/revoked session rejection, confidential private evidence and explicit direct OAuth Data API denial.
- Supabase Auth v2.200.0 (real Auth with a disposable ES256 signing key), PostgREST 16.8 and native PostgreSQL in the same isolated lab: dynamic client registration, consent, PKCE code exchange, signed OAuth access token, actual HTTP MCP initialization / tool list / branch-scoped product read, product creation and replay against Premier, direct Data API denial for the OAuth token, unchanged direct browser token access, and native grant revocation all passed. No production credentials or records were involved.
- Six transport regression tests passed. TypeScript passed. The hosted OAuth settings and actual ChatGPT/Claude connection have not been tested; the production feature remains disabled pending release. Full CI and browser UI acceptance still required.

Additional verification: production-style Vite build passed and packaged the OAuth protected-resource metadata at the expected path. Three connection-screen component tests passed (ordinary vs advanced account, disable-before-revoke ordering and honest revocation failure message). A full Chromium browser run was attempted, but the installed system Chromium launcher lacked its executable; this is an environment blocker, not a successful browser test. Full hosted CI and deployment remain pending.
