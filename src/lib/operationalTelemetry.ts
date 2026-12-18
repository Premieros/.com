type DiagnosticSite = 'react_boundary' | 'browser_error' | 'unhandled_promise';
type Frame = { filename?: string; lineno?: number; colno?: number; in_app?: boolean };
type Exception = { stacktrace?: { frames?: Frame[] } };
type Diagnostic = { event_id?: string; timestamp?: number; exception?: { values?: Exception[] } };

export function redactOperationalEvent(event: Diagnostic, origin: string, site: DiagnosticSite) {
  const frames = (event.exception?.values ?? []).flatMap(exception => exception.stacktrace?.frames ?? [])
    .flatMap(frame => {
      if (!frame.filename) return [];
      try {
        const u = new URL(frame.filename, origin);
        if (u.origin !== origin || !/^\/(?:[a-zA-Z0-9_-]+\/)?assets\/[a-zA-Z0-9_.-]+\.js$/.test(u.pathname)) return [];
        return [{ filename: u.pathname, lineno: frame.lineno, colno: frame.colno, in_app: true }];
      } catch { return []; }
    }).slice(-15);
  const location = frames[frames.length - 1];
  return {
    event_id: event.event_id,
    type: undefined,
    timestamp: event.timestamp,
    platform: 'javascript',
    level: 'error' as const,
    tags: { fault_surface: site },
    fingerprint: [site, location?.filename ?? 'no_static_frame', String(location?.lineno ?? 0), String(location?.colno ?? 0)],
    exception: { values: [{ type: 'PremierOperationalError', value: site, stacktrace: { frames } }] },
  };
}

const dsn = (import.meta.env.VITE_SENTRY_DSN as string | undefined)?.trim();
let client: Promise<typeof import('@sentry/browser') | undefined> | undefined;
const seen = new WeakSet<object>();
let windowStart = 0;
let count = 0;

function readDestination(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && !u.password && !u.search && !u.hash
      && /^[a-zA-Z0-9]+$/.test(u.username)
      && /^(?:[a-z0-9-]+\.)*ingest(?:\.[a-z0-9-]+)?\.sentry\.io$/.test(u.hostname)
      && /^\/\d+$/.test(u.pathname);
  } catch { return false; }
}

function startClient() {
  if (!import.meta.env.PROD || !dsn || !readDestination(dsn)) return;
  return client ??= import('@sentry/browser').then(sdk => {
    sdk.init({
      dsn,
      defaultIntegrations: false,
      dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false, stackFrameVariables: false, frameContextLines: 0 },
      maxBreadcrumbs: 0,
      beforeSend(event) {
        const raw = event.tags?.fault_surface;
        const site = raw === 'react_boundary' || raw === 'browser_error' || raw === 'unhandled_promise' ? raw : null;
        return site ? redactOperationalEvent(event, window.location.origin, site) : null;
      },
    });
    return sdk;
  }).catch(() => undefined);
}

export function captureOperationalException(error: unknown, site: DiagnosticSite) {
  if (!(error instanceof Error) || error.name === 'AbortError') return;
  const pending = startClient();
  if (!pending || seen.has(error)) return;
  const now = Date.now();
  if (now - windowStart > 60_000) { windowStart = now; count = 0; }
  if (count >= 20) return;
  count++;
  seen.add(error);
  void pending.then(sdk => sdk?.captureException(error, { tags: { fault_surface: site } })).catch(() => {});
}

export function registerOperationalTelemetry() {
  if (!import.meta.env.PROD || !dsn || !readDestination(dsn)) return;
  window.addEventListener('error', event => captureOperationalException(event.error, 'browser_error'));
  window.addEventListener('unhandledrejection', event => captureOperationalException(event.reason, 'unhandled_promise'));
}
