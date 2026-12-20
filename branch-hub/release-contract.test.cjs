'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {verifyReleaseManifest,verifyArtifactFile} = require('./release-contract.cjs');
const signing = crypto.generateKeyPairSync('ed25519');
const other = crypto.generateKeyPairSync('ed25519');
const payload = Buffer.from('simulated ui update');
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const policy = {trustedPublicKey:signing.publicKey,installedSequence:10,schemaVersion:3,
  organizationId:'org_001',branchId:'branch_001',channel:'pilot',platform:'win32',arch:'x64',
  now:Date.parse('2026-12-20T12:00:00.000Z')};
const base = () => ({
 format:1,releaseId:'release_011',version:'3.2.1',sequence:11,channel:'pilot',
 issuedAt:'2026-12-20T00:00:00.000Z',expiresAt:'2026-12-22T00:00:00.000Z',
 platform:'win32',arch:'x64',scope:{organizationId:'org_001',branchId:'branch_001'},
 schema:{from:3,to:3},components:[{kind:'ui',filename:'ui-3.2.1.zip',bytes:payload.length,sha256:digest(payload)}]
});
const envelope = (manifest=base(),privateKey=signing.privateKey) => {
 const bytes=Buffer.from(JSON.stringify(manifest));return [bytes,crypto.sign(null,bytes,privateKey)];
};
const verify = (manifest=base(),overrides={}) => verifyReleaseManifest(...envelope(manifest),{...policy,...overrides});
test('accepts correctly signed pilot UI-only release and returns immutable manifest',()=>{
 const verified=verify();
 assert.equal(verified.version,'3.2.1');assert.equal(verified.schema.to,3);
 assert.equal(Object.isFrozen(verified.components[0]),true);
});
test('rejects altered signature or wrong signing key',()=>{
 const [bytes,signature]=envelope();const tampered=Buffer.from(bytes);
 tampered[10]^=1;
 assert.throws(()=>verifyReleaseManifest(tampered,signature,policy),/INVALID_RELEASE_SIGNATURE/);
 assert.throws(()=>verifyReleaseManifest(...envelope(base(),other.privateKey),policy),/INVALID_RELEASE_SIGNATURE/);
});
test('denies expired, future, invalid and overlong releases',()=>{
 for(const changes of [{expiresAt:'2026-12-20T12:00:00.000Z'},
   {issuedAt:'2026-12-21T00:00:00.000Z'}, {expiresAt:'2027-02-20T00:00:00.000Z'}]){
   assert.throws(()=>verify({...base(),...changes}),/RELEASE_EXPIRED_OR_NOT_YET_VALID/);
 }
 assert.throws(()=>verify({...base(),issuedAt:'2026-02-30T00:00:00.000Z'}),/INVALID_RELEASE_TIME/);
});
test('rejects replayed sequence and wrong enrolled branch or organization',()=>{
 assert.throws(()=>verify({...base(),sequence:10}),/RELEASE_REPLAY_OR_DOWNGRADE/);
 assert.throws(()=>verify(base(),{branchId:'branch_002'}),/RELEASE_SCOPE_MISMATCH/);
 assert.throws(()=>verify(base(),{organizationId:'org_002'}),/RELEASE_SCOPE_MISMATCH/);
});
test('release channel must match trusted enrollment',()=>{
 const m={...base(),channel:'stable',scope:null};
 assert.throws(()=>verify(m),/INVALID_RELEASE_MANIFEST/);
 assert.equal(verify(m,{channel:'stable'}).channel,'stable');
 assert.throws(()=>verify({...m,scope:base().scope},{channel:'stable'}),/RELEASE_SCOPE_MISMATCH/);
});
test('checks exact platform and schema version; requires migration for schema change',()=>{
 assert.throws(()=>verify({...base(),arch:'arm64'}),/INVALID_RELEASE_MANIFEST/);
 assert.throws(()=>verify({...base(),schema:{from:2,to:3}}),/RELEASE_SCHEMA_INCOMPATIBLE/);
 assert.throws(()=>verify({...base(),schema:{from:3,to:2}}),/RELEASE_SCHEMA_INCOMPATIBLE/);
 assert.throws(()=>verify({...base(),schema:{from:3,to:4}}),/RELEASE_MIGRATION_MISMATCH/);
 const m=base();m.schema.to=4;m.components.push({...m.components[0],kind:'migration',filename:'migration.zip'});
 assert.equal(verify(m).schema.to,4);
});
test('rejects unsafe names, duplicate packages and untrusted download fields',()=>{
 for(const name of ['../evil.zip','C:\\update.zip','nul.zip','a.zip.','a/b.zip']){
   const m=base();m.components[0].filename=name;
   assert.throws(()=>verify(m),/INVALID_RELEASE_COMPONENT/);
 }
 const duplicate=base();duplicate.components.push({...duplicate.components[0],kind:'server',filename:'UI-3.2.1.ZIP'});
 assert.throws(()=>verify(duplicate),/INVALID_RELEASE_COMPONENT/);
 assert.throws(()=>verify({...base(),downloadUrl:'https://example.invalid'}),/INVALID_RELEASE_MANIFEST/);
});
test('verifies exact downloaded artifact bytes and rejects tampering or truncation',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hub-artifact-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'update.zip');const component=verify().components[0];
 fs.writeFileSync(file,payload);assert.equal(await verifyArtifactFile(component,file),true);
 fs.writeFileSync(file,Buffer.alloc(payload.length,0));await assert.rejects(verifyArtifactFile(component,file),/UPDATE_ARTIFACT_HASH_MISMATCH/);
 fs.writeFileSync(file,payload.subarray(1));await assert.rejects(verifyArtifactFile(component,file),/UPDATE_ARTIFACT_SIZE_MISMATCH/);
});
test('rejects malformed and oversized manifests before processing',()=>{
 assert.throws(()=>verifyReleaseManifest(Buffer.alloc(64*1024+1),Buffer.alloc(64),policy),/INVALID_RELEASE_ENVELOPE/);
 assert.throws(()=>verify(base(),{schemaVersion:undefined}),/INVALID_TRUSTED_RELEASE_POLICY/);
 const malformed=Buffer.from('{not json');assert.throws(()=>verifyReleaseManifest(malformed,crypto.sign(null,malformed,signing.privateKey),policy),/INVALID_RELEASE_JSON/);
});
