type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** Fail closed locally for only the authenticated actor-label RPC when the
 * SDK falls back to its public project key (a stale profile or sign-out race).
 * PostgreSQL still enforces all identity, row and branch checks. No retry. */
export function createMovementActorAuthFetch(base: Fetcher, publicKey: string): Fetcher {
  return async (input, init) => {
    const request = typeof Request !== 'undefined' && input instanceof Request ? input : null;
    let path: string;
    try { path = new URL(request ? request.url : input.toString()).pathname; }
    catch { return base(input, init); }
    if (path !== '/rest/v1/rpc/get_movement_actor_labels') return base(input, init);

    const headers = new Headers(init?.headers ?? request?.headers);
    const bearer = /^Bearer\s+(.+)$/i.exec(headers.get('authorization')?.trim() ?? '')?.[1]?.trim();
    const apiKey = headers.get('apikey')?.trim();
    if (!bearer || bearer === publicKey || (apiKey && bearer === apiKey)) {
      return new Response(JSON.stringify({code:'AUTH_REQUIRED',message:'Authenticated session required',details:null,hint:null}), {
        status:401,headers:{'Content-Type':'application/json'},
      });
    }
    return base(input, init);
  };
}
