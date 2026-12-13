// Premier's fixed deployed origin and publishable browser key (not a secret).
// Same public settings used by the Pages build, deliberately no service-role bypass.
const supabase = 'https://hvqlkapynjfjikqithvd.supabase.co';
const publishableKey = 'sb_publishable_9W6651rcdIsyBoegwGe_qw_MvCPRIPK';
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const own = new Set(['context','claim','ack']);
const response = (body: object, status = 200) => Response.json(body, {
  status, headers: { 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff' },
});

export async function onRequest({ request, params }: { request: Request; params: { action?: string } }): Promise<Response> {
  const action = params.action || '';
  if (request.method !== 'POST') return response({error:'METHOD_NOT_ALLOWED'},405);
  if (!own.has(action)) return response({error:'DESKTOP_PRINT_ACTION_UNKNOWN'},404);
  const authorization = request.headers.get('Authorization') || '';
  if (!/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(authorization) || authorization.length > 16391) {
    return response({error:'STAFF_ACCESS_TOKEN_REQUIRED'},401);
  }
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type')||'')) return response({error:'INVALID_CONTENT_TYPE'},415);
  if(Number(request.headers.get('Content-Length'))>4096) return response({error:'MESSAGE_TOO_LARGE'},413);
  let body: Record<string, unknown>;
  try {
    const reader=request.body?.getReader();
    if(!reader) throw Error();
    const decoder=new TextDecoder('utf-8',{fatal:true});
    let raw='',bytes=0;
    try {
      for(;;) {
        const chunk=await reader.read();
        if(chunk.done) break;
        bytes+=chunk.value.byteLength;
        if(bytes>4096){ await reader.cancel().catch(()=>{}); return response({error:'MESSAGE_TOO_LARGE'},413); }
        raw+=decoder.decode(chunk.value,{stream:true});
      }
      raw+=decoder.decode();
    } finally {reader.releaseLock();}
    body = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error();
  } catch { return response({error:'INVALID_JSON'},400); }
  const validId = (x: unknown): x is string => typeof x === 'string' && uuid.test(x);
  if (!validId(body.branchId) || !validId(body.deviceId)) return response({error:'INVALID_BRANCH_DEVICE_SCOPE'},400);
  const args: Record<string, unknown> = {p_branch_id:body.branchId,p_device_id:body.deviceId};
  if (action === 'ack') {
    if (!validId(body.ticketId) || !validId(body.claimId) ||
      (body.state !== 'accepted' && body.state !== 'failed' && body.state !== 'unknown') ||
      (body.error != null && (typeof body.error !== 'string' || body.error.length > 500))) {
      return response({error:'INVALID_PRINT_ACK'},400);
    }
    args.p_ticket_id=body.ticketId;
    args.p_claim_id=body.claimId;
    args.p_state=body.state;
    args.p_error=body.error ?? null;
  }
  try {
    const upstream = await fetch(supabase+'/rest/v1/rpc/desktop_print_'+action,{
      method:'POST', redirect:'error', signal:AbortSignal.timeout(8000),
      headers:{apikey:publishableKey,Authorization:authorization,'Content-Type':'application/json'},
      body:JSON.stringify(args),
    });
    const data = await upstream.json().catch(() => null);
    if (upstream.ok && data && typeof data==='object' && !Array.isArray(data)) return response(data);
    if (upstream.status===401 || upstream.status===403) return response({error:'DESKTOP_PRINT_NOT_AUTHORIZED'},upstream.status);
    if (data?.code==='22023') return response({error:'DESKTOP_PRINT_INVALID_REQUEST'},400);
    if (data?.code==='55000') return response({error:'DESKTOP_PRINT_CONFLICT'},409);
    return response({error:'DESKTOP_PRINT_BACKEND_UNAVAILABLE'},502);
  } catch {
    return response({error:'DESKTOP_PRINT_BACKEND_UNAVAILABLE'},502);
  }
}
