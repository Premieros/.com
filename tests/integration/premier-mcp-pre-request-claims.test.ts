import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { expect, it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const local=!!url&&['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname);
(local?it:it.skip)('uses verified PostgREST claims when custom MCP role has no auth schema access and rejects forbidden paths or identities',async()=>{
  const db=new Client({connectionString:url}); await db.connect();
  const q=(sql:string,args:unknown[]=[])=>(db.query(sql,args));
  const client=randomUUID(), actor=randomUUID();
  try {
    expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
    await q('BEGIN');
    await q('REVOKE USAGE ON SCHEMA auth FROM premier_mcp_agent');
    expect((await q("select has_schema_privilege('premier_mcp_agent','auth','USAGE') allowed")).rows[0].allowed).toBe(false);
    const check=async(dbRole:'premier_mcp_agent'|'authenticated'|'anon',claims:Record<string,unknown>,path:string,allowed:boolean) => {
      await q('SAVEPOINT guard_case');
      try {
        await q("select set_config('request.jwt.claims',$1,true),set_config('request.path',$2,true),set_config('app.jwt',$1,true)",[JSON.stringify(claims),path]);
        await q(`SET LOCAL ROLE ${dbRole}`);
        if(allowed) await expect(q('select public.premier_mcp_request_guard()')).resolves.toBeDefined();
        else await expect(q('select public.premier_mcp_request_guard()')).rejects.toMatchObject({code:'42501',message:'MCP_TOKEN_RESTRICTED_TO_PREMIER_GATEWAY'});
      } finally { await q('ROLLBACK TO SAVEPOINT guard_case'); await q('RELEASE SAVEPOINT guard_case'); }
    };
    const oauth={sub:actor,role:'premier_mcp_agent',client_id:client,session_id:randomUUID()};
    await check('premier_mcp_agent',oauth,'/rpc/premier_mcp_call',true);
    await check('premier_mcp_agent',oauth,'/rpc/premier_mcp_query',true);
    for(const path of ['/products','/rpc/premier_mcp_connections','/rpc/get_journals','/rpc/other','']) await check('premier_mcp_agent',oauth,path,false);
    await check('premier_mcp_agent',{...oauth,client_id:''},'/rpc/premier_mcp_call',false);
    await check('premier_mcp_agent',{role:'premier_mcp_agent',sub:actor},'/rpc/premier_mcp_call',false);
    await check('premier_mcp_agent',{...oauth,role:'authenticated'},'/rpc/premier_mcp_call',false);
    await check('authenticated',{...oauth,role:'authenticated'},'/rpc/premier_mcp_call',false);
    await check('authenticated',oauth,'/rpc/premier_mcp_call',false);
    await check('authenticated',{sub:actor,role:'authenticated'},'/products',true);
    await check('anon',{role:'anon'},'/products',true);
    expect((await q("select has_schema_privilege('premier_mcp_agent','auth','USAGE') as auth_schema,has_table_privilege('premier_mcp_agent','public.products','SELECT') as direct_read,pg_has_role('premier_mcp_agent','authenticated','MEMBER') as browser_role,pg_has_role('premier_mcp_agent','premier_mcp_reader','MEMBER') as reader_role")).rows[0]).toEqual({auth_schema:false,direct_read:false,browser_role:false,reader_role:false});
  } finally {await q('ROLLBACK');await db.end();}
},30000);
