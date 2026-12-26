# Branch-scoped Super Admin employee switching — security lab

**Status: read-only proof, not a working employee account switch.** Neither the
app UI nor a canonical migration is changed. The SQL candidate refuses to run
without Premier's disposable CI Auth stub; the dedicated workflow uses only a
loopback PostgreSQL database. No employee credentials, actual auth session,
signed token, production data, or global Auth configuration is involved.

## Why not overwrite the current profile?

Premier's Auth provider loads `public.users` by the real Supabase session user.
The UI then consumes that identity and role. Database routines and row policies
use the authenticated `auth.uid()`, not a React context value. A repository
inventory found 287 direct `supabase.from(` references in src and 1,596
`auth.uid()` occurrences across 418 historical migration files; counts are
source occurrences, not unique currently installed functions. Replacing only
the profile makes the interface look like an employee while calls still run as
super admin. That is a security and accounting defect, not impersonation.

Issuing the employee's ordinary Supabase session is also wrong: the token could
be used after pressing return, may authorize their other branches, and erases
the difference between operator and employee in audit trails. Do not retrieve
or reset employee PINs/passwords and do not use a service-role credential in
the browser. Do not alter the global `auth.uid` function, relax RLS, grant
super-admin permissions to an employee, or install a second Auth hook.

## Built and tested in this lab

- An authenticated, live Super Admin session can enumerate active branch-role
  employees, 20 per page, in one active selected organization/branch. Explicit
  same-organization grants count; a foreign organization's grant does not.
  Owners, super admins, inactive users and global roles are excluded.
- Start creates a short-lived, opaque preview identifier tied to the actor's
  real Supabase Auth session, selected branch and effective employee. It is
  not an access token. One active preview per admin browser session, explicit
  return before another, idempotent start/return, ten-minute TTL. Every read
  revalidates the signed-in actor's current session/role, effective employee
  role and branch grant. No stale or nested preview and no OAuth agent access.
- The context returns current employee role/permission metadata, not secrets.
  One narrow read-only catalog operation demonstrates the target permission
  `products.view`, selected organization module, fixed selected branch and
  existing canonical product RLS. In the **CI-only** Auth stub the private
  non-login/non-owner reader uses a transaction-local effective identity, then
  restores the original actor claims. Direct authenticated users cannot invoke
  that reader or access session/audit tables.
- Lifecycle logs record actual admin, effective employee, branch and preview
  identity; start and return are recorded once. Actual catalog-read events
  record row count without storing sensitive row payloads. No business
  mutation, normal app authorization, existing employee session, or credentials
  is changed.

Tests exercise the actual canonical migrations and synthetic tenants on a
disposable PostgreSQL. They check candidate scope, invalid/inactive users,
same-branch selected access, cross-branch and foreign explicit grants, missing
employee permissions, organization module change, grant and employee
deactivation, identical/conflicting replay, nested start, different actor or
browser session, return and expiry, private grants, actor restoration, and
business/auth records unchanged. These tests do **not** prove hosted Auth JWT
claim semantics, browser auth, realtime, Storage, or full employee operation.

## Loopback browser integration (lab only)

The frontend is explicitly enabled at build time and only on loopback. The Super Admin can start from the dashboard account menu with exactly one selected branch. Entry waits for the offline queue to be clear, unmounts ordinary app providers and disconnects Realtime. Its dedicated screen identifies both identities, shows only the allowlisted catalog with effective role checks, prevents regular app requests through the normal transport, and requires a confirmed return or verified local sign-out before resuming. Expiry, revalidation failures and offline/hidden-tab conditions clear visible data. Start uses a durable request id; return can revoke a start whose response was lost. No employee token or normal admin query supplies catalog data.

The browser experiment uses a synthetic Auth fixture feeding actual PostgreSQL CI authorization and canonical RLS. It is not a hosted Auth proof and does not enable business writes; it must remain a separate draft, with no production migration or deploy.

## One narrowly scoped actual non-financial operation (backend lab)

A second **CI-only** candidate proves a real product image-position/zoom
update through the existing canonical RLS and `products.view` +
`products.edit` permissions, using the existing valid position and zoom ranges.
It accepts only a pinned product ID and explicit before/after visual fields.
No arbitrary update, stock, sale price, cost price, image URL, financial or
identity mutation is available. The previous image state is a compare-and-swap
precondition, preventing stale overwrite. The same request is recorded
atomically with product update and actor + employee + branch + product +
before/after values; replay returns the original receipt without rewriting.
Different inputs with the same key are rejected.

The protected transaction-local executor scopes modern and legacy claim GUCs
and CI-only app settings at function entry, verifies employee permissions,
runs the existing RLS, and automatically restores original identity on exit.
The dedicated gateway also checks audience, expiry, and the current
administrator's session via the preview context; no signing key, employee
bearer token, or admin credential is minted. A disposable PostgreSQL fixture
uses current/legacy Supabase Auth claim shapes, NOT a real signed or hosted
JWT; the test replaces Auth fixture functions only inside a rolled-back
transaction. It verifies exactly one image write and audit, unchanged prices,
cross-branch denial even with extra grants, stale state, permission loss,
expired or malformed claims, removed administrator session and private grants.

In the loopback-only frontend, the only enabled write control is an explicit
reset of an existing product image's presentation to its default coordinates
and zoom. The rest of the app remains unavailable. A lost response preserves
the same request ID in session storage, with no automatic retry. The confirmed
receipt allows the UI to refresh the catalog. Before enabling this limited
control in a hosted environment, verify current product image version and
receipt recovery on a separate authorized staging project (actual signed administrator
JWT and PostgREST pooled connections, refresh/sign-out/role removal; revoke
delegated session then verify denial). Validate concurrent requests and pooled
context restoration after exceptions and cancellation. Review function-owner
capabilities and avoid changing hosted auth.uid/auth.jwt or generating tokens.
Supabase documents session_id linkage to auth.sessions:
https://supabase.com/docs/guides/auth/sessions and claim extraction:
https://github.com/supabase/auth/blob/master/migrations/20220224000811_update_auth_functions.up.sql .
Neither candidate SQL file is a canonical migration or approved staging/production
deployment. A full account switch still requires every operational gateway and
actual full-flow acceptance; the current app must not enter ordinary routes
under admin credentials while declaring itself an employee.

## Actual signed local HTTP verification (not hosted production)

An additional isolated test used GoTrue v2.200.0 with its upstream Auth
migrations, PostgREST 16.8 with a single pooled connection, and native
PostgreSQL 17.6. No actual customer, production key, online Supabase service
or external endpoint was used. The synthetic GoTrue sign-up/password-login
issued genuine signed JWTs and actual auth.sessions rows. PostgreSQL's
real Upstream auth.uid/auth.jwt functions were not replaced; the lab marker
was installed only to authorize the CI-only candidates.

The catalog reader now uses function-local modern/legacy request claim GUCs
alongside the CI fixture GUCs and automatically restores them on return.
The signed HTTP test confirmed that ordinary employee JWTs could not start
an administrator preview; changing sub/session_id without resigning was
rejected (HTTP 401), as were spoofed headers. Admin starts scoped preview,
reads only the selected branch through canonical employee RLS, and executes
exactly one image reset using the fixed RPC. An exact replay did not write
again, an extra branch grant still did not permit cross-branch product
access, and revoking edit permission blocked the action. Real GoTrue logout
deleted the underlying session and subsequent preview RPC denied the
otherwise signed JWT. A direct ordinary admin request remained an admin
request despite spoofed preview/employee headers: it was never interpreted
as delegated execution. Therefore **the normal admin session is still
privileged outside the dedicated UI; this test does not establish universal
server-enforced replacement of that session**.

Five signed HTTP tests passed locally. The reproducible test file is
`scripts/db/employee-preview-auth-http-lab.integration.mjs`; it requires
three explicit loopback URLs (SUPABASE_DB_URL, EMPLOYEE_LAB_AUTH_URL and
EMPLOYEE_LAB_REST_URL), a fresh disposable GoTrue database with the actual
upstream Auth migrations, reviewed Premier CI replay and both candidate
SQL files. GoTrue's local configuration uses the auth schema search path,
default JWT audience/role authenticated, a random local secret shared only
with PostgREST, and email autoconfirm/noop mail. PostgREST uses a distinct
NOINHERIT authenticator role with a one-connection pool. A bare-metal
bootstrap may create a separate public GoTrue migration-history table;
keep it separate from Premier's public.schema_migrations in the disposable
lab only. Fail closed rather than running against a real hosted DB. This
test is a local optional acceptance test, not a hosted Auth or actual
production Edge Functions deployment. Hosted staging verification and full
module coverage are still required.

## Second delegated vertical: current stock balances

The stock balance screen is a real read of the canonical
`public.v_current_stock_position` security-invoker view and same-branch
warehouse join used by StockBalancesPage. It returns signed balance,
current unit cost, current stock value, offer price and cost-source metadata,
including raw/manufactured types when the canonical view and employee RLS
provide them. The same exact branch pin applies to both item and warehouse;
the module/permission gate is the selected organization's inventory feature
plus `inventory.view`. This is a read only, 20 rows per request, with
separate stock-read audit events linked to both identities. The product-balance fixture proves a negative signed balance, selected warehouse, permission/module denial, extra branch grant denial and audit. All 14 PostgreSQL tests, Chromium, and 6 real GoTrue/PostgREST HTTP tests passed. Raw and manufactured row kinds use the same canonical union contract, but their end-to-end fixtures remain untested. No adjustment,
transfer, counting or history write is supported. Missing module or permission
hides the section's data; there is no admin fallback.

The generated machine-readable `employee-delegation-coverage.json` indexes
the current declared routes, route permission/module gates, page source
paths, static direct data calls/permission hints, tested allowlist operations
and unsafe/unreviewed surfaces. Run
`node scripts/db/generate-employee-delegation-coverage.mjs --check` to
check it against source. Unreviewed ordinary route operations remain blocked,
even on the two covered pages; static inspection does not establish RLS or
audit safety for indirect hooks and services.

## Implementation route to full operation (not yet built)

1. **Private broker and isolated operating mode.** Implement start/context/end
   on a reviewed private database registry. Verify the administrator's current
   signed token and server session on every request; pin the employee and
   selected branch server-side, never from an untrusted role label or local
   storage field. The delegated executor accepts only an opaque id bound to
   that session, not an employee bearer token. Record both identities.
2. **Explicit operation gateway and effective identity.** Add one operation
   allowlist at a time. Use a non-assumable, non-owner NOBYPASSRLS database
   executor and the existing canonical access/business procedures. Only inside
   its protected transaction, establish the effective employee request
   identity using the current hosted Auth claim semantics; restore actual
   identity on every completion/error. Validate the selected branch and ALL
   dependent ids against it even for employees with extra branch grants. No
   arbitrary SQL/table name/parameterized RPC passthrough. Test against actual
   hosted Auth and pooled PostgREST transaction boundaries before releasing.
   No global JWT signing or RLS changes are required for this gateway approach;
   ordinary employee and administrator sessions remain as they are.
3. **Front-end integration with fail-closed routing.** The administrator chooses
   a single explicit branch, selects an eligible employee, and sees a persistent
   banner naming both identities, selected branch and return control. Actual
   delegated calls must use the broker exclusively, with no fallback to the
   original Supabase admin client on error. Existing normal API, Realtime,
   Storage subscriptions and offline queue must be disconnected or disabled
   during delegated mode until a scoped equivalent is built. Hard-block
   unsupported routes/actions and pending offline mutations. UI must never
   claim delegation merely because the displayed profile changed. Test reload,
   multi-tab, session expiry, revoked grants, return/resume and network loss.
4. **Expand from a safe vertical slice.** First validate catalog, then one
   reversible catalog mutation with employee permission, immutable branch,
   stable operation id and duplicate recovery. Next verify POS orders, shifts,
   payment and accounting as separate modules: each must preserve invoice,
   stock, treasury, journal and actual operator audit; no financial operation
   should be enabled simply because a screen is visible. Disallow global
   account/role/organization administration, deleting tenants, password
   changes, privileged settings and arbitrary network/external calls in
   delegated mode. Verify cash/card operations and printing separately.
5. **Release gate.** Run security/adversarial tests for every exposed operation:
   no direct admin fallback in delegated transport, no cross-branch IDs,
   revalidation/revocation during use, restore after error/timeout,
   no credentials exposed, no duplicate accounting, immutable audit both
   identities. Confirm real browser entry/return using a disposable branch.
   Only then propose a reviewed canonical migration and explicit approval
   for production. No change to existing production Auth or app in this PR.

The full scope is substantially larger than an interface toggle. A constrained
support pilot with one explicitly limited image action is the safe first step; until the gateway is complete,
the customer-facing account-switch control must remain unavailable rather
than silently running as administrator.
