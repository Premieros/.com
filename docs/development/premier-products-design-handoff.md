# Work Products visual-pilot integration checklist

The combined shared foundation is PR #488 (includes #487; do not merge both). This document is not a Products implementation. The independent Work Products patch is not part of this PR.

- Obtain the transferable Work diff and test report, and pin its original base and the current Premier main SHA. Review the file list; preserve open #485/#486 and avoid editing their files unless a separately reviewed conflict requires coordination.
- Prefer `DesignSurface`, `DesignListPanel`, and `DesignDetailSection` instead of duplicating page shells. Keep the existing list/detail route, back navigation, search and pagination, one contextual title/main action, and existing rendering for loading/empty/error.
- Use synthetic fixtures only. Capture before/after at 360, 768 and 1440px in Cairo Arabic RTL and English LTR, light and dark; inspect layout overflow, touch, keyboard focus, filter/search/reset, permission-denied state, and empty/short/long lists.
- Rehearse leading-zero barcode/SKU search and scanner-as-keyboard, stock quantities and statuses, selected-branch boundaries and permissions, and preservation of save/delete/archive/history behavior versus main. No production stock changes, sales, or printing.
- Require exact-head TypeScript, unit/component, branch/permission, and browser tests before approval. Report expected differences explicitly; keep product Work and design infrastructure separate until the patch is available and reviewed.
