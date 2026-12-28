import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// An isolated layout contract test: real shared CSS, synthetic rows and controls.
// The authenticated app, role visibility and business flows require separate e2e tests.
const css = [
  'src/components/premierWorkspaceClivo.css',
  'src/components/design/premierFluidWorkspace.css',
  'src/mobile-layer-fix.css',
].map(file => readFileSync(resolve(process.cwd(), file), 'utf8')).join('\n');

const sizes = [[320, 640], [390, 844], [844, 390], [768, 1024], [1024, 768], [1440, 900]] as const;
for (const dir of ['rtl', 'ltr'] as const) {
  for (const [width, height] of sizes) {
    test(`mobile WebKit scroll layout: stable workspace ${dir} ${width}x${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.setContent(`<!doctype html><html dir="${dir}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>
        *{box-sizing:border-box} html,body{margin:0}
        :root{--ui-page:238 242 247;--ui-surface:255 255 255;--ui-border:211 222 235;--ui-border-strong:180 198 220;--ui-text:24 50 82;--ui-primary:18 92 178;--ui-ring:18 92 178}
        .premier-backoffice{min-height:100vh;overflow-x:clip}
        [data-testid=app-header]{position:fixed;z-index:40;display:flex;align-items:center}
        [data-testid=app-sidebar]{position:fixed;display:flex}
        [data-testid=app-content-shell]{min-height:100vh;transition:margin .2s}
        [data-testid=design-content-surface]{width:100%;min-width:0}
        button,input,summary{min-height:40px;padding:5px 8px;font:inherit}
        [data-testid=data-table-scroll]{overflow:auto;max-height:320px}
        table{min-width:1100px;width:100%;border-collapse:collapse}
        td,th{padding:8px;white-space:nowrap}
        @media(max-width:1023px){[data-testid=app-sidebar]{display:none}}
        ${css}</style></head><body>
        <div class="premier-backoffice premier-clivo-workspace" data-testid="app-shell" data-premier-fluid-workspace="true" data-premier-stable-controls="true">
          <header data-testid="app-header" class="premier-workspace-header">Premier <button id="toggle">Menu</button></header>
          <aside data-testid="app-sidebar" class="premier-unified-sidebar" data-desktop-collapsed="false">Menu</aside>
          <div data-testid="app-content-shell"><main data-testid="app-main"><div data-testid="design-content-surface">
            <div class="premier-page-tools" data-testid="page-top-controls">
              <div data-testid="page-branch-wrapper"><button>${dir==='rtl'?'كل الفروع':'All branches'}</button></div>
              <div data-testid="workspace-primary-target"><button id="primary">${dir==='rtl'?'إضافة صنف':'Add item'}</button></div>
              <div class="workspace-inline-actions"><div data-testid="page-actions"><button>Export</button></div></div>
              <details data-testid="workspace-filters"><summary>Filters</summary>Demo</details>
            </div>
            <div data-testid="data-table-scroll" tabindex="0"><table><thead><tr><th>Test</th><th>Code</th></tr></thead><tbody>${Array.from({length:24},(_,i)=>`<tr><td>Demo ${i}</td><td>TEST</td></tr>`).join('')}</tbody></table></div>
            <div style="min-height:1200px">Synthetic test content</div>
          </div></main></div>
        </div><script>document.querySelector('#toggle').onclick=()=>{const a=document.querySelector('[data-testid=app-sidebar]');a.dataset.desktopCollapsed=String(a.dataset.desktopCollapsed!=='true')};document.querySelector('#primary').onclick=()=>{const b=document.querySelector('#primary');b.dataset.count=String(Number(b.dataset.count||0)+1)};</script>
        </body></html>`);
      const header = page.getByTestId('app-header');
      const controls = page.getByTestId('page-top-controls');
      const sidebar = page.getByTestId('app-sidebar');
      const table = page.getByTestId('data-table-scroll');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
      expect((await header.boundingBox())!.height).toBe(56);
      if (width >= 1024) {
        expect((await sidebar.boundingBox())!.width).toBe(224);
        await page.locator('#toggle').click();
        await expect(sidebar).toHaveCSS('width', '64px');
        await page.locator('#toggle').click();
        await expect(sidebar).toHaveCSS('width', '224px');
      }
      await page.locator('#primary').click();
      await expect(page.locator('#primary')).toHaveAttribute('data-count', '1');
      await page.evaluate(() => window.scrollTo(0, 300));
      await expect.poll(async () => (await controls.boundingBox())!.y - ((await header.boundingBox())!.y + (await header.boundingBox())!.height)).toBeGreaterThanOrEqual(0);
      await expect.poll(async () => (await controls.boundingBox())!.y - ((await header.boundingBox())!.y + (await header.boundingBox())!.height)).toBeLessThanOrEqual(5);
      const scroll = await table.evaluate((el, direction) => {
        el.scrollLeft = direction === 'rtl' ? -100 : 100;
        return { offset: Math.abs(el.scrollLeft), width: el.scrollWidth, client: el.clientWidth };
      }, dir);
      if (scroll.width > scroll.client + 100) expect(scroll.offset).toBeGreaterThan(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
    });
  }
}
