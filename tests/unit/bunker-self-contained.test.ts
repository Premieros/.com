// @vitest-environment node
import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {inlineBunkerAssets} from '../../scripts/build/bunkerInlineEditor';

it('ships editing tools inside the website document despite host-wide HTML rewrites',()=>{
 const html=readFileSync('public/bunker/index.html','utf8');
 const js=readFileSync('public/bunker/inline-editor.js','utf8');
 const css=readFileSync('public/bunker/inline-editor.css','utf8');
 const output=inlineBunkerAssets(html,css,js);
 expect(output).toContain(js);
 expect(output).toContain(css);
 expect(output).not.toContain('src="/bunker/inline-editor.js"');
 expect(output).not.toContain('href="/bunker/inline-editor.css"');
 expect(output).toContain('const bridge=window.opener');
 expect(()=>inlineBunkerAssets('<html></html>',css,js)).toThrow('markers');
});

it('places the English complaints link in the BUNKER header without changing its branch',()=>{
 const html=readFileSync('public/bunker/index.html','utf8');
 const header=html.slice(html.indexOf('<header>'),html.indexOf('</header>')+9);
 expect(header).toContain('data-premier-support-link');
 expect(header).toContain('d56aae83-f1b3-4153-9224-87594500368d?lang=en');
 expect(header).toContain('>Complaints</a>');
 expect(readFileSync('public/branch-contact.js','utf8')).toContain("if (!document.querySelector('header [data-premier-support-link]')) document.body.append(support);");
});
