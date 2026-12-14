/** Used only by screens opting into tighter natural-height lists. */
export function needsListViewport({ rowCount, hasMore, busy }: {
  rowCount: number;
  hasMore: boolean;
  busy: boolean;
}): boolean {
  return busy || hasMore || rowCount > 6;
}
