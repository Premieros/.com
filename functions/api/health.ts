interface HealthEnv {
  PREMIER_HEALTH_TOKEN?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
}

const authHealth = 'https://hvqlkapynjfjikqithvd.supabase.co/auth/v1/health';
const headers = {
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
};

async function secureCompare(a: string, b: string) {
  if (a.length > 256 || b.length < 24 || b.length > 256) return false;
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([a,b].map(value => crypto.subtle.digest('SHA-256', enc.encode(value))));
  const left = new Uint8Array(x), right = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

export async function onRequest({ request, env }: { request: Request; env: HealthEnv }): Promise<Response> {
  const head = request.method === 'HEAD';
  const respond = (body: object, status = 200) => new Response(head ? null : JSON.stringify(body), { status, headers });
  if (request.method !== 'GET' && !head) return respond({ status: 'method_not_allowed' }, 405);
  if (new URL(request.url).searchParams.get('check') !== 'auth') return respond({ status: 'ok', scope: 'pages' });
  const token = env.PREMIER_HEALTH_TOKEN;
  const auth = request.headers.get('Authorization') ?? '';
  if (!token || token.length < 24 || !await secureCompare(auth, `Bearer ${token}`)) return respond({ status: 'not_found' }, 404);
  if (!env.SUPABASE_PUBLISHABLE_KEY) return respond({ status: 'not_configured', scope: 'auth' }, 503);
  try {
    const upstream = await fetch(authHealth, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(2000),
      headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY },
    });
    void upstream.body?.cancel().catch(() => {});
    if (upstream.ok) return respond({ status: 'ok', scope: 'auth' });
  } catch { /* Do not expose credentials, host failures or upstream details. */ }
  return respond({ status: 'degraded', scope: 'auth' }, 503);
}
