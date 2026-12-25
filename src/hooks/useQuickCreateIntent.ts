import { useEffect, useRef } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';

/** Consume a deliberate new=1 shortcut once. It must never save anything or
 * replace an active/recoverable draft. Wait for authoritative metadata. */
export function useQuickCreateIntent({ ready, allowed, blocked, open }: {
  ready: boolean;
  allowed: boolean;
  blocked?: boolean;
  open: () => void;
}) {
  const location = useLocation();
  const [parameters, setParameters] = useSearchParams();
  const consumed = useRef<string | null>(null);
  useEffect(() => {
    if (parameters.get('new') !== '1' || !ready || consumed.current === location.key) return;
    consumed.current = location.key;
    const next = new URLSearchParams(parameters);
    next.delete('new');
    setParameters(next, { replace: true, state: location.state });
    if (allowed && !blocked) open();
  }, [allowed, blocked, location.key, location.state, open, parameters, ready, setParameters]);
}
