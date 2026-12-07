import {readFileSync} from 'node:fs';
import {fireEvent,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';

afterEach(()=>{vi.restoreAllMocks();window.history.replaceState(null,'','/');document.body.innerHTML='';});
it('enables double-click editing and per-image controls only after an authenticated handshake',async()=>{
 document.body.innerHTML='<button id="editToggle"></button><section class="hero"><img id="heroImage" data-editable-image="heroImage" alt="Hero"></section><p data-editable-text="heroCopy">Published text</p>';
 const popup={closed:false,postMessage:vi.fn()} as unknown as Window;
 const nonce='a'.repeat(32);
 Object.defineProperty(window,'opener',{configurable:true,value:popup});
 const script=readFileSync('public/bunker/inline-editor.js','utf8');
 const run=()=>window.eval(`{const content={heroCopy:'Published text'}; const render=()=>{}; ${script}}`);
 const toggle=document.getElementById('editToggle')!;
 run();
 expect(toggle).not.toHaveClass('show');
 expect(popup.postMessage).not.toHaveBeenCalled();
 window.history.replaceState(null,'','/?editor='+nonce+'&editorOrigin='+encodeURIComponent('https://premieros.pages.dev'));
 run();
 expect(toggle).not.toHaveClass('show');
 const text=document.querySelector<HTMLElement>('[data-editable-text]')!;
 fireEvent.doubleClick(text);
 expect(text.hasAttribute('contenteditable')).toBe(false);
 const send=(payload:object,origin='https://premieros.pages.dev')=>window.dispatchEvent(new MessageEvent('message',{
  origin,source:popup,data:{channel:'bunker-editor-v1',nonce,...payload},
 }));
 const load=(popup.postMessage as ReturnType<typeof vi.fn>).mock.calls[0][0];
 const grant={id:load.id,ok:true,result:{content:{heroCopy:'Published text'},photos:{},revision:3}};
 send(grant,'https://attacker.example');
 expect(toggle).not.toHaveClass('show');
 send(grant);
 await waitFor(()=>expect(document.body.classList.contains('website-editing')).toBe(true));
 expect(toggle).toHaveClass('show');
 expect(document.querySelectorAll('.inline-image-change')).toHaveLength(1);
 fireEvent.doubleClick(text);
 expect(text.getAttribute('contenteditable')).toBe('plaintext-only');
 Object.defineProperty(text,'innerText',{configurable:true,value:'Edited text'});
 fireEvent.click(document.querySelector('.inline-text-actions button')!);
 const save=(popup.postMessage as ReturnType<typeof vi.fn>).mock.calls[1][0];
 expect(save).toMatchObject({op:'text',key:'heroCopy',value:'Edited text',revision:3});
 send({id:save.id,ok:false,error:'Conflict'});
 await waitFor(()=>expect(document.getElementById('inlineEditorStatus')!.textContent).toBe('Conflict'));
 expect(text.hasAttribute('contenteditable')).toBe(true);
 fireEvent.click(document.querySelectorAll('.inline-text-actions button')[1]);
 expect(text.textContent).toBe('Published text');
 fireEvent.click(document.getElementById('editToggle')!);
 expect(document.body.classList.contains('website-editing')).toBe(false);
 expect(toggle).not.toHaveClass('show');
 Reflect.deleteProperty(window,'opener');
});

it('opens a social link dialog by double click, saves through the authenticated bridge, and restores visitor mode',async()=>{
 document.body.innerHTML='<button id="editToggle"></button><div class="bunker-header-social"><button class="bunker-social-edit" data-network="instagram">Instagram</button></div>';
 const popup={closed:false,postMessage:vi.fn()} as unknown as Window;
 const nonce='b'.repeat(32);
 Object.defineProperty(window,'opener',{configurable:true,value:popup});
 window.history.replaceState(null,'','/?editor='+nonce);
 const states: Array<{editing:boolean;links:Record<string,string>}>=[];
 const record=(event:Event)=>states.push((event as CustomEvent).detail);
 document.addEventListener('bunker-social-state',record);
 const script=readFileSync('public/bunker/inline-editor.js','utf8');
 window.eval(`{const content={}; const render=()=>{}; ${script}}`);
 const dialog=document.querySelector<HTMLDialogElement>('dialog[aria-label="تعديل رابط التواصل"]')!;
 Object.defineProperty(dialog,'showModal',{value:()=>dialog.setAttribute('open','')});
 Object.defineProperty(dialog,'close',{value:()=>dialog.removeAttribute('open')});
 const icon=document.querySelector('.bunker-social-edit')!;
 fireEvent.doubleClick(icon);
 expect(dialog.open).toBe(false);
 const send=(payload:object)=>window.dispatchEvent(new MessageEvent('message',{
  origin:'https://com.sayedalaa82285.workers.dev',source:popup,data:{channel:'bunker-editor-v1',nonce,...payload},
 }));
 const load=(popup.postMessage as ReturnType<typeof vi.fn>).mock.calls[0][0];
 send({id:load.id,ok:true,result:{content:{},photos:{},social:{},revision:3}});
 await waitFor(()=>expect(document.body.classList.contains('website-editing')).toBe(true));
 expect(states[states.length-1]).toEqual({editing:true,links:{}});
 fireEvent.doubleClick(icon);
 expect(dialog.open).toBe(true);
 const input=dialog.querySelector<HTMLInputElement>('[name="social-url"]')!;
 fireEvent.change(input,{target:{value:'https://example.com/instagram'}});
 fireEvent.click(dialog.querySelector('[data-social-save]')!);
 const save=(popup.postMessage as ReturnType<typeof vi.fn>).mock.calls[1][0];
 expect(save).toMatchObject({op:'social',key:'instagram',value:'https://example.com/instagram',previous:''});
 send({id:save.id,ok:true,result:{key:'instagram',value:'https://example.com/instagram',social:{instagram:'https://example.com/instagram'}}});
 await waitFor(()=>expect(dialog.open).toBe(false));
 expect(states[states.length-1]).toEqual({editing:true,links:{instagram:'https://example.com/instagram'}});
 fireEvent.click(document.getElementById('editToggle')!);
 expect(states[states.length-1]).toEqual({editing:false,links:{instagram:'https://example.com/instagram'}});
 document.removeEventListener('bunker-social-state',record);
 Reflect.deleteProperty(window,'opener');
});
