type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const TRANSIENT = new Set([408, 429, 502, 503, 504]);

/** Retry only bounded, side-effect-free REST reads. Never replay a sale, print or an RPC POST. */
export function createBoundedServiceFetch(
  base: Fetcher,
  { readMs = 6500, writeMs = 20000, storageMs = 45000, delayMs = 180 } = {},
): Fetcher {
  return async (input, init) => {
    const isRequest = typeof Request !== 'undefined' && input instanceof Request;
    const url = new URL(isRequest ? input.url : input.toString());
    const method = (init?.method ?? (isRequest ? input.method : 'GET')).toUpperCase();
    const caller = init?.signal ?? (isRequest ? input.signal : undefined);
    const safeRead = (method === 'GET' || method === 'HEAD') && url.pathname.startsWith('/rest/v1/');
    const maxMs = url.pathname.startsWith('/storage/v1/') ? storageMs : safeRead ? readMs : writeMs;
    for (let attempt = 0; ; attempt++) {
      if (caller?.aborted) throw caller.reason ?? new DOMException('Request cancelled', 'AbortError');
      const deadline = serviceDeadline(maxMs);
      const signal = caller && typeof AbortSignal.any === 'function'
        ? AbortSignal.any([caller, deadline])
        : caller ? mergedLegacySignal(caller, deadline) : deadline;
      try {
        const response = await base(input, { ...init, signal });
        if (!safeRead || attempt !== 0 || !TRANSIENT.has(response.status)
          || response.headers.has('Retry-After')) return response;
        void response.body?.cancel().catch(() => {});
      } catch (error) {
        if (!safeRead || attempt !== 0 || caller?.aborted || !(deadline.aborted || error instanceof TypeError)) throw error;
      }
      await pause(delayMs, caller);
    }
  };
}

// Older Chromium/Safari versions can run fetch and AbortController but do not
// implement AbortSignal.timeout. Keep the original bounded/no-replay policy.
function serviceDeadline(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms);
  const controller = new AbortController();
  setTimeout(() => controller.abort(new DOMException('Request timed out', 'TimeoutError')), ms);
  return controller.signal;
}

function mergedLegacySignal(caller: AbortSignal, deadline: AbortSignal): AbortSignal {
  const controller = new AbortController();
  function cleanup() {
    caller.removeEventListener('abort', cancel);
    deadline.removeEventListener('abort', expire);
  }
  function cancel() { cleanup(); controller.abort(caller.reason); }
  function expire() { cleanup(); controller.abort(deadline.reason); }
  caller.addEventListener('abort', cancel, { once: true });
  deadline.addEventListener('abort', expire, { once: true });
  if (caller.aborted) cancel();
  return controller.signal;
}

function pause(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Request cancelled', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) {
      signal.removeEventListener('abort', cancel);
      cancel();
    }
  });
}
