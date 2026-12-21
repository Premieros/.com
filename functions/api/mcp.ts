// Streamable HTTP JSON response transport (MCP 2025-06-18 / 2025-11-25).
// All authorization and business effects are checked transactionally in the
// allowlisted database gateway. Never accept a user-supplied upstream URL/RPC.
const origin = 'https://premieros.pages.dev';
const upstream = 'https://hvqlkapynjfjikqithvd.supabase.co';
const key = 'sb_publishable_9W6651rcdIsyBoegwGe_qw_MvCPRIPK';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const versions = ['2025-11-25','2025-06-18'];
const challenge = 'Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource/api/mcp"';
const str = {type:'string'} as const;
const idStr = {...str,format:'uuid'};
const num = {type:'number'};
const branch = {branch_id:idStr};
const page = {offset:{type:'integer',minimum:0,maximum:10000,default:0}};
const operation = {operation_id:idStr};
const obj = (properties: Record<string,object>, required: string[] = []) =>
  ({type:'object',properties,required,additionalProperties:false});
const list = (name:string, description:string, more:Record<string,object> = {})=>({
  name,description,inputSchema:obj({...branch,...page,...more},['branch_id']),annotations:{readOnlyHint:true}});
const write = (name:string, description:string, properties:Record<string,object>, required:string[])=>({
  name,description:description+' Supply and retain a unique operation_id for this intended action. If the result is unknown, check operation_status before another attempt; do not invent a second ID.',
  inputSchema:obj({...branch,...operation,...properties},['branch_id','operation_id',...required]),
  annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}});
const descriptors = [
  {name:'list_branches',description:'List accessible active branches, 20 per page.',inputSchema:obj(page),annotations:{readOnlyHint:true}},
  {name:'whoami',description:'Check live account role and available Premier tools.',inputSchema:obj({}),annotations:{readOnlyHint:true}},
  list('list_products','Search active products by name, SKU or barcode. 20 per page.',{search:{...str,maxLength:100}}),
  list('list_stock','List stock balances in branch warehouses, 20 per page.'),
  list('list_warehouses','List branch warehouses.'),
  list('list_sales','List the latest 20 non-archived sales in the selected branch.'),
  list('list_purchases','List branch purchase invoices.'),
  list('list_customers','List customer names and IDs within the branch.'),
  list('list_suppliers','List supplier names and IDs within the branch.'),
  list('list_shifts','List branch shifts and their status.'),
  list('list_expenses','List branch expense amounts.'),
  {name:'financial_report',description:'Read recorded financial reconciliation, maximum 31 days. Use ISO timestamps.',
    inputSchema:obj({...branch,from:{...str,format:'date-time'},to:{...str,format:'date-time'}},['branch_id','from','to']),annotations:{readOnlyHint:true}},
  {name:'diagnose_branch',description:'Super admin only: read branch health counters for shifts, stock and sales.',
    inputSchema:obj(branch,['branch_id']),annotations:{readOnlyHint:true}},
  write('create_product','Create an active ready product using the canonical Premier catalog workflow.',
    {name:{...str,minLength:1,maxLength:200},sku:{...str,minLength:1,maxLength:100},barcode:{...str,maxLength:100},sale_price:{...num,minimum:0},cost_price:{...num,minimum:0}},['name','sku','sale_price']),
  write('create_sale','Record a completed in-store sale in an existing open shift. Only record cash or card already received; does not charge a card, send kitchen tickets, or open print preview. Prices and tax verified by Premier. If total differs, report current_total to the user.',
    {shift_id:idStr,warehouse_id:idStr,payment_method:{...str,enum:['cash','card']},expected_total:{...num,exclusiveMinimum:0},items:{type:'array',minItems:1,maxItems:50,items:obj({product_id:idStr,quantity:{...num,exclusiveMinimum:0}},['product_id','quantity'])}},['shift_id','warehouse_id','payment_method','expected_total','items']),
  write('create_purchase','Record a ready-product purchase through Premier protected purchase workflow, with cash or credit only. Tax and total must match the source invoice.',
    {supplier_id:idStr,warehouse_id:idStr,payment_method:{...str,enum:['cash','credit']},tax_amount:{...num,minimum:0},expected_total:{...num,exclusiveMinimum:0},items:{type:'array',minItems:1,maxItems:50,items:obj({product_id:idStr,quantity:{...num,exclusiveMinimum:0},unit_cost:{...num,minimum:0}},['product_id','quantity','unit_cost'])}},['supplier_id','warehouse_id','payment_method','expected_total','items']),
  write('receive_customer_payment','Record an actual customer collection through the protected payment workflow; never charge an external payment method.',
    {party_id:idStr,invoice_id:idStr,amount:{...num,exclusiveMinimum:0},method:{...str,enum:['cash','card','transfer']}},['party_id','amount','method']),
  write('pay_supplier','Record an actual supplier payment from an authorized branch treasury account.',
    {party_id:idStr,invoice_id:idStr,account_id:idStr,amount:{...num,exclusiveMinimum:0}},['party_id','amount','account_id']),
  {name:'operation_status',description:'Check a previously submitted operation ID; never executes a new payment or sale.',inputSchema:obj({...branch,...operation},['branch_id','operation_id']),annotations:{readOnlyHint:true}},
];
type RecordValue = Record<string,unknown>;
const record = (v:unknown):v is RecordValue => !!v && typeof v==='object' && !Array.isArray(v);
const json = (body:unknown,status=200,extra:HeadersInit={})=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...extra}});
const unauth = ()=>json({error:'invalid_token'},401,{'WWW-Authenticate':challenge});
const rpcErr=(id:unknown,code:number,message:string)=>json({jsonrpc:'2.0',id:id??null,error:{code,message}});
const result=(id:unknown,value:unknown)=>json({jsonrpc:'2.0',id,result:value});
const toolResult=(id:unknown,value:RecordValue)=>result(id,{
  content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value,isError:value.success!==true,
});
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
  const isRead=descriptors.some(d=>d.name===tool&&d.annotations.readOnlyHint)&&!['list_branches','whoami','operation_status'].includes(tool);
  const response=await fetch(upstream+'/rest/v1/rpc/'+(isRead?'premier_mcp_query':'premier_mcp_call'),{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
    headers:{apikey:key,Authorization:authorization,'Content-Type':'application/json'},
    body:JSON.stringify({p_tool:tool,p_branch_id:branchId,p_args:args,...(!isRead?{p_operation_id:operationId}:{})}),
  });
  if (response.status===401||response.status===403) return {success:false,error:'UNAUTHORIZED'};
  if (!response.ok) throw Error('upstream failed');
  const value:unknown=await response.json();
  if(!record(value)) throw Error('invalid backend response');
  return value;
}
function valid(schema:RecordValue,value:unknown):boolean {
  if(schema.type==='object'){
    if(!record(value)||!record(schema.properties))return false;
    const props=schema.properties;
    if(Array.isArray(schema.required)&&schema.required.some(k=>typeof k!=='string'||!Object.prototype.hasOwnProperty.call(value,k)))return false;
    return Object.entries(value).every(([k,v])=>Object.prototype.hasOwnProperty.call(props,k)&&record(props[k])&&valid(props[k],v));
  }
  if(schema.type==='array')return Array.isArray(value)&&value.length>=Number(schema.minItems??0)&&value.length<=Number(schema.maxItems??50)&&record(schema.items)&&value.every(v=>valid(schema.items as RecordValue,v));
  if(schema.type==='string')return typeof value==='string'&&value.length>=Number(schema.minLength??1)&&value.length<=Number(schema.maxLength??256)&&
    (schema.format!=='uuid'||uuid.test(value))&&(schema.format!=='date-time'||(!Number.isNaN(Date.parse(value))&&/T/.test(value)))&&
    (!Array.isArray(schema.enum)||schema.enum.includes(value));
  if(schema.type==='number'||schema.type==='integer')return typeof value==='number'&&Number.isFinite(value)&&Math.abs(value)<=1e12&&
    (schema.type!=='integer'||Number.isInteger(value))&&(schema.minimum===undefined||value>=Number(schema.minimum))&&
    (schema.maximum===undefined||value<=Number(schema.maximum))&&(schema.exclusiveMinimum===undefined||value>Number(schema.exclusiveMinimum));
  return false;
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
  if(proto&&!versions.includes(proto))return json({error:'unsupported_protocol_version'},400);
  let body:unknown;
  try{body=await readBody(request);}catch{return rpcErr(null,-32700,'Invalid or oversized JSON');}
  if(!record(body)||body.jsonrpc!=='2.0'||typeof body.method!=='string')return rpcErr(null,-32600,'Invalid request');
  const id=body.id;
  if(id!==undefined&&typeof id!=='string'&&typeof id!=='number')return rpcErr(null,-32600,'Invalid id');
  const params=record(body.params)?body.params:{};
  try{
    const context=await run(authorization,'context',null,{},null);
    if(context.success!==true)return unauth();
    const permitted=new Set(Array.isArray(context.tools)?context.tools:[]);
    permitted.add('whoami');permitted.add('list_branches');permitted.add('operation_status');
    if(id===undefined){
      if(body.method.startsWith('notifications/'))return new Response(null,{status:202});
      return rpcErr(null,-32600,'Request id required');
    }
    if(body.method==='initialize')return result(id,{
      protocolVersion:versions.includes(String(params.protocolVersion))?params.protocolVersion:versions[0],
      capabilities:{tools:{listChanged:false}},
      serverInfo:{name:'PremierOS',version:'1.0.0'},
      instructions:'Choose the authorized branch explicitly. Use same operation_id for the same intended action. Never replay an unknown financial result with a new id.',
    });
    if(body.method==='ping')return result(id,{});
    if(body.method==='tools/list')return result(id,{tools:descriptors.filter(t=>permitted.has(t.name))});
    if(body.method!=='tools/call')return rpcErr(id,-32601,'Method not found');
    const selected=descriptors.find(t=>t.name===params.name);
    if(!selected||!permitted.has(selected.name))return toolResult(id,{success:false,error:'TOOL_NOT_ALLOWED'});
    const supplied=params.arguments??{};
    if(!record(supplied)||!valid(selected.inputSchema,supplied))return toolResult(id,{success:false,error:'INVALID_ARGUMENTS'});
    if(selected.name==='whoami')return toolResult(id,context);
    const {branch_id,operation_id,...args}=supplied;
    try {
      const value=await run(authorization,selected.name,typeof branch_id==='string'?branch_id:null,args,typeof operation_id==='string'?operation_id:null);
      if(value.error==='UNAUTHORIZED')return unauth();
      return toolResult(id,value);
    } catch {
      return toolResult(id,{success:false,error:'OUTCOME_UNCONFIRMED',
        instruction:typeof operation_id==='string'?'Check operation_status with the SAME operation_id before proceeding.':'Service unavailable; retry only the read.',
        ...(typeof operation_id==='string'?{operation_id}:{})});
    }
  }catch{return json({error:'backend_unavailable'},503);}
}
