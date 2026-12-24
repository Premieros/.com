// Read-only checksum/order verification. No database URL, connection, SQL
// execution, repository mutation, migration generation or pilot admission.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
const root=new URL('../../supabase/proposals/',import.meta.url);
const manifest=JSON.parse(readFileSync(new URL('incoming-cheque-release-manifest.json',root),'utf8'));
assert.equal(manifest.status,'isolated_proposal_not_authorized_for_production');
assert.equal(manifest.production_execution_authorized,false);
assert.deepEqual(manifest.pilot_allowlist_seed,[]);
const groups=['schema_install','operational_and_reader_grants','setup_grants','emergency_disable'];
const files=new Set();
for(const group of groups){
  assert.ok(Array.isArray(manifest[group])&&manifest[group].length>0,group);
  for(const entry of manifest[group]){
    assert.match(entry.file,/^finance_[a-zA-Z0-9_]+\.sql$/);
    assert.ok(!files.has(entry.file),'Duplicate proposal file '+entry.file);files.add(entry.file);
    const actual=createHash('sha256').update(readFileSync(new URL(entry.file,root))).digest('hex');
    assert.equal(actual,entry.sha256,'Proposal changed: '+entry.file);
  }
}
const upgrade=readFileSync(new URL('./tests/incoming-cheque-upgrade.integration.mjs',import.meta.url),'utf8');
const order=upgrade.match(/const proposalNames=\[([\s\S]*?)\];/);
assert.ok(order,'Isolated upgrade order missing');
const names=Array.from(order[1].matchAll(/'(finance_[a-zA-Z0-9_]+)'/g),m=>m[1]+'.sql');
assert.deepEqual([...manifest.schema_install,...manifest.operational_and_reader_grants].map(x=>x.file),names);
console.log(`PASS incoming cheque release candidate: ${files.size} exact proposal hashes; tested upgrade order; zero pilot seed; no execution.`);
