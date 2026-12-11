import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectManagementParity } from './check-management-parity.js';

const env = {
  VITE_SUPABASE_URL: 'https://hvqlkapynjfjikqithvd.supabase.co',
  VITE_SUPABASE_ANON_KEY: 'sb_publishable_mock',
  PARITY_MANAGEMENT_READ_TOKEN: 'mock-scoped-management-token',
};
const contract = { rpcs: [{ name: 'example', params: ['value'] }], tables: ['examples'] };
const spec = { swagger: '2.0', paths: {
  '/rpc/example': { post: { parameters: [{ in: 'body', schema: { properties: { p_value: {} } } }] } },
  '/examples': { get: {} },
} };

test('keeps the management credential off the Data API and never follows redirects', async () => {
  const calls = [];
  const result = await inspectManagementParity(contract, env, async (url, init) => {
    calls.push([new URL(url), init]);
    return Response.json(calls.length === 1 ? spec : true);
  });
  assert.equal(result.decision, 'METADATA_MATCH');
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0].hostname, 'api.supabase.com');
  assert.equal(calls[0][0].searchParams.get('schema'), 'public');
  assert.match(calls[0][0].pathname, /\/database\/openapi$/);
  assert.equal(calls[0][1].headers.Authorization, 'Bearer ' + env.PARITY_MANAGEMENT_READ_TOKEN);
  assert.equal(calls[0][1].headers.apikey, undefined);
  assert.equal(calls[1][0].origin, env.VITE_SUPABASE_URL);
  assert.equal(calls[1][1].headers.Authorization, undefined);
  assert.equal(calls[1][1].headers.apikey, env.VITE_SUPABASE_ANON_KEY);
  assert.ok(calls.every(([, init]) => init.method === 'GET' && init.redirect === 'error'));
});
test('refuses an absent or secret Data API credential before sending any request', async () => {
  for (const value of ['', 'sb_secret_mock', 'sb_publishable_mock', 'aaa.bbb.ccc']) {
    await assert.rejects(inspectManagementParity(contract, {...env, PARITY_MANAGEMENT_READ_TOKEN:value}, () => assert.fail()), /MANAGEMENT_READ_TOKEN_REQUIRED/);
  }
});
test('rejects wrong Supabase project before network', async () => {
  await assert.rejects(inspectManagementParity(contract, {...env, VITE_SUPABASE_URL:'https://unrelated.supabase.co'}, () => assert.fail()), /WRONG_PROJECT/);
});
test('fails closed on 401, 403, 429 and 500 without exposing the response body', async () => {
  for (const status of [401,403,429,500]) {
    await assert.rejects(inspectManagementParity(contract, env, async () => new Response('private details', {status})), {message:'MANAGEMENT_OPENAPI_HTTP_' + status});
  }
});
test('malformed metadata is not a pass', async () => {
  await assert.rejects(inspectManagementParity(contract, env, async () => Response.json({})), /INVALID_OPENAPI/);
});
test('missing paths or mismatched RPC signatures are not a pass', async () => {
  for (const bad of [{swagger:'2.0',paths:{}}, {swagger:'2.0',paths:{...spec.paths,'/rpc/example':{post:{}}}}]) {
    const result = await inspectManagementParity(contract, env, async url => Response.json(url.includes('api.supabase.com') ? bad : true));
    assert.equal(result.decision,'REVIEW_REQUIRED');
  }
});
test('requires a strictly true kitchen sentinel and rejects HTTP errors', async () => {
  const run = value => inspectManagementParity(contract, env, async url => url.includes('api.supabase.com') ? Response.json(spec) : value);
  assert.equal((await run(Response.json('true'))).decision, 'REVIEW_REQUIRED');
  await assert.rejects(run(new Response('', {status:503})), /KITCHEN_SENTINEL_HTTP_503/);
});
