# Johna’s → PremierOS parity: 13 December 2026

This is a selective behavioral port, not a shared database or a merge of the repositories. Reviewed source PRs were merged in Johna’s; a merge there is not proof of deployment or compatibility in Premier.

| Johna’s source | Premier disposition |
| --- | --- |
| #689 expense saves and #662 open-shift refresh | Ported in this batch. Keep Premier multi-branch search, date visibility, routing, and accounting RPCs; order by recorded creation, use the branch's business date, refresh the shift, lock concurrent submits, reuse the key for identical retries, and check the posted row before confirming visibility. |
| #686 stale kitchen selections | Ported for Premier's branch editor. Intersect with eligible users and categories at opening and save; do not change backend grants or bypass its revalidation. A context for another branch cannot be submitted. |
| #688 bilingual errors | Adopted the kitchen eligibility message for this port. Larger cross-domain mapping remains separate: match only codes emitted by Premier; do not introduce Johna-only operational rules. |
| #673 raw-material purchase quick entry; #672 / #675 menu | Premier already has the purchase raw quick picker and its own newer sidebar/touch implementation; do not re-copy these components. |
| #682 report selection and compact filters | Premier already has filter work and distinct routes. Compare each report's route and behavior before any change; do not copy toolbar wholesale. |
| #670 report pagination/limits; #671 signed recorded consumption | Compare row sources and reconciliation with Premier's report and journal architecture; existing report work is not proof of parity. |
| #667 customer statement | Compare against Premier's existing customer statement and authorized invoice drill-down. |
| #690 movement actors | Requires its own Premier-specific row-bound lookup and cross-tenant visibility tests before adding screens; do not grant directory access or copy names/IDs. |
| #683/#687 day close and #684/#685 Staff POS | Separate changes with isolated clock/shift and sale/payment/printing checks; do not carry over a Johna repair, branch IDs, or bypass controls. |
| #661/#663 purchase corrections | Accounting/GL changes require separate audit and tests against Premier's own correction/journal contracts; no production backfill in this batch. |

No migration, live sale, printing change, or production modification is part of this PR. Local component checks use mock APIs; they do not certify the production data path or hardware.
