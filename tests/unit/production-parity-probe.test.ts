// @vitest-environment node
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {describe,expect,it} from 'vitest';

const source=readFileSync(resolve(process.cwd(),'scripts/db/check-production-parity.js'),'utf8');
describe('production parity table probes',()=>{
 it('does not assume a universal primary-key name or request any row data',()=>{
  expect(source).toContain('/rest/v1/${name}?select=*&limit=0');
  expect(source).not.toContain('?select=id&limit=1');
 });
 it('treats unexpected 400 table responses as unverifiable',()=>{
  const table=source.slice(source.indexOf('async function probeTable'),source.indexOf('async function probeSchemaSentinel'));
  expect(table).toContain("code === 'PGRST205'");
  expect(table).not.toContain('res.status === 400');
  expect(table).toContain("return 'unverifiable'");
 });
});
