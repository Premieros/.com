import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { test, expect } from '@playwright/test';

const root = '/__cheque_recovery_fixture/';
const actorId = '00000000-0000-4000-8000-000000000001';
const branchId = '00000000-0000-4000-8000-000000000002';
const instrumentId = '00000000-0000-4000-8000-000000000003';
const journalId = '00000000-0000-4000-8000-000000000005';
function compile(path: string) {
  return ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;
}
const moduleBase = 'src/features/accounting/services/';
const sources = {
  incomingChequeBrowser: compile(moduleBase + 'incomingChequeBrowser.ts'),
  incomingChequeAttempt: compile(moduleBase + 'incomingChequeAttempt.ts'),
};
const html = `<!doctype html><html><body>
<button id="submit">Submit cheque</button><button id="resolve">Resolve attempt</button>
<button id="review">Review journal</button><output id="result"></output>
<script type="module">
import { createBrowserChequeAttempts } from './incomingChequeBrowser';
const scope={actorId:${JSON.stringify(actorId)},branchId:${JSON.stringify(branchId)}};
const instrumentId=${JSON.stringify(instrumentId)};
const client=createBrowserChequeAttempts(scope,{
  currentScope:()=>scope,
  authenticatedSession:async()=>({...scope,accessToken:'synthetic-volatile-token'}),
  attempt:async(_session,attempt,mode,payload,signal)=>{
    const r=await fetch('./attempt',{method:'POST',body:JSON.stringify({attempt,mode,payload}),signal});
    if(!r.ok) throw new Error('REQUEST_FAILED');return r.json();
  },
  journal:async(_session,attempt,journalId,signal)=>{
    const r=await fetch('./journal',{method:'POST',body:JSON.stringify({attempt,journalId}),signal});
    if(!r.ok) throw new Error('READ_FAILED');return r.json();
  }
},1200);
const out=document.getElementById('result');
function render(){const p=client.pending();out.textContent=p?'Pending '+p.attempt.operationId:'Ready';}
function wrap(fn){return async()=>{out.textContent='Working';try{
 const r=await fn();out.textContent=r?.status||'Reviewed';
}catch(e){out.textContent=e.message;}};}
document.getElementById('submit').onclick=wrap(()=>client.submit(instrumentId,'receive',{number:'synthetic-private-number',amount:'10.00'}));
document.getElementById('resolve').onclick=wrap(()=>client.resolve());
document.getElementById('review').onclick=wrap(()=>client.acknowledge(client.pending().attempt.operationId));
render();
</script></body></html>`;

test('actual Chromium Web Locks serialize two tabs, recover a lost response after reload and require fresh journal proof', async ({ context, page }) => {
  type WireAttempt = { actorId: string; branchId: string; instrumentId: string; operationId: string; action: string };
  const requests: { attempt: WireAttempt; mode: string; payload?: unknown }[] = [];
  let proofs = 0;
  let release!: () => void;
  const lostResponse = new Promise<void>(resolve => { release = resolve; });
  const posted = (a: WireAttempt) => ({ operation_id: a.operationId, actor_id: a.actorId,
    branch_id: a.branchId, instrument_id: a.instrumentId, action: a.action, journal_id: journalId,
    state: 'pending', status: 'posted' });
  await context.route('**' + root + '**', async route => {
    const name = new URL(route.request().url()).pathname.slice(root.length);
    if (name === 'index.html') return route.fulfill({ contentType: 'text/html', body: html });
    if (name === 'incomingChequeBrowser' || name === 'incomingChequeAttempt')
      return route.fulfill({ contentType: 'text/javascript', body: sources[name] });
    if (name === 'attempt') {
      const body = route.request().postDataJSON();
      requests.push(body);
      if (body.mode === 'submit') {
        // Simulate remote commitment but the response never arrives in time.
        await lostResponse;
      }
      try { await route.fulfill({ json: posted(body.attempt) }); } catch { /* local wait was aborted */ }
      return;
    }
    if (name === 'journal') {
      const body = route.request().postDataJSON();
      proofs++;
      return route.fulfill({ json: { ...posted(body.attempt), posted: true,
        branch_id: proofs === 1 ? instrumentId : branchId } });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  const other = await context.newPage();
  await Promise.all([page.goto(root + 'index.html'), other.goto(root + 'index.html')]);
  try {
    await expect(page.locator('#result')).toHaveText('Ready');
    await expect(other.locator('#result')).toHaveText('Ready');
    expect(await page.evaluate(() => window.isSecureContext && !!navigator.locks && !!crypto.randomUUID)).toBe(true);
    await page.getByRole('button', { name: 'Submit cheque' }).click();
    await expect.poll(() => requests.length).toBe(1);
    await other.getByRole('button', { name: 'Submit cheque' }).click();
    await expect(page.locator('#result')).toHaveText('CHEQUE_REQUEST_TIMEOUT');
    await expect(other.locator('#result')).toHaveText('RESOLVE_OR_REVIEW_EXISTING_ATTEMPT');
    expect(requests).toHaveLength(1);
    release();
    await other.reload();
    await expect(other.locator('#result')).toHaveText('Pending ' + requests[0].attempt.operationId);
    const storage = await other.evaluate(() => JSON.stringify(localStorage));
    expect(storage).not.toMatch(/synthetic-private-number|synthetic-volatile-token/);
    await other.getByRole('button', { name: 'Resolve attempt' }).click();
    await expect(other.locator('#result')).toHaveText('posted');
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual({ attempt: requests[0].attempt, mode: 'resolve' });
    await other.getByRole('button', { name: 'Review journal' }).click();
    await expect(other.locator('#result')).toHaveText('JOURNAL_REVIEW_REQUIRED');
    await other.getByRole('button', { name: 'Review journal' }).click();
    await expect(other.locator('#result')).toHaveText('Reviewed');
    await page.reload();
    await expect(page.locator('#result')).toHaveText('Ready');
    expect(proofs).toBe(2);
    expect(requests.filter(r => r.mode === 'submit')).toHaveLength(1);
  } finally {
    release();
    await other.close();
  }
});
