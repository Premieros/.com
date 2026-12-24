import { descriptors, valid } from '../_shared/assistant-tool-contract';
import { assistantInstructions, knowledgeVersion, searchGuidance } from '../_shared/assistant-knowledge';
// Streamable HTTP, MCP 2026-07-28 and legacy 2025-06-18 / 2025-11-25.
// All authorization and business effects are checked transactionally in the
// allowlisted database gateway. Never accept a user-supplied upstream URL/RPC.
const origin = 'https://premieros.pages.dev';
const upstream = 'https://hvqlkapynjfjikqithvd.supabase.co';
const key = 'sb_publishable_9W6651rcdIsyBoegwGe_qw_MvCPRIPK';
const modernVersion = '2026-07-28';
const legacyVersions = ['2025-11-25','2025-06-18'];
const versions = [modernVersion,...legacyVersions];
const identity = {name:'PremierOS',version:'1.0.0'};
const instructions = assistantInstructions;
const cacheHints = {ttlMs:0,cacheScope:'private'};
const challenge = 'Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource/api/mcp"';
type RecordValue = Record<string,unknown>;
const record = (v:unknown):v is RecordValue => !!v && typeof v==='object' && !Array.isArray(v);
const json = (body:unknown,status=200,extra:HeadersInit={})=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...extra}});
const unauth = ()=>json({error:'invalid_token'},401,{'WWW-Authenticate':challenge});
const rpcErr=(id:unknown,code:number,message:string,status=200,data?:RecordValue)=>json({jsonrpc:'2.0',id:id??null,error:{code,message,...(data?{data}:{})}},status);
const result=(id:unknown,value:RecordValue,modern=false)=>json({jsonrpc:'2.0',id,result:modern?{resultType:'complete',...value,_meta:{'io.modelcontextprotocol/serverInfo':identity}}:value});
const toolResult=(id:unknown,value:RecordValue,modern=false)=>result(id,{
  content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value,isError:value.success!==true,
},modern);
async function readBody(request: Request): Promise<unknown> {
  if (Number(request.headers.get('content-length'))>32768) throw Error('too large');
  const reader=request.body?.getReader();
  if(!reader) throw Error('missing body');
  const decoder=new TextDecoder('utf-8',{fatal:true});let text='',bytes=0;
  try {
    for (;;) {
      const chunk=await reader.read();
      if(chunk.done) break;
      bytes+=chunk.value.byteLength;
      if(bytes>32768){ await reader.cancel();throw Error('too large'); }
      text+=decoder.decode(chunk.value,{stream:true});
    }
    return JSON.parse(text+decoder.decode());
  } finally { reader.releaseLock(); }
}
async function run(authorization:string,tool:string,branchId:string|null,args:RecordValue,operationId:string|null):Promise<RecordValue> {
  const isRead=descriptors.some(d=>d.name===tool&&d.annotations.readOnlyHint)&&!['list_branches','whoami','operation_status','branch_capabilities','expense_context'].includes(tool);
  const rpc = isRead?'premier_mcp_query':'premier_mcp_call';
  const phase = tool==='context'?'context':isRead?'read':'operation';
  const controller = new AbortController();
  const timeout = setTimeout(()=>controller.abort(),12000);
  try {
    const response=await fetch(upstream+'/rest/v1/rpc/'+rpc,{
      method:'POST',redirect:'manual',signal:controller.signal,
      headers:{apikey:key,Authorization:authorization,'Content-Type':'application/json',Accept:'application/json'},
      body:JSON.stringify({p_tool:tool,p_branch_id:branchId,p_args:args,...(!isRead?{p_operation_id:operationId}:{})}),
    });
    // Never follow redirects carrying a bearer token. Record only controlled
    // labels, HTTP status and a five-character PostgREST error code.
    if (response.status===401||response.status===403) return {success:false,error:'UNAUTHORIZED'};
    if (!response.ok) {
      const error:unknown=await response.json().catch(()=>null);
      const code=record(error)&&typeof error.code==='string'&&/^[A-Z0-9]{5}$/.test(error.code)?error.code:undefined;
      console.warn(JSON.stringify({event:'premier_mcp_upstream_http',phase,status:response.status,...(code?{code}:{})}));
      throw Error('upstream failed');
    }
    const value:unknown=await response.json();
    if(!record(value)) {
      console.warn(JSON.stringify({event:'premier_mcp_invalid_upstream',phase}));
      throw Error('invalid backend response');
    }
    return value;
  } catch(error) {
    console.warn(JSON.stringify({event:'premier_mcp_upstream_failure',phase,kind:controller.signal.aborted?'timeout':error instanceof TypeError?'network_or_runtime':'response'}));
    throw error;
  } finally { clearTimeout(timeout); }
}
export async function onRequest({request}:{request:Request}):Promise<Response>{
  // Server-to-server clients normally do not send Origin. Never accept a
  // cross-site browser origin or an arbitrary preview hostname.
  const source=request.headers.get('origin');
  if(source&&source!==origin)return json({error:'origin_not_allowed'},403);
  if(new URL(request.url).origin!==origin)return json({error:'wrong_resource'},404);
  const authorization=request.headers.get('authorization')??'';
  if(!/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(authorization)||authorization.length>16391)return unauth();
  if(request.method!=='POST')return json({error:'method_not_allowed'},405,{Allow:'POST'});
  if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')??''))return json({error:'invalid_content_type'},415);
  const proto=request.headers.get('mcp-protocol-version');
  let body:unknown;
  try{body=await readBody(request);}catch{return rpcErr(null,-32700,'Invalid or oversized JSON');}
  if(!record(body)||body.jsonrpc!=='2.0'||typeof body.method!=='string')return rpcErr(null,-32600,'Invalid request');
  const id=body.id;
  if(id!==undefined&&typeof id!=='string'&&typeof id!=='number')return rpcErr(null,-32600,'Invalid id');
  const params=record(body.params)?body.params:{};
  const meta=record(params._meta)?params._meta:{};
  const bodyVersion=meta['io.modelcontextprotocol/protocolVersion'];
  const modern=proto===modernVersion||bodyVersion===modernVersion||body.method==='server/discover';
  if(proto&&!versions.includes(proto))return rpcErr(id,-32022,'Unsupported protocol version',400,{requested:proto,supported:versions});
  if(modern) {
    if (proto!==modernVersion||bodyVersion!==modernVersion||
        request.headers.get('mcp-method')!==body.method||
        (body.method==='tools/call'&&request.headers.get('mcp-name')!==params.name)) {
      return rpcErr(id,-32020,'MCP header mismatch',400);
    }
    if (!record(meta['io.modelcontextprotocol/clientCapabilities']))return rpcErr(id,-32602,'Missing client capabilities',400);
  }
  try{
    const context=await run(authorization,'context',null,{},null);
    if(context.success!==true)return unauth();
    const permitted=new Set(Array.isArray(context.tools)?context.tools:[]);
    permitted.add('whoami');permitted.add('list_branches');permitted.add('operation_status');permitted.add('branch_capabilities');permitted.add('search_workflow_guidance');
    if(id===undefined){
      if(body.method.startsWith('notifications/'))return new Response(null,{status:202});
      return rpcErr(null,-32600,'Request id required');
    }
    if(body.method==='server/discover')return result(id,{
      supportedVersions:versions,capabilities:{tools:{listChanged:false}},instructions,...cacheHints,
    },true);
    if(body.method==='initialize'&&!modern)return result(id,{
      protocolVersion:legacyVersions.includes(String(params.protocolVersion))?params.protocolVersion:legacyVersions[0],
      capabilities:{tools:{listChanged:false}},serverInfo:identity,instructions,
    });
    if(body.method==='ping')return result(id,{},modern);
    if(body.method==='tools/list')return result(id,{tools:descriptors.filter(t=>permitted.has(t.name)),...(modern?cacheHints:{})},modern);
    if(body.method!=='tools/call')return rpcErr(id,-32601,'Method not found',modern?404:200);
    const selected=descriptors.find(t=>t.name===params.name);
    if(!selected||!permitted.has(selected.name))return toolResult(id,{success:false,error:'TOOL_NOT_ALLOWED'},modern);
    const supplied=params.arguments??{};
    if(!record(supplied)||!valid(selected.inputSchema,supplied))return toolResult(id,{success:false,error:'INVALID_ARGUMENTS'},modern);
    if(selected.name==='whoami')return toolResult(id,context,modern);
    const {branch_id,operation_id,...args}=supplied;
    if(selected.name==='search_workflow_guidance') {
      try {
        let available:Set<string>|null=null;
        if(typeof branch_id==='string') {
          const scoped=await run(authorization,'branch_capabilities',branch_id,{},null);
          if(scoped.error==='UNAUTHORIZED')return unauth();
          if(scoped.success!==true||typeof scoped.branch_id!=='string'||scoped.branch_id.toLowerCase()!==branch_id.toLowerCase()||!Array.isArray(scoped.tools))return toolResult(id,{success:false,error:'BRANCH_GUIDANCE_UNAVAILABLE'},modern);
          if(scoped.tools.some(t=>!record(t)||typeof t.tool!=='string'||typeof t.write!=='boolean'))return toolResult(id,{success:false,error:'BRANCH_GUIDANCE_UNAVAILABLE'},modern);
          available=new Set(scoped.tools.filter(t=>record(t)&&typeof t.tool==='string'&&permitted.has(t.tool)&&descriptors.some(d=>d.name===t.tool&&d.annotations.readOnlyHint===!t.write)).map(t=>t.tool as string));
          available.add('whoami');available.add('list_branches');available.add('branch_capabilities');available.add('operation_status');
        }
        const matches=searchGuidance(args.query as string,available);
        return toolResult(id,{success:true,knowledge_version:knowledgeVersion,scope:available?'branch':'general',...(available?{branch_id}:{}),live_business_data:false,matches,
          guidance:matches.length?'Cite the source IDs. Use separately permitted live tools for actual records.':'No matching reviewed guidance. Do not invent an answer; check available tools or ask for clarification.'},modern);
      } catch {return toolResult(id,{success:false,error:'GUIDANCE_UNAVAILABLE',instruction:'Read-only guidance unavailable; retry later.'},modern);}
    }
    try {
      const value=await run(authorization,selected.name,typeof branch_id==='string'?branch_id:null,args,typeof operation_id==='string'?operation_id:null);
      if(value.error==='UNAUTHORIZED')return unauth();
      return toolResult(id,value,modern);
    } catch {
      return toolResult(id,{success:false,error:'OUTCOME_UNCONFIRMED',
        instruction:typeof operation_id==='string'?'Check operation_status with the SAME operation_id before proceeding.':'Service unavailable; retry only the read.',
        ...(typeof operation_id==='string'?{operation_id}:{})},modern);
    }
  }catch{return json({error:'backend_unavailable'},503);}
}
