// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect,it } from 'vitest';
const root=new URL('../../',import.meta.url);
const read=(file:string)=>readFileSync(new URL(file,root),'utf8');
const migration=read('supabase/migrations/20261224211851_premier_embedded_assistant.sql');
it('canonical release preserves reviewed candidate statements in dependency order',()=>{
 const names=['premier_company_knowledge','premier_assistant_provider_vault','premier_embedded_assistant_gateway','premier_embedded_assistant_runtime','premier_assistant_provider_probe'];
 let cursor=0;
 for(const name of names){
   const source=read('scripts/db/candidates/'+name+'_NOT_FOR_PRODUCTION.sql');
   const statements=source.replace(/^(?:--[^\n]*\n|\s*\n)*/, '');
   const at=migration.indexOf(statements,cursor);
   expect(at, name).toBeGreaterThanOrEqual(cursor);
   cursor=at+statements.length;
 }
 expect(migration).toContain("PREMIER_ASSISTANT_PREVIOUS_GATEWAY_MISMATCH");
 expect(migration).toContain("PREMIER_ASSISTANT_PARTIAL_SCHEMA_ALREADY_PRESENT");
 expect(migration).toContain("EXISTS(SELECT 1 FROM private.premier_assistant_runtime_secret)");
 expect(migration).toContain("EXISTS(SELECT 1 FROM private.premier_assistant_provider_activation)");
});
