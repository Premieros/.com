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

## Pilot verification on the combined release draft

The matrix above is the proposed replacement. For all four rows, the active
workspace checks the same generic create permission and the same generic send
permission separately. The server checks `pos.order.create` in `create_order`,
and `pos.send_kitchen` against the stored order and branch in `send_to_kitchen`.
The existing send path for a saved order may also require permission to edit its
cart. Public QR acceptance has its own RPCs and should be exercised independently.
Payment uses `pos.payment.take`. Preview/receipt and manual kitchen print retain
their existing permission gates.

The pilot regression preserves the confirmed order ID after saving even when the
kitchen response is lost. Repeating the send then uses that order. A timeout
before receipt of the *create* response has a different outcome. Creation does
not accept an idempotency key, and the terminal cannot infer which order was
created. Reconcile the active orders before trying a second create in that case.

A confirmed cloud queue row does not establish that a printer produced one
ticket. The queue uses a stable key per station and batch, but the browser can
fall back to the local agent when all queue acknowledgements are lost. The
first-branch test must cover a committed queue insert with a lost response and
agent recovery after submitting a job. Keep the proposed type gate disabled
until the queue, fallback and physical outcomes are reconciled.

1. Connect the cashier, KDS and a Windows print agent to the isolated pilot
   branch. Use dedicated test printers for the kitchen/bar and cashier. Record
   their firmware, the agent build, station mappings and device IDs.
2. Send one test order with two station destinations. Mark it served and add an
   item. Match the order ID and quantities on KDS, on queue jobs and on paper.
   The added item must be the only content of the subsequent kitchen ticket.
3. Interrupt the isolated device network after send acknowledgement, after
   queue insertion before acknowledgement, and at agent restart after spool
   submission. Track request outcomes, queue IDs, Windows spooler events and
   the physical number of tickets per station for each interruption.
4. Partially settle the sent lines, leaving an unsent item. Send and complete
   the final settlement. Retry the same settlement attempts and match each
   invoice to the source order, payment allocations, stock events and receipts.
5. Verify separate accounts for cash collection and manual printing, plus a
   second unauthorized branch. No test traffic may reach a live branch.
