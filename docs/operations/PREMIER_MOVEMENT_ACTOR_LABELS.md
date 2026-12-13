# Premier movement labels

Adapts Johna’s #690 to Premier’s 15 operational screens (16 sources, including separate collection and payment lists). The UI shows names for recorded cashier, salesperson, creator, requester, approver, receiver or reversal, depending on the source. Inventory ledger, purchases and expenses retain named fields in their custom exports. An absent actor is “Not recorded”; a lookup failure is “Name unavailable.” Labels use the actor’s current display name, not the email/username and not a claimed historical name snapshot. No missing actor is inferred or backfilled.

## Access and release boundary

- Only existing RLS-visible movement IDs, matching page permission and branch scope, can return labels. A no-login role with RLS enabled reads the genuine source row with the caller’s auth identity. It is not a member of an elevated application role and it has no role switch grant to any API role. It resolves only full names bound to recorded actor IDs. No direct directory grants to app users.
- The API accepts a fixed source list and up to 100 non-null IDs, not user IDs or dynamic table names. No credentials or operational rows are changed.
- Verify CI and assigned application roles in isolated environments before release. On hosted rollout, validate that the authorized migration owner can create/manage the no-login role and grant its existing authenticated membership. Do not replace the projector with a bypass-RLS database owner if role permissions are unavailable.
- Run the migration before relying on the frontend labels. When reversing a failed release, disable or revert the consumer first, then in a reviewed migration drop the public function, remove the projector-only users policy, revoke its grants, and drop the projector role. Do not rollback transaction data.
