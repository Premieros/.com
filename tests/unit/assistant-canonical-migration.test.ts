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

it('canonical NVIDIA migration preserves the reviewed candidate, with a non-destructive reverse',()=>{
 const candidate=read('scripts/db/candidates/premier_nvidia_prototype_storage_NOT_FOR_PRODUCTION.sql');
 const canonical=read('supabase/migrations/20261227195711_premier_nvidia_prototype_storage.sql');
 expect(canonical).toBe(candidate.replace('-- CI-only review candidate. No data migration, no activation and no outbound API.','-- Canonical reviewed schema migration. No data migration, no activation and no outbound API.'));
 const reverse=read('scripts/db/rollback/20261227195711_premier_nvidia_prototype_storage_reverse.sql');
 expect(reverse).toContain('PREMIER_NVIDIA_KEYS_EXIST_ROLLBACK_REFUSED');
 expect(reverse).not.toMatch(/DELETE FROM private\.premier_assistant_provider_keys[^;]*provider\s*=\s*'nvidia'/i);
 expect(canonical).not.toContain('premier_assistant_provider_runtime(');
 expect(canonical).not.toContain('premier_assistant_provider_probe(');
});
