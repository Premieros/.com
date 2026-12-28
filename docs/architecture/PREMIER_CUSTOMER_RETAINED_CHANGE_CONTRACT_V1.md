# Premier customer retained cash change — contract v1

**Status:** proposed, documentation only. **Source baseline:** Premieros/.com
`dcc3096f9a6b09d758cdccd57573cd15aeddd268` (tree
`25599f39414ffab5a3a0b74d2b95b08fe644f840`). No new runtime, SQL,
permissions, customer records, deployments, migrations, or production
measurements are part of this contract.

## 1. Business decision and boundary

Draft assumption for accounting-owner review: on an eligible cash sale, a
customer may explicitly elect to keep their change with the branch for future
purchases. The returned-change flow remains the default. Customer credit means
money the business owes that customer, not an invoice receivable or permission
to buy on debt. It does not automatically settle an earlier invoice, transfer
between customers/branches, become a discount or tip, or enable generic deferred
sales. This is Premier only; no Jonas, Ledge or external provider changes.

Cashier sees three distinct amounts: tender received, amount applied to the
invoice, and change returned/retained. The customer must be a registered,
eligible active customer in the invoice branch and selected before confirmation.
No guest/QR-only identity, cross-branch account, employee-opening-balance
shortcut, unidentified payer, unconfirmed cash, or silent default to retention.
The recommended first supported scope is online-only single-cash tender, in a
verified open shift for the active branch. Mixed payment, noncash retention,
offline queuing, shiftless direct sale and cross-branch credit are not enabled
until separately designed and proved. An unsupported attempted retention must
be refused explicitly, not turned into a different payment.

For a later purchase, a distinct explicit retained-credit tender can pay an
authorized amount of this same registered customer's **new** invoice. It does
not itself make a sale on account. Supporting a cash remainder with a credit
tender requires its own explicit atomic tender model, not claiming that this is
already supported by the normal cash or split editor. Initially supported
redemption must include full credit coverage or exact credit+cash for a new
invoice only. No silent payment-method substitution or old-debt application.

## 2. Evidence at baseline

| Existing source | Current behavior to preserve |
| --- | --- |
| `src/lib/posMath.ts`, `src/features/pos/components/checkout/PaymentPanel.tsx` | Normal tender above total computes change; ordinary split requires exact total. Existing 'credit' option is employee-only debt, not customer-funded credit. |
| `src/features/pos/hooks/usePosOrderBase.ts`, `usePosOrder.ts`, `src/features/pos/services/payment.ts` | Direct/linked settlement pass tender as `p_paid_amount` and keep a pending attempt for ambiguous transport outcomes; offline capture is a separate durable outbox. |
| `20260902060000_sale_financial_authority.sql` | Authoritative sale core calculates total and clamps applied `paid_amount` to total; direct insertion is not the financial path. |
| `20261027191000_enforce_financial_rpc_branch_authorization.sql`, `20261214114000_receive_payment_selected_invoice_projection.sql` | `receive_payment` enforces payer+branch and rejects amounts above AR/open invoice; posts debit cash/bank, credit AR. Not a customer-credit deposit or allocation endpoint. |
| `20261002204500_pos_sale_idempotency_guard.sql`, `20261219192524_protected_payment_attempts.sql` | POS/receipt attempts have durable identities with branch, payload and actor checks; replay returns the original result; resolve is not another financial operation. |
| `015_accounting_schema.sql`, `20260923170000_finance_treasury_model_and_query_stabilization.sql` | Seed chart includes AR/AP/VAT/loans but no dedicated customer-advance liability mapping. |
| `20260920203500_history_unlimited_read_guard.sql`, `src/features/accounting/customerStatement.ts` | Existing party statements sum customer-tagged journal rows; gross AR and available funded credit require distinct explicit projections and history. |
| `20260918043000_shift_day_close_full_restructure.sql`, `src/features/trade/services/shiftClosingFinancials.ts` | Day/shift cash sales use invoice amounts; advance inflows/outflows must reconcile without reclassifying sales or altering a closed snapshot. Recheck effective later definitions before implementation. |
| `src/features/pos/components/checkout/ReceiptSettlementSummary.tsx`, `src/features/trade/pages/SalesPage.tsx` | Receipt and reprint currently derive returned change from tender or recorded invoice amounts; new retained amounts must be durable and not guessed on reprint. |
| `docs/architecture/PREMIER_ARCHITECTURE_V2_BLUEPRINT.md` §16, `docs/ERP_DEVELOPMENT_ROADMAP.md` ERP-10 | Advance/unapplied cash and customer wallet are target capabilities, not implemented guarantees. |

The baseline source search found no `payment_allocations`, customer-advance,
deposit or wallet ledger in application/migration code. Existing legacy
`customer_payments`, `supplier_payments` and `sale_payments` are not a
general-purpose advance/credit ledger. A field called `unapplied` in an AR
receiver result is not an advance contract. No tests or production queries were
run for this documentation change.

## 3. Accounting and posting invariant

All illustrations are synthetic EGP; amounts are server-normalized to integer
minor units or exact decimal two-place amounts before comparison. No floating
point balances, negative credit, extra sales, or direct money-table writes.
Revenue/tax split remains the normal server-calculated invoice split, not
client-provided totals. Let S be authoritative invoice total and T the verified
cash tender, with T >= S. Default change is T-S returned. If retention is
affirmed, credit D=T-S, D>0, and returned change is zero. A stale quote,
customer, branch, shift or consent requires re-confirmation.

| Event (synthetic sequence) | Financial entries (conceptual; use existing authorized accounting authority) | Result |
| --- | --- | --- |
| Cash sale S=100, T=120, default return | Debit cash 100; credit sale/tax 100 | Invoice paid 100; returned 20; retained 0; stock once. |
| Cash sale S=100, T=120, opt-in retention | Normal sale: debit cash 100; credit sale/tax 100. Linked advance: debit cash 20; credit customer-advance liability 20. Both commit together. | Invoice paid 100; returned 0; retained 20; drawer +120; AR unchanged; stock once. |
| New invoice 15, explicit use 15 credit | Debit customer-advance liability 15; credit sale/tax 15 (or credit AR if normal invoice journal first establishes a 15 AR debit, with both legs atomic). | New invoice paid 15 by retained credit; drawer +0; credit remaining 5; stock once. |
| New invoice 10, funded credit 5 plus actual cash 5 | Debit liability 5 and cash 5; credit sale/tax 10 (or balanced corresponding AR application legs). | Invoice paid 10; drawer +5; credit remaining 0; stock once. |
| Alternatively refund unspent 5 credit as cash | Debit liability 5; credit cash 5; linked refund receipt. | Credit remaining 0; drawer -5; no revenue or inventory changes. |

Retaining cash is not a second standard sale or ordinary AR receipt.
`sales.paid_amount <= sales.total` remains invariant, including partial returns;
the ordinary collector must still reject `PAYMENT_EXCEEDS_AR` and
`PAYMENT_EXCEEDS_INVOICE`. No generic receipt/payment-method correction may
reinterpret an advance posting or alter its source receipt. Cash-tender total
in financial outputs must never imply that gross tender all paid the invoice.
A party statement must show credit available separately from outstanding debt,
while any combined net position is clearly labeled. Total liability mapping
equals aggregate credit balances for the same branch/currency, not a duplicate
AR balance.

### Returns, refunds, and corrections

- Returning or cancelling the original merchandise reverses only the sale
  according to the existing audited sale-return authority. Its retained change
  is a distinct liability that persists until used or explicitly refunded.
  Example: original sale 100/120 retained20, later full goods return in cash
  refunds invoice's 100 once; retained credit 20 remains. Do not refund 120
  unconditionally or erase the retained balance.
- If cash retained is itself voided/refunded, only unused credit may be refunded
  from an authorized open shift through a distinct append-only debit-liability /
  credit-cash event (separate receipt, amount, actor, reason and source linkage).
  A duplicate replay never issues two refunds. Consumed credit cannot be
  refunded until explicitly restored through the linked redemption reversal.
- A return on a sale paid with retained credit restores its exact funded-tender
  portion, never mints a second cash refund. E.g. return the full 15 redemption:
  debit sales-return/tax adjustment 15; credit liability 15; normal item
  return handled once by existing authority. Credit returns to 20, cash
  unchanged. Partial merchandise returns on credit+cash must follow an approved,
  deterministic refund-allocation policy across the original tender components;
  preserve each component's maximum remaining refundable amount and refuse
  ambiguous allocation. Until tested, unsupported refund methods are blocked,
  not silently cash-refunded.
- All partial returns must be cumulative and exact across attempts; no amount
  refunded/restored above its original source. Never edit/delete an original
  posted event or a closed shift/day snapshot. Correct through a new authorized
  event dated to the open accounting/shift period, retaining original IDs.
- No correction path may weaken existing return/stock/approval or payment
  method authorization. Do not advertise the credit feature if its permitted
  lifecycle cannot complete safely.

## 4. Proposed data and authority contract (not implementation)

Before development, verify current migration replay and chart resolution in
a disposable database. Add one dedicated mapped customer-advance liability
account per branch (or approved canonical organization chart+branch dimension);
verify mapping uniqueness, existing accounts/rights and balanced journals.
Never repurpose user-defined account codes, silently create/overwrite conflicting
mappings, mutate historical data or backfill inferred balances. If mapping is
missing or incompatible, refuse the feature for that branch.

Proposed conceptual storage is an immutable event ledger with separate
allocation link(s), not a mutable standalone `customers.balance` field:

- Credit source/event identity, branch, organization from authoritative branch
  scope, currency, registered customer identity, kind (retained tender,
  redemption, refund, restoration/reversal), positive exact amount, source
  sale/payment and allocation references where applicable, original event
  linkage, operator, reason/consent, shift and business day, journal/treasury
  reference, operation identity, created timestamp. Balance is a derived
  confirmed projection; no unrestricted table CRUD or cross-branch joins.
- Branch/organization/customer/currency relationship checks and durable
  referential linkage on every operation; customer reassign/deactivate/delete
  cannot erase or move nonzero credit. Same organization alone is insufficient:
  each credit remains branch-specific, including privileged reporting.
- Redemption/refund serializes same branch/customer/currency availability;
  concurrent attempts cannot overspend. Each allocation is linked and bounded
  at original source/event level. Define deterministic source consumption and
  restoration (e.g. oldest eligible unspent source) in the reviewed policy,
  not arbitrary credit subtraction.
- Sale, invoice paid amount, original tender allocation, advance event,
  appropriate journal, treasury/drawer effect and idempotency result commit
  atomically or none do. Separate compensating writes, ad hoc manual journals,
  a generic AR payment call after sale, or a UI-only balance are unacceptable.
- Preserve authoritative pricing, stock, discount, invoice numbering and
  existing POS and accounting guards. Validate user/branch/active shift and
  separate applicable retain/redeem/refund permissions inside the server.
  Explicit permissions require review; no automatic grants or role widening.
  Authority for refund and return must be explicit, with approval policy
  reviewed against existing money-moving controls.
- Existing idempotency semantics must cover the new kind, customer's affirmed
  retention choice, customer/branch/currency, tender, applied amount, credit
  delta, allocation, source references, shift and actor. Gross tender and
  server-confirmed actual outcome are persisted, including response recovery
  after timeout. Exact same logical attempt returns original receipt; changed
  payload or owner is rejected. Unknown outcome requires resolution, never
  issuance of another unchecked event with a fresh key.
- Do not queue new retention, redemption or refund operations offline until a
  separately approved conflict/authority/replay contract covers actual device
  operation. If connection drops before/after request, preserve attempt status
  and verify against server; no fallback to a normal sale or second cash receipt.
  Ordinary checkout and existing offline path remain unchanged when not opting in.

## 5. Cash and reporting consistency

A retained deposit is **drawer inflow apart from cash sales**; redemption is
noncash payment funded by previously received money; refund is separate drawer
outflow apart from a merchandise return. Use exactly one authoritative cash
projection/journal source for each, with explicit source references to prevent
double counting where both journal and drawer events are visible. Existing
cash-sales total must continue representing only applied invoice cash.

Receipt/sale detail/reprint must use persisted confirmed outcomes, displaying
invoice total, applied cash/credit, actual cash received, returned change,
retained change, and distinct remaining credit where known. Original receipt
must not recalculate its past remaining balance from current live credit state.
Customer statement shows retained events, allocations and refunds; reports and
Excel keep signed history, separate gross AR and credit available, and reconcile
to trial balance without reclassifying revenue. An open business day may include
multiple/partial shifts. Each cash event belongs to the actual open shift and
business day; a later redemption in a different shift must not add cash again.
After midnight, correction belongs to current authorized shift/date and does
not rewrite an already approved close report. Verify day, shift, cash drawer,
cash ledger, source receipts and journal independently before release.

## 6. Exact acceptance matrix (synthetic only)

All values below must be checked against the native server outcome, accounting
lines, invoice/stock, actual workflow UI, receipt/reprint and applicable
shift/day/customer reports. No real customer or financial transaction for QA.

| ID | Case | Required result |
| --- | --- | --- |
| A01 | 100 cash sale, tender 120, no opt-in | Paid 100, change returned 20, no liability event, cash +100; legacy stock/sale unaffected. |
| A02 | Same sale, eligible customer explicitly retains | Paid 100, returned 0, credit +20, drawer +120, two balanced linked posting legs, one stock deduction. |
| A03 | Tender 100 exactly or 99.99, or invalid/overprecision/overflow amount | No retention with zero change; underpayment retains nothing and follows original refusal/eligible path; invalid amount refused, nothing written. |
| A04 | Tax/discount/final server quote changes from preview; customer/shift changes before submit | No credit based on stale figures or consent; require refreshed confirmation. |
| A05 | No registered payer, QR-only guest, inactive/mismatched customer or other branch/org | No retained-credit operation or fallback posting; no data visible or changed across scopes. |
| A06 | Noncash, existing unsupported split, shiftless or offline retention | Clearly refused; normal supported methods unaffected without opt-in. |
| A07 | Customer also owes existing invoice 40; retain 20 | Old invoice remains outstanding 40; available credit 20, gross AR and any net separately labeled. |
| A08 | New invoice 15 fully funded from available 20 | Credit 5; paid 15 by explicit credit; drawer +0; one sale/stock movement, balanced journal. |
| A09 | New invoice 10 with available 5 and verified cash 5 | Credit 0; exact applied tender allocation; drawer +5; sale paid 10, one stock deduction. |
| A10 | New invoice asks to apply more than available credit; two simultaneous attempts each request 15 from balance 20 | Refuse over-allocation; simultaneous committed use totals <=20, no partial unconfirmed sale. |
| A11 | Cash refund of unspent 5, no merchandise change | Drawer -5; liability -5; append-only linked refund; correct shift; no sales, AR or inventory effect. |
| A12 | Refund request exceeds unspent credit or lacks approval/current shift | Entire operation refused; no cash/credit/journal change. |
| A13 | Original 100 sale later returned in cash after 20 was retained | Normal goods-return refund 100 once, independent credit 20 remains unless separately and validly refunded. |
| A14 | Redemption 15 returned in full, or partial 5 then remaining 10 | Restore exactly 15 total to original credit source(s), drawer +0, ordinary stock/tax reversal exactly once per return; no restoration beyond 15. |
| A15 | Return of funded-credit+cash sale | Enforce approved tender refund allocation; cumulative cash/credit restoration <= respective original components; no ambiguous fallback. |
| A16 | Exact retry, lost response, concurrent replay, different tender/retention choice with same key | Original committed result once; payload mismatch rejected; no duplicate sale/stock/advance/refund/journal. |
| A17 | Actor or branch changes while pending / reload after timeout | Only authorized original attempt may resolve; no cross-scope state leakage or second attempt. |
| A18 | Failure after one internal posting but before final commit | All financial, inventory, sale, allocation and credit changes rolled back; invoice not falsely shown paid. |
| A19 | Shift A retains 20, Shift B of same day uses15, Shift C refunds5 | Drawer effects +120, 0, -5 for the example sequence; cash-sales applied only 100; credit 0; shift/day/GL totals reconcile without duplication. |
| A20 | Linked order has sent-item partial settlement, remaining items unpaid; only first 100 bill is settled with 120 retained | Credit is 20 against actual scoped confirmed first invoice; remaining unsent/unsettled order unaffected; no duplicate credit on later settlement. |
| A21 | Credit operation on next business day after original close | New authorized date/shift; closed snapshot and historical receipt unchanged; same customer credit carries correctly. |
| A22 | View immediate receipt, reprint, customer statement, reports/Excel after later use/refund | Original retained 20 and returned 0 persist; present balance reflects subsequent events separately; journal-liability equals scoped credit; no fabricated old history. |
| A23 | User lacks retain/redeem/refund permission; other authorized branch user; customer reassignment/deactivation | No illicit posting/reading or balance migration; permission checks apply server-side; valid own-branch read remains. |
| A24 | Missing/wrong liability mapping or account linkage | Refuse before any money/product write; no automatic dangerous mapping change. |
| A25 | Online response ambiguous; network returns; offline mode selected | New feature fails closed for offline operation; resolve previous identity; explicit ordinary path only if new attempt confirmed safe. |
| A26 | Legacy selected-invoice or aggregate AR overpayment, ordinary cash/split/manual transfer, existing sale return | Existing guards and supported behavior preserved, no "customer advance" interpretation without explicit new operation. |
| A27 | Post-sale printer unavailable, retry print | Financial success stays committed; retry print reads original receipt only; no re-charge or extra credit. |
| A28 | Branch/currency/account summary while activity in another branch | No cross-branch balance attribution; one branch's aggregate cannot change another; organization report only authorized subscopes. |

## 7. Delivery gates and test anchors

1. Review and approve accounting model, explicit consent UI, eligible customer
   types, branch liability account mapping, allowable new-invoice tender
   combinations and partial-return allocation, refund permission/policy and
   shift handling. This document is not approval of runtime or a migration.
2. Isolated migration/design rehearsal against replayed native schema; verify
   all branch/organization guards, least privilege, no anonymous/direct ledger
   writes, customer reassignment/archival, concurrent use, idempotence and
   source/journal balance. Fresh synthetic fixtures only. Demonstrate forward
   migration without existing data or policy changes and safe release rollback
   strategy preserving posted evidence. If rollback would destroy posted
   ledger history, disable new operations safely instead of dropping records.
3. Implement native UI and server together, initially disabled until the full
   supported creation/use/refund/return/reprint lifecycle is verified. Test
   Arabic and English on relevant POS/customer/financial screens with synthetic
   branches, Chromium and WebKit; include pending retry and printer failure.
4. Extend/preserve baseline tests:
   - `tests/unit/receivePaymentSelectedInvoice.test.ts` and
     `tests/integration/accounting-payment-attempts.test.ts` (existing AR
     cap, branch/actor, receipt replay and journal guards).
   - `tests/unit/posSaleScenarioMatrix.test.ts`,
     `tests/unit/posFinancialSafetyHardening.test.ts`,
     `tests/unit/posSaleRetryFinancialMatrix.test.ts` and
     `tests/unit/posCommittedSaleResult.test.ts` (normal default change,
     exact replay, transport failure).
   - `tests/integration/pos-split-tender-idempotent-cycle.test.ts`,
     `tests/integration/premier-refund-core-atomic-failure.test.ts`,
     `tests/unit/customerStatementParity.test.ts` (split/return/statement
     parity retained, new separate synthetic native coverage).
   - New actual end-to-end acceptance cases A01–A28, including native
     accounting/shift and concurrent transaction verification.
5. Require full exact-head lint/typecheck/build, isolated native integration,
   UI and Chromium/WebKit tests, reviewed branch/account mapping, encrypted
   backup/verified recovery as applicable, separately scoped approval of the
   exact accounting migration, production target identity verification and
   successful post-deployment canonical checks before enabling any feature.
   No production writes or enablement from this draft. If a guard/check or
   approval is missing, leave feature disabled and continue unrelated work.
