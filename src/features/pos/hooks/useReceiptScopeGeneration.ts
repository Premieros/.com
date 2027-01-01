import { useRef } from 'react';

/** Receipt history survives an ordinary workspace reset, but not an actor or
 * branch selection change. A monotonic generation also retires delayed
 * receipt completions after A → B → A without storing any extra record data. */
export function useReceiptScopeGeneration(branchId: string, actorId?: string | null, sessionActorId?: string | null, active = true) {
  const key = JSON.stringify([branchId, actorId || '', sessionActorId || '', active]);
  const scope = useRef({ key, generation: 0 });
  if (scope.current.key !== key) {
    scope.current = { key, generation: scope.current.generation + 1 };
  }
  return scope;
}
