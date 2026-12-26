import { useEffect, useRef } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';

/** Consume a deliberate new=1 shortcut once. It must never save anything or
 * replace an active/recoverable draft. Wait for authoritative metadata. */
export function useQuickCreateIntent({ ready, allowed, blocked, open, clearStateOnConsume = false }: {
  ready: boolean;
  allowed: boolean;
  blocked?: boolean;
  open: () => void;
  clearStateOnConsume?: boolean;
}) {
  const location = useLocation();
  const [parameters, setParameters] = useSearchParams();
  const consumed = useRef<string | null>(null);
  useEffect(() => {
    // The browser may reuse a history key on direct hash navigation. Rearm
    // when the consumed parameter has actually gone away, not merely when
    // React Router creates a new key. This still deduplicates StrictMode.
    if (parameters.get('new') !== '1') {
      consumed.current = null;
      return;
    }
    if (!ready || consumed.current === location.key) return;
    consumed.current = location.key;
    const next = new URLSearchParams(parameters);
    next.delete('new');
    setParameters(next, { replace: true, state: clearStateOnConsume ? null : location.state });
    if (allowed && !blocked) open();
  }, [allowed, blocked, clearStateOnConsume, location.key, location.state, open, parameters, ready, setParameters]);
}
