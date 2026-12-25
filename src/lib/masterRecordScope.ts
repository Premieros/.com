/** Resolve a master-data draft against the current authorized selected scope.
 * Editing never adopts the toolbar's active branch; the existing record owns it.
 * A new record uses the branch captured in its form, not an unrelated fallback.
 */
export function resolveMasterRecordBranch(
  selected: ReadonlySet<string>,
  formBranch: string | null | undefined,
  existing?: { branch_id: string | null } | null,
): string | null {
  const target = existing ? existing.branch_id : formBranch;
  return target && selected.has(target) ? target : null;
}
