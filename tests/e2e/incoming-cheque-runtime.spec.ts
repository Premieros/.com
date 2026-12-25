import { build } from 'esbuild';
import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';

const host = 'https://cheque-pilot.invalid';
const actor = '10000000-0000-4000-8000-000000000001';
const branch = '10000000-0000-4000-8000-000000000002';
const other = '10000000-0000-4000-8000-000000000003';
const party = '10000000-0000-4000-8000-000000000004';
const sale = '10000000-0000-4000-8000-000000000005';
const journal = '10000000-0000-4000-8000-000000000006';
const arAccount='10000000-0000-4000-8000-000000000007';
const holding='10000000-0000-4000-8000-000000000008';

// Bundle the actual React runtime and form components for an intercepted,
// synthetic HTTPS origin. Only context providers are fixtures. The browser
// uses real fetch, real storage and Web Locks; no hosted project is contacted.
const hooks = `
export const state={branch:'${branch}',allowed:true};
export const useAuth=()=>({user:{id:'${actor}'},session:{user:{id:'${actor}'},
 access_token:'fixture.'+btoa(JSON.stringify({sub:'${actor}',role:'authenticated'})).replace(/=+$/,'')+'.signature'},loading:false});
export const useBranchScope=()=>({actionBranchId:state.branch,selectedBranchSet:new Set([state.branch]),loading:false});
export const useLanguage=()=>({lang:'en'});
export const useCan=()=>()=>state.allowed;
`;

test('actual incoming cheque React runtime: scoped form, lost response, reload, one operation and journal review', async ({page,context})=>{
  const output=await build({
    stdin:{contents:`
import React from 'react';
import {createRoot} from 'react-dom/client';
import {IncomingChequeRuntime} from '@/features/accounting/components/IncomingChequeRuntime';
import {state} from 'cheque-pilot-hooks';
const root=createRoot(document.getElementById('app'));
function render(){root.render(<IncomingChequeRuntime config={{projectUrl:'${host}',publishableKey:'sb_publishable_fixture',enableSetup:true,branchId:'${branch}'}}/>);}
document.getElementById('switch').onclick=()=>{state.branch=state.branch==='${branch}'?'${other}':'${branch}';render();};
document.getElementById('deny').onclick=()=>{state.allowed=false;render();};
render();
`,resolveDir:process.cwd(),loader:'tsx'},
    bundle:true,write:false,format:'esm',platform:'browser',jsx:'automatic',
    tsconfig:resolve('tsconfig.app.json'),
    plugins:[{name:'synthetic-session-only',setup(b){
      b.onResolve({filter:/^(cheque-pilot-hooks|@\/context\/AuthContext|@\/context\/LanguageContext|@\/lib\/permissions|@\/lib\/branchScope)$/},()=>({path:'hooks',namespace:'pilot'}));
      b.onLoad({filter:/.*/,namespace:'pilot'},()=>({contents:hooks,loader:'js'}));
    }}],
  });
  const html='<html><body><button id="switch">Switch synthetic branch</button><button id="deny">Revoke synthetic access</button><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>';
  const attempts:Record<string,unknown>[]=[];
  const journalReads:Record<string,unknown>[]=[];
  const configurations:Record<string,unknown>[]=[];
  let configured=false, enabled=false, stateUnavailable=false;
  await context.route(host+'/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/')return route.fulfill({contentType:'text/html',body:html});
    if(path==='/fixture.js')return route.fulfill({contentType:'text/javascript',body:output.outputFiles[0].text});
    if(!path.startsWith('/rest/v1/rpc/'))return route.fulfill({status:404});
    const body=route.request().postDataJSON();
    expect(route.request().headers().authorization).toMatch(/^Bearer fixture\./);
    expect(route.request().headers().apikey).toBe('sb_publishable_fixture');
    expect(body.p_branch).toBe(branch); // explicit route pilot forbids foreign branch fetches
    const current=body.p_branch as string;
    const base={branch_id:current,has_more:false,rows:[]};
    if(path.endsWith('_pilot_state')) return stateUnavailable ? route.abort('failed') : route.fulfill({json:{branch_id:current,enabled,configured}});
    if(path.endsWith('_setup')){
      return route.fulfill({json:{...base,party_account_id:arAccount,holding_account_id:current===branch&&configured?holding:null,
        ready:current===branch&&configured,locked:false,next_id:null,rows:current===branch?[{id:holding,branch_id:branch,code:'1234',name:'Dedicated cheque holding'}]:[]}});
    }
    if(path.endsWith('_configure')){
      configurations.push(body);expect(current).toBe(branch);expect(body.p_holding).toBe(holding);
      configured=true;
      return route.fulfill({json:{configured:true,branch_id:branch,party_account_id:arAccount,holding_account_id:holding}});
    }
    if(path.endsWith('_list'))return route.fulfill({json:{...base,next_cursor:null}});
    if(path.endsWith('_customers'))return route.fulfill({json:{...base,next_id:null,rows:current===branch?[{id:party,branch_id:branch,name:'Pilot customer'}]:[]}});
    if(path.endsWith('_collectible_invoices')){
      expect(body.p_party).toBe(party);
      return route.fulfill({json:{...base,party_id:party,next_cursor:null,rows:[{id:sale,branch_id:branch,party_id:party,invoice_number:'PILOT-101',native_paid:'0.00',instrument_paid:'0.00',open_amount:'80.00',created_at:'2026-12-01T00:00:00.000000Z'}]}});
    }
    if(path.endsWith('_attempt')){
      attempts.push(body);
      expect(current).toBe(branch);
      if(body.p_mode==='submit')return route.abort('failed'); // remote outcome intentionally ambiguous
      return route.fulfill({json:{status:'posted',state:'pending',operation_id:body.p_operation,actor_id:actor,branch_id:branch,instrument_id:body.p_instrument,action:body.p_action,journal_id:journal}});
    }
    if(path.endsWith('_journal_evidence')){
      journalReads.push(body);
      return route.fulfill({json:{posted:true,state:'pending',operation_id:body.p_operation,actor_id:actor,branch_id:branch,instrument_id:body.p_instrument,action:body.p_action,journal_id:journal}});
    }
    return route.fulfill({status:404});
  });
  await page.goto(host+'/');
  await expect(page.getByRole('heading',{name:'Incoming cheques'})).toBeVisible();
  expect(await page.evaluate(()=>isSecureContext && !!navigator.locks && !!crypto.randomUUID)).toBe(true);
  await expect(page.getByText('New cheque receipts are paused for this branch. Register and settlement remain available.')).toBeVisible();
  await expect(page.getByLabel('Receipt customer')).toHaveCount(0);
  await expect(page.getByLabel('Dedicated cheque account')).toHaveCount(0);
  enabled=true;
  await page.getByRole('button',{name:'Refresh cheque availability'}).click();
  await expect(page.getByText('Configure the cheque account before receiving.')).toBeVisible();
  await page.getByLabel('Dedicated cheque account').selectOption(holding);
  await page.getByRole('button',{name:'Save cheque account'}).click();
  await expect(page.getByText('Cheque account verified and saved')).toBeVisible();
  expect(configurations).toHaveLength(1);
  await page.getByLabel('Receipt customer').selectOption(party);
  await page.getByLabel('Receipt invoice').selectOption(sale);
  await page.getByLabel('Cheque number').fill('0000123');
  await page.getByLabel('Cheque amount').fill('10.50');
  await page.getByLabel('Issue date').fill('2026-12-01');
  await page.getByLabel('Due date').fill('2026-12-25');
  await page.getByRole('button',{name:'Record cheque'}).click();
  await expect(page.getByText('Result not confirmed; the attempt is retained. Check it again only.')).toBeVisible();
  expect(attempts).toHaveLength(1);
  expect(attempts[0]).toMatchObject({p_actor:actor,p_branch:branch,p_mode:'submit',p_action:'receive',p_payload:{number:'0000123',customer_id:party,sale_id:sale,amount:'10.50'}});
  stateUnavailable=true;
  await page.getByRole('button',{name:'Refresh cheque availability'}).click();
  await expect(page.getByText('Cheque availability unverified. New receipt unavailable.')).toBeVisible();
  await expect(page.getByLabel('Receipt customer')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Check same attempt'})).toBeVisible();
  stateUnavailable=false;enabled=false;
  await page.getByRole('button',{name:'Refresh cheque availability'}).click();
  await expect(page.getByText('New cheque receipts are paused for this branch. Register and settlement remain available.')).toBeVisible();
  await expect(page.getByRole('button',{name:'Check same attempt'})).toBeVisible();
  await page.getByRole('button',{name:'Switch synthetic branch'}).click();
  await expect(page.getByTestId('incoming-cheque-register')).toHaveCount(0);
  await expect(page.getByTestId('incoming-cheque-recovery')).toHaveCount(0);
  await expect(page.getByLabel('Receipt customer')).toHaveCount(0);
  await expect(page.getByRole('option',{name:'Pilot customer'})).toHaveCount(0);
  await page.getByRole('button',{name:'Switch synthetic branch'}).click();
  await page.reload(); // first synthetic branch; persisted same operation metadata
  await expect(page.getByRole('button',{name:'Check same attempt'})).toBeVisible();
  expect(await page.evaluate(()=>JSON.stringify(localStorage))).not.toContain('0000123');
  await page.getByRole('button',{name:'Check same attempt'}).click();
  await expect(page.getByRole('button',{name:'Verify journal'})).toBeVisible();
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toMatchObject({p_operation:attempts[0].p_operation,p_mode:'resolve',p_payload:null});
  await page.getByRole('button',{name:'Verify journal'}).click();
  await expect(page.getByText('Attempt outcome reviewed.')).toBeVisible();
  expect(journalReads).toHaveLength(1);
  expect(journalReads[0]).toMatchObject({p_operation:attempts[0].p_operation,p_journal:journal});
  expect(attempts.filter(a=>a.p_mode==='submit')).toHaveLength(1);
  await page.getByRole('button',{name:'Revoke synthetic access'}).click();
  await expect(page.getByTestId('incoming-cheque-register')).toHaveCount(0);
});
