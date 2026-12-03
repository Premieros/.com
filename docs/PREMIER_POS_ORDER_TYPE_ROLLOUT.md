# Premier staff POS order-type permissions: staged contract

This is a migration-blocking review tool and test contract only. It is not called
from the application, does not create permissions or alter branches/roles, and
cannot enable the mode. Current Premier permissions remain in force.

| Operator action | Stored type | Proposed create + send key |
|---|---|---|
| Table / dine-in | `dine_in` | `pos.order.dine_in` |
| Quick pickup / takeaway | `takeaway` | `pos.order.takeaway` |
| Delivery | `delivery` | `pos.order.delivery` |
| From car | `drive_thru` | `pos.order.drive_thru` |

The terminal resolves send permission using the persisted order type, not
the start wizard label. A table binding is valid only for a dine-in order.
No staff `online`, `quick`, `car` or `pickup` aliases are introduced. Public QR
placement, acceptance and tracking remain under their existing native paths.

## Fail-closed preparation

- Each future activation uses a server-derived snapshot of **all effective**
  roles of staff eligible for the target branch, including users with secondary
  branch access. The snapshot and review must use role identity, not titles.
  The review contract does not attest a caller-supplied snapshot is trustworthy.
  It cannot be wired to an activation endpoint until the server derives scope
  from native roles/membership and compares the reviewed revision transactionally.
- Both generic permissions are necessary but not sufficient for any proposed
  type; every type is explicitly reviewed. Neither create-only nor send-only
  can be translated without changing rights; both block, with no partial plan.
  Resolve such cases through a separate explicit role decision first, not by
  adding rights or dropping them silently. Roles with neither may only map to none.
- The existing legacy rule remains the default independently for create and send.
  Don't change permission defaults or revoke generic legacy keys in an initial
  release. A reviewed shape is not approval or activation.

## Operational cutover checklist

Runtime enforcement must use branch-authoritative configuration plus native
membership/ownership guards across staff create, persisted-order send, action
context, command wrappers and direct mutations. Account mismatch, role drift,
unknown type and approval failures fail closed in staged mode. Use a guarded
branch-only opt-in and keep the legacy branch path unchanged. Rollback turns
the branch back to legacy without changing the orders or their data.

A backend guard change must not be released alone. The currently generic
kitchen-send key is also read by cloud kitchen enqueue and several mutation
paths. Preserve automatic routing for a validated source order/station in the
same branch without implicitly authorizing manual print. Independently verify
manual print, receipts/reprints, settlement, discount, split/transfer, served
incremental resend, KDS and public QR. Existing permission on any of these is
neither implied by nor proof of the new create/send capability.

Pinned Premier review baseline: `1fedf389353548d0e5489d1d9acb4c9ebc4b01a1`.
Evidence: `src/features/pos/hooks/usePosPermissions.ts`, the staff order start
wizard, and migrations `20260917090000`, `20260930173500`, `20260914153000`,
`20261111110000`, and `20261119193000`.
