// Premier's fixed deployed origin and publishable browser key (not a secret).
// Same public settings used by the Pages build, deliberately no service-role bypass.
const supabase = 'https://hvqlkapynjfjikqithvd.supabase.co';
const publishableKey = 'sb_publishable_9W6651rcdIsyBoegwGe_qw_MvCPRIPK';
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const own = new Set(['context','claim','ack','manual','manual-start']);
const response = (body: object, status = 200) => Response.json(body, {
  status, headers: { 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff' },
});

export async function onRequest({ request, params }: { request: Request; params: { action?: string } }): Promise<Response> {
  const rawAction = params.action || '';
  const action = /^[a-z]{1,16}$/.test(rawAction) ? rawAction : 'unknown';
  const traceId = crypto.randomUUID();
  const log = (event: string, fields: Record<string, unknown> = {}) =>
    console.info(JSON.stringify({ service:'desktop-print-pages', event, traceId, action, ...fields }));
  const reply = (body: object, status = 200) => {
    const result = response({ ...body, traceId }, status);
    result.headers.set('X-Print-Trace-Id', traceId);
    return result;
  };
  log('request_received');
  if (request.method !== 'POST') return reply({error:'METHOD_NOT_ALLOWED'},405);
  if (!own.has(action)) return reply({error:'DESKTOP_PRINT_ACTION_UNKNOWN'},404);
  const authorization = request.headers.get('Authorization') || '';
  if (!/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(authorization) || authorization.length > 16391) {
    return reply({error:'STAFF_ACCESS_TOKEN_REQUIRED'},401);
  }
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type')||'')) return reply({error:'INVALID_CONTENT_TYPE'},415);
  if(Number(request.headers.get('Content-Length'))>4096) return reply({error:'MESSAGE_TOO_LARGE'},413);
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
        if(bytes>4096){ await reader.cancel().catch(()=>{}); return reply({error:'MESSAGE_TOO_LARGE'},413); }
        raw+=decoder.decode(chunk.value,{stream:true});
      }
      raw+=decoder.decode();
    } finally {reader.releaseLock();}
    body = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error();
  } catch { return reply({error:'INVALID_JSON'},400); }
  const validId = (x: unknown): x is string => typeof x === 'string' && uuid.test(x);
  if (!validId(body.branchId) || (action !== 'manual' && !validId(body.deviceId))) return reply({error:'INVALID_BRANCH_DEVICE_SCOPE'},400);
  const args: Record<string, unknown> = {p_branch_id:body.branchId};
  if (action !== 'manual' && action !== 'manual-start') args.p_device_id=body.deviceId;
  if (action === 'ack') {
    if (!validId(body.ticketId) || !validId(body.claimId) ||
      (body.state !== 'accepted' && body.state !== 'failed' && body.state !== 'unknown') ||
      (body.error != null && (typeof body.error !== 'string' || body.error.length > 500))) {
      return reply({error:'INVALID_PRINT_ACK'},400);
    }
    args.p_ticket_id=body.ticketId;
    args.p_claim_id=body.claimId;
    args.p_state=body.state;
    args.p_error=body.error ?? null;
  } else if (action === 'manual' || action === 'manual-start') {
    if (!validId(body.ticketId)) return reply({error:'INVALID_MANUAL_HANDOFF'},400);
    args.p_ticket_id=body.ticketId;
  }
  log('supabase_request_started');
  try {
    const functionName = action==='manual' ? 'desktop_print_handoff_manual' : action==='manual-start' ? 'desktop_print_manual_started' : 'desktop_print_'+action;
    const upstream = await fetch(supabase+'/rest/v1/rpc/'+functionName,{
      method:'POST', redirect:'error', signal:AbortSignal.timeout(8000),
      headers:{apikey:publishableKey,Authorization:authorization,'Content-Type':'application/json'},
      body:JSON.stringify(args),
    });
    const data = await upstream.json().catch(() => null);
    const backendCode = typeof data?.code === 'string' && /^[A-Z0-9]{5}$/.test(data.code) ? data.code : undefined;
    if (upstream.ok && data && typeof data==='object' && !Array.isArray(data)) {
      log('supabase_response', { status:upstream.status });
      return reply(data);
    }
    log('supabase_http_error', { status:upstream.status, ...(backendCode ? { code:backendCode } : {}) });
    if (upstream.status===401 || upstream.status===403) return reply({error:'DESKTOP_PRINT_NOT_AUTHORIZED'},upstream.status);
    if (data?.code==='22023') return reply({error:'DESKTOP_PRINT_INVALID_REQUEST'},400);
    if (data?.code==='55000') return reply({error:'DESKTOP_PRINT_CONFLICT'},409);
    return reply({error:'DESKTOP_PRINT_BACKEND_UNAVAILABLE'},502);
  } catch (error) {
    const timedOut = error instanceof Error && (error.name==='TimeoutError' || error.name==='AbortError');
    log(timedOut ? 'supabase_timeout' : 'supabase_network_error');
    return reply({error:timedOut ? 'DESKTOP_PRINT_SUPABASE_TIMEOUT' : 'DESKTOP_PRINT_SUPABASE_UNAVAILABLE'},502);
  }
}
