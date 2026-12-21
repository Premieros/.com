import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import lanModule from './lan-preview.cjs';
import { chromium, webkit, devices } from '@playwright/test';
import server from './server.cjs';
import labFactory from './local-ui-test-fixture.cjs';

// Serve the actual generated React build from the real enrolled Hub server.
// Isolate every network request except the loopback LAN endpoint.
const lab=labFactory.fixture(path.resolve('branch-hub/local-ui'));
const tlsDir=process.env.PREMIER_CI_LAN_FIXTURE;
const isLan=Boolean(tlsDir);
const hub=isLan?lanModule.createLanPreview({uiDir:path.resolve('branch-hub/local-ui'),port:0,address:fs.readFileSync(path.join(tlsDir,'address'),'utf8'),
 root:fs.readFileSync(path.join(tlsDir,'ca.pem')),certificate:fs.readFileSync(path.join(tlsDir,'leaf.pem')),privateKey:fs.readFileSync(path.join(tlsDir,'leaf.key')),isAuthorized:()=>true}):server.createHub(lab.config);
try {
  const bound=await hub.listen();
  const origin=isLan?new URL(bound.url).origin:'http://127.0.0.1:'+bound.port;
  for (const [type,profile] of [[chromium,devices['Desktop Chrome']],[webkit,devices['iPhone 13']],[webkit,devices['iPad (gen 7)']]]) {
    const browser=await type.launch({headless:true});
    try {
      const {defaultBrowserType,...options}=profile;
      const context=await browser.newContext({...options,serviceWorkers:'block',ignoreHTTPSErrors:false});
      const external=[],requests=[],errors=[],responses=[],consoleErrors=[];
      await context.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin!==origin){external.push(url.origin);return route.abort();}
        requests.push(url.pathname);return route.continue();
      });
      const page=await context.newPage();
      page.on('pageerror',err=>errors.push(String(err)));
      page.on('response',res=>responses.push([new URL(res.url()).pathname,res.status()]));
      page.on('console',msg=>{if(msg.type()==='error')consoleErrors.push(msg.text());});
      try {
        const response=await page.goto(origin+'/',{waitUntil:'networkidle'});
        assert.equal(response?.status(),200);
        if(isLan)assert.equal(await page.evaluate(()=>window.isSecureContext),true);
        await page.getByTestId('login-surface').waitFor({timeout:10000});
      } catch (error) {
        console.error('Local preview boot diagnostics',JSON.stringify({responses,errors,consoleErrors,external}));
        throw error;
      }
      assert.match(await page.getByTestId('local-preview-notice').innerText(),/معاينة محلية/);
      assert.equal(await page.getByTestId('login-submit').isDisabled(),true);
      assert.equal(await page.locator('#login-username').isDisabled(),true);
      await page.getByTestId('login-language-toggle').click();
      assert.match(await page.getByTestId('local-preview-notice').innerText(),/Isolated local preview/);
      await page.getByTestId('login-mode-toggle').getByRole('button').nth(1).click();
      assert.equal(await page.locator('#login-email').isDisabled(),true);
      await page.reload({waitUntil:'networkidle'});
      assert.match(await page.getByTestId('local-preview-notice').innerText(),/Isolated local preview/);
      assert.deepEqual(external,[]);
      assert.deepEqual(errors,[]);
      assert.ok(requests.every(p=>p==='/'||p.startsWith('/assets/')),requests.join(','));
      console.log('PASS',defaultBrowserType,profile.viewport);
    } finally {await browser.close();}
  }
} finally {await hub.close();lab.cleanup();}
