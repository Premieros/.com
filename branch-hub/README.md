# PremierOS Branch Hub — foundation (NOT production-ready)

This is the **initial local branch gateway**, not a complete offline POS or Windows installer. It keeps an idempotent SQLite print-job queue, provides a local health endpoint, and deliberately does not print or synchronize financial records yet.

Requires Node.js >=22.13 (bundling as a Windows installer is a later stage).

## Loopback smoke test

Set BRANCH_HUB_ORGANIZATION_ID (organization identifier), BRANCH_HUB_BRANCH_ID (unique branch identifier) and BRANCH_HUB_TOKEN (random 32+ character secret), then run `node branch-hub/server.cjs`. Default bind: 127.0.0.1:3847. DB lives under APPDATA/PremierOS/BranchHub/<branch id> on Windows. Never put the secret in client-side JavaScript or in a QR code.

## Secure LAN mode

**The shared token is loopback-only.** A non-loopback bind requires TLS AND signed enrollment; the previous TLS-plus-shared-token path is blocked. Do not expose this prototype to the internet.

The in-process `createHub({security: ...})` test interface accepts a trusted central Ed25519 public key, a locally held hub private key, a signed hub enrollment and last-known signed revocation snapshot. It verifies the enrolled branch/organization/hub/key/epoch before binding the database. The Windows desktop shell now supports a manual signed pilot enrollment on loopback (see below); the CLI remains an isolated lab interface. No production keys, live cloud issuer, trusted LAN certificate provisioning or unattended service have been enabled.

Signed requests carry a short-lived per-user/device grant, an ECDSA P-256 proof over the exact grant/method/path/body/timestamp/nonce, and route-specific draft permissions. Durable nonce uniqueness survives restart; business retries use a new proof and the original idempotency key. The server attributes the draft to the verified actor, not the request body's claimed user. Old developer instances are fenced upon enrollment; existing legacy draft data requires review rather than silent relabeling.

`client-proof.mjs` implements a browser-compatible Web Crypto proof client with non-extractable private keys and an HTTPS-only origin policy (loopback HTTP opt-in for tests). It does not persist credentials, auto-switch to the cloud, or retry requests automatically. It is **not yet wired into the React screens or Safari on a real device**.

Offline leases: signed hub enrollment max 7 days; grant and revocation-snapshot max 72 hours. Only last-known revocations can be enforced offline. A newly revoked user cannot be discovered until connectivity returns; expired grants/snapshots fail closed. Durable epoch/snapshot/nonce and clock high-water checks cover ordinary restart, not administrator tampering or restoration of stale database backups. Before production, deploy and validate the central issuer and automatic refresh, trusted certificates, firewall restrictions, rate limiting, per-user business permissions, rollback-resistant recovery, backup fencing and real-device testing. The protected Windows identity is a pilot implementation, not a substitute for those gates.

## Roadmap / production acceptance gates

1. Package Windows installer/service with SQLite backups, encryption at rest, migration/versioning, startup recovery and printer worker.
2. Build local branch APIs for sales, orders, payments, stock and journals, all atomic, audited, idempotent and branch scoped; retain server-side authority on local hub.
3. Serve the entire PremierOS frontend locally and support offline login, permissions and same-LAN phones/tablets; device pairing with rotation/revocation.
4. Durable outbox/inbox and deterministic cloud synchronization with strict ownership and conflict rules; verify double-apply prevention.
5. Simulate WAN loss and restart; multi-device concurrent transactions and print receipts; restore from backup; security/load test before production.

Current app offline IndexedDB data and cloud Supabase RPCs do **not** satisfy these gates.

## Permanent branch binding (foundation)

The first startup stores the organization and branch identity in the local SQLite database. Later startup refuses a different identity for that same data directory. New print-job submissions must include matching `organizationId` and `branchId` and fail with `BRANCH_SCOPE_MISMATCH` otherwise. This is a defense-in-depth storage guard; the signed verifier now exists but **production enrollment is not implemented**: the configuration must ultimately be issued by the cloud after the administrator authenticates, signed, stored securely, and tied to a registered device. Changing branch requires an explicitly audited re-enrollment/migration workflow; never point another branch at an existing data directory.

Remote app updates, offline full ERP, printer execution, and synchronization are still not implemented by this foundation.

## Windows desktop prototype and installer build

The `branch-hub/desktop.cjs` Electron shell is now packaged by `.github/workflows/build-branch-hub-windows.yml` into a **prototype NSIS .exe** in GitHub Actions artifacts (only if the build succeeds). This is **not** the release-ready single installer promised for branches. It supports a manual protected pilot enrollment, not automated real branch enrollment, provisioning of trusted TLS for tablets, POS transaction processing, physical printer execution, cloud synchronization, remote update rollout, or automatic recovery. The prototype deliberately shows an unconfigured state rather than silently selecting an organization or branch.

The packaged desktop no longer reads `branch-config.json` or accepts environment-provided shared tokens. If legacy configuration or orphaned branch data exists, startup stops for recovery review without deleting anything. The standalone CLI shared-token path is only for isolated developer labs.

The new local receipt API stores **draft records, not approved/final sales**. Nothing here debits inventory, receives payments, posts ledger journals or performs cloud sync. No real sales should be made through the prototype.

## Local database backup prototype

The Branch Hub exposes a **server-side only** `createLocalBackup()` method using SQLite `VACUUM INTO`, then verifies `PRAGMA quick_check` and the embedded organization/branch identity. Backups live under the per-branch data folder in `backups/`, retain the pending sync outbox and do not acknowledge unsynced events.

This is **not yet scheduled or off-machine backup**, nor encrypted backup, retention policy, or an administrator-approved restore workflow. The SQLite file may contain customer/transaction data: protect the Windows profile and backup folder and do not copy snapshots to shared/untrusted folders. Never overwrite a live DB while the server is running. Any restoration must verify that the target installation belongs to the same organization and branch.

A Windows installer may be produced only after GitHub Actions succeeds; generating the artifact does not by itself make the prototype safe for real sales.


## Approved local-first development track (draft)

See [Premier Local Hub — مراحل التنفيذ](../docs/architecture/PREMIER_LOCAL_HUB_PLAN.md).
The dependency-free release contract verifies an Ed25519 signed manifest, release
sequence, enrolled channel/branch, schema compatibility and artifact SHA-256.
Run `npm test --prefix branch-hub`. This is a verification primitive only.
No signing infrastructure, auto-download, update activation, remote enrollment,
or production release is enabled. Existing receipt endpoints remain draft-only.


## Central enrollment experiment (not exposed as a web endpoint)

`control-plane/issuer.cjs` is a server-side-only, isolated registry for the
pilot security contract. Its signing key and registry must never accompany
the Windows package. It requires an injected online authorization function,
not a username, role label, permissions array or branch supplied by a client.
The test uses a temporary SQLite registry; this is not a production central
database and no Cloudflare handler, production issuer or database migration
is enabled.

`control-plane/premier-authority.cjs` provides the candidate online adapter:
verify Supabase Auth, read the selected active branch using the same user
JWT, then ask the existing `desktop_portable_print_context` RPC for its
branch-management check. Only an explicitly configured pilot branch and
organization can pass. The bridge grants read-only Hub diagnostics for
managers; it intentionally grants no business-operation rights. Real cloud
responses are not exercised by automated tests; the HTTP adapter is tested
with synthetic response fixtures. It must not be treated as the final ERP
permission mapping.

The issuer requires expiring one-use public-key challenges for initial
registration and renewal, binds the manager/user and branch, preserves a
single hub ID/key per branch across lease expiration and restart, assigns a
stable device ID, signs only server-derived permissions, and persists device
and user revocation with monotonically increasing snapshot sequence. The
browser helper signs device challenges with the non-exportable P-256 key
and checks the expected branch, organization and user. Current pilot limits:
24h hub lease, 8h device grant and revocation snapshot. The production hub
must receive and apply fresh snapshots securely; an offline hub cannot see
new revocations until it reconnects or its previous authorization expires.
A revoked *device key* cannot obtain another grant; this is not hardware
attestation. Blocking a user stops that identity registering additional keys.

No single-hub takeover/reset, user unblocking, automatic certificate
provisioning, automated secure desktop enrollment, or provider
deployment is implemented. No real branch is enabled. The eventual central
registry must be durable and transactional in PostgreSQL, with protected
signing, no replacement until prior ownership is conclusively fenced, an
authenticated/authorized HTTPS endpoint, explicit manager device approval,
rate limits, off-machine recovery, audit/monitoring, and per-operation
permission parity. There is no financial authority in this experiment.

Run `npm test --prefix branch-hub` to exercise the isolated issuer, existing
Hub server, Web Crypto client, and release verifier.

### PostgreSQL registry candidate

The same issuer now supports `createPostgresPilotIssuer({pool, signingKey,
authorizeOnline})`, in addition to the SQLite lab factory. The Node PostgreSQL
pool is supplied by the trusted server, never by a client. The experimental
schema is in `control-plane/postgres/schema.sql`, **outside the Supabase
migration directory**. It is intentionally not applied to the Premier
production database.

A dedicated non-owner issuer login must inherit the NOLOGIN
`premier_hub_issuer` role. The registry schema denies PUBLIC, anon,
authenticated and service_role; RLS policies and narrowly scoped ACLs allow
the issuer only the statements it needs. Identity bindings and audit cannot
be modified through that role; only lease, snapshot sequence, device
revocation and the central clock are updateable. Only challenge rows may be
deleted. The issuer is trusted across branches, so actor/branch verification
is still performed in the common issuer. No user-facing database API is
exposed. The registry stores public keys and IDs, never the signer private
key, user access tokens, payment data or ERP data.

The initial pilot deliberately serializes issuance on the singleton state row
(`FOR UPDATE` within PostgreSQL READ COMMITTED), with short lock/statement
timeouts. This is safe for infrequent enrollment, but not a production
throughput benchmark. Online authorization is outside the critical section;
the prototype still has an authorization-to-commit race to address before
real activation (e.g. a centrally managed permission/approval version checked
inside issuance). Unknown commit outcomes do not return credentials and are
not automatically retried. A fresh challenge/inspection is required.
A restore/failover protocol that prevents stale central state and old
authorization from returning remains mandatory before any branch is enabled.

The dedicated PostgreSQL CI uses a disposable loopback service container
(`postgres:16`) with a separate app login. The test refuses arbitrary
database URLs or a pre-existing registry, and uses no deployment secrets.
The local Node tests also exercise the PostgreSQL adapter using a fake pool
for parameter binding, integer parsing, elevated-role rejection and uncertain
commit. These tests do not replace the real PostgreSQL integration suite.

### Explicit pairing approval and settings panel (disabled by default)

First enrollment now has two possession checks: a successful challenge creates
an expiring pairing request (15 minutes), not a grant. The manager compares
the full public-key fingerprint with the device, explicitly approves/denies
the scoped request, then the original requester obtains and signs a new
challenge. The second completion consumes approval and binds the device/hub
in the same transaction. A manager may explicitly approve their own hub
request; this is not two-person authorization. A denied or expired request
cannot issue credentials. Existing consumed approvals are bound to exact
branch/org/user/key; new keys and different actors require review. Revoked
devices/users are still rejected. Pairing requests, decisions, and consumptions
are separate append-only registry records. The review schema is intended for
a fresh isolated database; no real installation has been migrated.

`control-plane/pilot-api.cjs` is a framework-neutral Fetch Request boundary
for a trusted same-origin HTTPS host, disabled by default. Only fixed JSON
POST paths beneath `/api/local-hub/v1/` are allowed. It checks origin, body
size and bearer syntax, delegates online branch/role checking to the issuer,
redacts unexpected errors, disables caching, and does not automatically retry.
The deployment host must construct Request.url from a trusted TLS listener
and route, implement connection/rate/time limits, securely configure signing
and PostgreSQL, and explicitly enable the pilot; no deployment handler or
live endpoint is provisioned by this commit. Manager-only candidate Supabase
authorization still permits diagnostic reads only. An admin decision is not
a signed grant or proof of connectivity; revocation is central until delivered.

The existing Premier Settings page contains the Arabic/English Local operation
devices tab when `VITE_LOCAL_HUB_PILOT_ENABLED === 'true'` and the current
user has settings.manage. The panel uses the active accessible branch and
existing online session, not arbitrary endpoints or pasted tokens. The
feature flag remains off by default. The UI calls the same-origin API only;
a protected host must mount it before enabling the flag. There are no
shipping secrets, no provider deployment, no production migration.
The UI and PostgreSQL CI run with synthetic fixtures only.


### Protected Windows startup (manual pilot)

The packaged desktop runs the signed Hub only in its privileged Electron
process, bound to 127.0.0.1. An administrator supplies the issuer public-key
SHA-256 fingerprint independently at the first launch using
`--premier-issuer-pin=<64 lowercase hex characters>`. Import a JSON
descriptor with exactly organizationId, branchId, userId, centralPublicKey
(base64url Ed25519 SPKI). Verify the displayed scope and independent pin.
The desktop generates its own Ed25519 key, exports only the public
registration request, signs the same scoped two-minute challenge used by the
issuer, and requires manager approval before importing the final signed
enrollment and revocation response. The same public identity is reused for
renewal. Fresh signed revocations can be imported separately. This is a
manual test exchange, not a deployed online enrollment experience.

The identity, central pin, signed authority and clock high-water are stored
via Windows Electron safeStorage (DPAPI), in authority/identity.dpapi within
the Windows user profile, outside the branch SQLite data/backup directory.
Missing, unreadable, expired, cross-branch or rolled-back authority blocks
startup. No plaintext fallback, no silent identity reset. The status view
confirms startup only after the listener binds; it never asserts a sale or
print was completed. The sandboxed renderer has no credential IPC. The
protected authority file is not part of ordinary SQLite backups.

DPAPI protects the identity at rest under the Windows user. It does not
encrypt the SQLite database or defend against malware running as the same
user, a Windows administrator, or coordinated rollback of the entire
Windows profile and database. Windows profile recovery, issuer-key rotation,
automated HTTPS pairing, timely revocation refresh, LAN certificate trust and
real device acceptance remain mandatory. Separate Windows CI runs the
Electron safeStorage smoke in two actual processes with one Windows account;
unit tests use a simulated authenticated-encryption adapter instead.

### Opt-in automatic lease maintenance (not deployed)

The next pilot builds on the already approved protected Windows identity.
An administrator may independently supply the HTTPS renewal origin with
`--premier-renewal-origin=https://pilot.example.test` and the same
`--premier-issuer-pin=<fingerprint>`. For newly provisioned identities, add
`renewalOrigin` to the descriptor and confirm the independently supplied
value. For an existing protected identity use the native "اعتماد مركز التجديد
التلقائي" menu after launching with those switches. This attaches the
origin without regenerating the key or changing branch data. An established
origin cannot be replaced without review. No network is attempted for an
unenrolled or unconfigured identity.

Every 15 minutes, the privileged desktop requests fresh signed authority via
the one fixed HTTPS endpoint. It uses a domain-separated Ed25519 signature
over the exact operation, origin, org, branch, hub ID, epoch, public key,
timestamp and random nonce. No manager JWT/password/cookie is persisted or
sent, no redirects, no browser security changes, no arbitrary endpoints.
Requests time out after 12 seconds. The central API must be separately
enabled with `maintenanceEnabled: true` and supply an independent
`authorizeRegisteredHub(scope, signal)` callback. This callback MUST
re-check current pilot enablement, active organization/branch, the original
registered owner's explicit current management permission, and device
authorization. Returning exact true is the only allow result. The existing
Supabase JWT-based authority adapter cannot supply this decision without a
new narrowly scoped, trusted server-side authority bridge; no permissive
fallback or production credential was added.

The issuer verifies proof, current identity/epoch, bounded time, and
transactional append-only nonce receipts before responding. Successful
requests are limited to one per branch per 30 seconds. Failed proofs do not
mint credentials. Host-level rate/network/connection limits are still
required for invalid requests. The new PostgreSQL table is a review-only
isolated registry schema, not a Supabase migration; the append-only receipt
retention/archival policy must be designed before scale. The current
authorization callback runs inside the issuer transaction with a bounded
timeout, but is not atomic with an external ERP authorization change.

Refresh does not roll the enrollment issuance time, so an active device
grant is not invalidated by ordinary refresh. Within one hour of expiry the
same device requests renewal. If a previous renewal committed but the
desktop lost its response, a fresh proof retrieves that already renewed
enrollment and a newer snapshot, not another lease extension. Real renewal
still requires reissuance of old browser user grants. Successful responses
are fully signature/scope/rollback checked before stopping the local
listener, and checked again before committing. The prototype restarts the
loopback listener when installing valid authority; before business traffic
an uninterrupted authority switch and draining plan are mandatory.

Network errors do not change existing local authorization. Explicit server
denial or disablement does not mint a new lease; the last signed offline
authority retains its existing expiration. An unsigned HTTP error is not
a centrally signed hub suspension. Immediate persisted signed suspension,
first-time online pairing, browser grant renewal, production authority bridge,
provider endpoint, and trusted LAN TLS remain future work. No actual API
deployment or financial authority is enabled by this change.

### Current branch authority and irreversible signed hub suspension (review pilot)

The independent maintenance callback now has a concrete, disabled-by-default
PostgreSQL adapter: `control-plane/registered-hub-authority.cjs` exports
`createPremierRegisteredHubAuthority({pool, enabled:true})`. It uses a
read-only transaction, a restricted login and a parameterized query; no
JWT impersonation, privileged service key or security-definer helper. The
review-only `control-plane/premier-authority/review.sql` establishes a private,
explicit hub/owner/branch/key approval table, scoped restrictive RLS read
policies and minimum column grants. The query was written after reading the
current Premier helper definitions and metadata only: active branch and
organization, active user, home/owner/delegated branch membership under the
same existing rules, and both pos.view/settings.manage (or active super_admin).
It additionally denies deleted/banned/anonymous Auth identities. Tests use
synthetic isolated PostgreSQL fixtures, not live user data. No production
DDL was applied. A missing/disabled approval is a denial, never a fallback.

The server host must provide a dedicated connection pool configured with
connection timeout and a restricted login member of
premier_hub_authority_reader, no inherited additional roles, no schema CREATE,
no executable non-system SECURITY DEFINER functions, and no unexpected
accessible non-system relations. The adapter verifies these gates in the
transaction. This is defense in depth, not a complete credential-security
audit: before enabling, inspect all actual grants/functions, role membership,
auth schema policy ownership/hosted permissions, TLS and connection settings;
confirm authorization parity on an isolated copy of Premier's real schema.
The review schema is intentionally outside Supabase migrations; an authorized
administrator would provision exact approved hub bindings separately. An
ERP authorization change and registry issuance are not cross-database atomic.
No active central service is deployed.

The admin panel can now request irreversible hub suspension (distinct from
a user device revocation) for the active branch and exact registered hub ID,
with explicit confirmation. The issuer records the decision once, with an
administrative actor and audit entry in an append-only table. It refuses new
hub/device enrollment, renewal and new revocation snapshots for that hub.
A correctly signed maintenance request for the same registered key can
retrieve the central Ed25519 signed terminal decision even when its owner
is no longer authorized or the independent authority callback is down.
The UI deliberately says delivery is unconfirmed; no delivery ACK exists.

The desktop validates the terminal envelope against its pinned central key,
branch, organization, hub ID, epoch and key fingerprint before disruption.
It fences new protected operations immediately in memory, persists the
signed stop with DPAPI, then closes the loopback listener. On successful
persistence it refuses old or fresh enrollment, normal startup and
registration proof after restart; branch database files are preserved.
Manual signed stop import is also available. If writing or closing fails,
it reports the precise unconfirmed state and fences the current process;
it does not claim a durable stop until stored. There is no automatic
resumption or replacement workflow. Valid offline authority cannot be
withdrawn instantly from a device which has not received the signed stop;
the original signed expiration remains the bound. A coordinated rollback of
the Windows profile/state or old binaries is still outside this pilot's
threat guarantees. Production needs an independent recovery/rollback fence
and authentic delivery acknowledgement before irreversible administrative
actions are relied on at real branches.

### Isolated local screen preview (P2a)

The separate Vite entry reuses the existing Premier login layout, not a new
POS. In a checkout with the root dependencies installed, run
`npx --no-install vite build --config vite.local-hub.config.ts`.
The Windows artifact workflow builds and validates this folder before packaging
it as isolated resources. An enrolled, running desktop can open it via
«فتح معاينة Premier المحلية» (local-link menu) at its loopback address.
The preview does not accept credentials, mount cloud auth, register a worker,
execute business operations or start printing. The page contains no branch
data. Its CSP disallows outbound connections. Arabic uses the available local
system font until offline font assets are separately bundled.

`node --test branch-hub/local-ui.test.cjs` checks the server isolation using
synthetic signed enrollment; `node branch-hub/local-ui.browser.mjs` exercises
the actual generated assets with Playwright Chromium and WebKit device profiles
after installing browser dependencies, with all WAN destinations blocked.
These are not real iPhone/tablet tests. Desktop LAN binding, actual browser
grants/authorization, POS/accounting transactions, sync and automatic signed
release activation remain gated. A previously suspended identity must remain
suspended; do not delete its files to run this preview.
