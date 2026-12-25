(() => {
  'use strict';
  const script = document.currentScript;
  const branch = script?.dataset.branch;
  if (!branch || !/^[a-f0-9-]{36}$/i.test(branch)) return;
  const premier = new URL(script.src).origin;
  const support = document.createElement('a');
  support.href = premier + '/#/customer-support/' + branch;
  support.target = '_blank';
  support.rel = 'noopener noreferrer';
  support.textContent = 'الشكاوى والاستفسارات';
  support.dir = 'rtl';
  support.style.cssText = 'position:fixed;bottom:22px;left:18px;z-index:900;padding:12px 18px;border-radius:24px;background:#231e19;color:#fff;text-decoration:none;font:bold 14px system-ui;box-shadow:0 3px 16px #0004';
  if (!document.querySelector('header [data-premier-support-link]')) document.body.append(support);

  const areas = document.querySelectorAll('[data-premier-social-links]');
  if (!areas.length) return;
  const socialPaths = {
    facebook: 'M14 21v-8h3l.5-4H14V7c0-1 .4-2 2-2h2V2h-3c-3.5 0-5 2-5 5v2H7v4h3v8z',
    instagram: 'M7 2h10a5 5 0 0 1 5 5v10a5 5 0 0 1-5 5H7a5 5 0 0 1-5-5V7a5 5 0 0 1 5-5Zm0 2a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3V7a3 3 0 0 0-3-3H7Zm5 3a5 5 0 1 1 0 10 5 5 0 0 1 0-10Zm0 2a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm5.5-3a1.2 1.2 0 1 1 0 2.4 1.2 1.2 0 0 1 0-2.4Z',
    tiktok: 'M13 2h3c.3 2.5 1.9 4 5 4.5v3.2a9 9 0 0 1-5-1.6V16a6 6 0 1 1-6-6c.4 0 .7 0 1 .1v3.3a2.8 2.8 0 1 0 2 2.6V2Z',
    whatsapp: 'M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 2a8 8 0 1 1-4.2 14.8l-.5-.3-2.5.7.7-2.5-.3-.5A8 8 0 0 1 12 4Zm-3 3c-.5 0-1 .3-1.3.8-.8 1.2-.1 3.5 1.8 5.4 1.8 1.8 4.3 2.7 5.7 2 .8-.4 1.1-1 1-1.5 0-.2-2.1-1.3-2.4-1.3-.3 0-.8.8-1.1.9-.6.1-2.8-1.8-2.9-2.4 0-.3.7-.9.6-1.2L9.5 7.3c-.1-.2-.3-.3-.5-.3Z',
    website: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm6.9 6h-3a14 14 0 0 0-1.4-3.6A8 8 0 0 1 18.9 8ZM12 4c.8 1 1.4 2.3 1.8 4h-3.6c.4-1.7 1-3 1.8-4ZM4.3 14a8 8 0 0 1 0-4h3.6a16 16 0 0 0 0 4H4.3Zm.8 2h3a14 14 0 0 0 1.4 3.6A8 8 0 0 1 5.1 16Zm3-8h-3a8 8 0 0 1 4.4-3.6A14 14 0 0 0 8.1 8Zm3.9 12c-.8-1-1.4-2.3-1.8-4h3.6c-.4 1.7-1 3-1.8 4Zm2.2-6H9.8a14 14 0 0 1 0-4h4.4a14 14 0 0 1 0 4Zm.3 5.6a14 14 0 0 0 1.4-3.6h3a8 8 0 0 1-4.4 3.6Zm1.6-5.6a16 16 0 0 0 0-4h3.6a8 8 0 0 1 0 4h-3.6Z',
  };
  function makeSocialIcon(key) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    svg.setAttribute('focusable','false');
    const path = document.createElementNS('http://www.w3.org/2000/svg','path');
    path.setAttribute('fill','currentColor');
    path.setAttribute('fill-rule','evenodd');
    path.setAttribute('d',socialPaths[key]);
    svg.append(path);
    return svg;
  }
  const networks = {facebook:['f','Facebook'], instagram:['◎','Instagram'], whatsapp:['◉','WhatsApp'], tiktok:['♪','TikTok'], website:['↗','Website']};
  let editorStateReceived=false;
  function renderLinks(links,editing=false) {
    for (const area of areas) {
      const header=area.dataset.socialVariant==='header';
      const bunker=header||area.id==='bunkerSocial';
      area.replaceChildren();
      for (const [key,[icon,label]] of Object.entries(networks)) {
        let url;
        try {
          const parsed=new URL(links?.[key]);
          if(parsed.protocol==='https:'&&!parsed.username&&!parsed.password)url=parsed.href;
        } catch { /* Missing or invalid links are not public. */ }
        const editable=editing&&bunker;
        if(!url&&!editable)continue;
        const link=document.createElement(editable?'button':'a');
        link.dataset.network=key;
        if(editable){
          link.type='button';
          link.className='bunker-social-edit';
          link.dataset.empty=url?'false':'true';
          link.setAttribute('aria-label',(url?'تعديل رابط ':'إضافة رابط ')+label);
          link.title=(url?'تعديل رابط ':'إضافة رابط ')+label;
        }else{
          link.href=url;link.target='_blank';link.rel='noopener noreferrer';
          link.setAttribute('aria-label',label);link.title=label;
        }
        if(header)link.append(makeSocialIcon(key));
        else {
          link.textContent=area.id==='bunkerSocial'?label:icon;
          if(!bunker)link.style.cssText='display:inline-grid;place-items:center;width:38px;height:38px;border:1px solid currentColor;border-radius:50%;margin:3px;text-decoration:none';
        }
        area.append(link);
      }
    }
  }
  if([...areas].some(area=>area.dataset.socialVariant==='header')) {
    document.addEventListener('bunker-social-state',event=>{
      editorStateReceived=true;
      renderLinks(event.detail?.links||{},event.detail?.editing===true);
    });
  }
  fetch('https://hvqlkapynjfjikqithvd.supabase.co/rest/v1/rpc/branch_contact_links', {
    method:'POST',
    headers:{apikey:'sb_publishable_9W6651rcdIsyBoegwGe_qw_MvCPRIPK','Content-Type':'application/json'},
    body:JSON.stringify({p_branch:branch}),
  }).then(response => response.ok ? response.json() : null).then(links => {
    if(links&&!editorStateReceived)renderLinks(links);
  }).catch(() => {});
})();
