'use strict';
// Offline verifier only. No fetching, installing, signing or activation.
// Public keys and installed-state policy must be provisioned by trusted enrollment,
// NEVER by the manifest or by a client request. The release signature covers raw bytes.
const crypto = require('node:crypto');
const fs = require('node:fs');
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_VALIDITY_MS = 30 * 24 * 60 * 60 * 1000;
const COMPONENTS = new Set(['ui', 'server', 'printing', 'desktop', 'migration']);
const fail = code => { throw Error(code); };
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, names) => isObject(value) &&
  Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
const safeInt = value => Number.isSafeInteger(value) && value >= 0;
const safeId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{3,80}$/.test(value);
const filename = value => typeof value === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(value) && !value.endsWith('.') &&
  !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value);
const sha256 = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
function checkedTime(value) {
  // Exact UTC ISO time prevents locale-dependent expiry or date normalization.
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))
    fail('INVALID_RELEASE_TIME');
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== value) fail('INVALID_RELEASE_TIME');
  return timestamp;
}
function immutable(value) {
  if (value && typeof value === 'object') Object.values(value).forEach(immutable);
  return Object.freeze(value);
}
function verifyReleaseManifest(bytes, signature, policy) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > MAX_MANIFEST_BYTES ||
    !Buffer.isBuffer(signature) || signature.length !== 64) fail('INVALID_RELEASE_ENVELOPE');
  if (!policy || !safeInt(policy.installedSequence) || !safeInt(policy.schemaVersion) ||
    !safeId(policy.organizationId) || !safeId(policy.branchId) ||
    !['pilot','stable'].includes(policy.channel) || policy.platform !== 'win32' || policy.arch !== 'x64')
    fail('INVALID_TRUSTED_RELEASE_POLICY');
  const trusted = policy.trustedPublicKey;
  let key;
  try {
    key = trusted?.type === 'public' ? trusted : crypto.createPublicKey(trusted);
    if (key.asymmetricKeyType !== 'ed25519' || !crypto.verify(null, bytes, key, signature)) fail('INVALID_RELEASE_SIGNATURE');
  } catch { fail('INVALID_RELEASE_SIGNATURE'); }
  let manifest;
  try { manifest = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)); }
  catch { fail('INVALID_RELEASE_JSON'); }
  if (!exact(manifest, ['format','releaseId','version','sequence','channel','issuedAt','expiresAt','platform','arch','scope','schema','components']) ||
      manifest.format !== 1 || !safeId(manifest.releaseId) ||
      typeof manifest.version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(manifest.version) ||
      manifest.version.length > 32 || !safeInt(manifest.sequence) ||
      manifest.platform !== policy.platform || manifest.arch !== policy.arch ||
      manifest.channel !== policy.channel) fail('INVALID_RELEASE_MANIFEST');
  if (manifest.sequence <= policy.installedSequence) fail('RELEASE_REPLAY_OR_DOWNGRADE');
  const issuedAt = checkedTime(manifest.issuedAt), expiresAt = checkedTime(manifest.expiresAt);
  const now = policy.now === undefined ? Date.now() : policy.now;
  if (!Number.isSafeInteger(now) || now < issuedAt || now >= expiresAt ||
      expiresAt <= issuedAt || expiresAt-issuedAt > MAX_VALIDITY_MS) fail('RELEASE_EXPIRED_OR_NOT_YET_VALID');
  // Stable is authorized by the trusted enrollment's channel. A pilot release
  // is additionally pinned to exactly one organization and branch.
  if (manifest.channel === 'pilot') {
    if (!exact(manifest.scope,['organizationId','branchId']) ||
        manifest.scope.organizationId !== policy.organizationId || manifest.scope.branchId !== policy.branchId)
      fail('RELEASE_SCOPE_MISMATCH');
  } else if (manifest.scope !== null) fail('RELEASE_SCOPE_MISMATCH');
  if (!exact(manifest.schema,['from','to']) || !safeInt(manifest.schema.from) || !safeInt(manifest.schema.to) ||
      manifest.schema.from !== policy.schemaVersion || manifest.schema.to < manifest.schema.from)
    fail('RELEASE_SCHEMA_INCOMPATIBLE');
  if (!Array.isArray(manifest.components) || manifest.components.length < 1 ||
      manifest.components.length > COMPONENTS.size) fail('INVALID_RELEASE_COMPONENTS');
  const seenKinds = new Set(), seenNames = new Set();
  for (const item of manifest.components) {
    if (!exact(item,['kind','filename','bytes','sha256']) || !COMPONENTS.has(item.kind) ||
        !filename(item.filename) || !safeInt(item.bytes) || item.bytes < 1 ||
        item.bytes > MAX_ARTIFACT_BYTES || !sha256(item.sha256) ||
        seenKinds.has(item.kind) || seenNames.has(item.filename.toLowerCase())) fail('INVALID_RELEASE_COMPONENT');
    seenKinds.add(item.kind); seenNames.add(item.filename.toLowerCase());
  }
  if (seenKinds.has('migration') !== (manifest.schema.to > manifest.schema.from))
    fail('RELEASE_MIGRATION_MISMATCH');
  return immutable(manifest);
}
// File verification is a separate step. The updater must retain verified bytes
// in private staging and verify them again just before any future activation.
async function verifyArtifactFile(component, filePath) {
  if (!component || !safeInt(component.bytes) || component.bytes < 1 ||
      component.bytes > MAX_ARTIFACT_BYTES || !sha256(component.sha256)) fail('INVALID_RELEASE_COMPONENT');
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  for await (const chunk of fs.createReadStream(filePath)) {
    bytes += chunk.length;
    if (bytes > component.bytes) fail('UPDATE_ARTIFACT_SIZE_MISMATCH');
    hash.update(chunk);
  }
  if (bytes !== component.bytes) fail('UPDATE_ARTIFACT_SIZE_MISMATCH');
  if (hash.digest('hex') !== component.sha256) fail('UPDATE_ARTIFACT_HASH_MISMATCH');
  return true;
}
module.exports = {verifyReleaseManifest,verifyArtifactFile};
