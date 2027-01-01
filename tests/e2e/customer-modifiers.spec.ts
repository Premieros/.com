import { expect, test } from '@playwright/test';

const bunker = '3236a6be44494d89ba2b2a4e7c55fb140564f5a6ae5f4db7bcd7ace6eadeaf62';
const generic = 'b'.repeat(64);
const supportBranch = '11111111-2222-4333-8444-555555555555';

for(const english of [false,true]){
  const language=english?'English':'Arabic';
  test(`Customer modifier candidate ${language} mobile WebKit scroll layout: actual QR entry, required choices, configured cart and exact retry`,async({page})=>{
    await page.setViewportSize({width:390,height:844});
    const token=english?bunker:generic;
    const label=(ar:string,en:string)=>english?en:ar;
    const brand=label('فرع تجريبي','BUNKER');
    const product={id:'fixture-product',name:label('قهوة تجريبية','Fixture coffee'),price:20,category_id:'fixture-category',category_name:label('مشروبات','Drinks'),
      modifier_groups:[
        {id:'fixture-size',name:'الحجم',name_en:'Size',min_selections:1,max_selections:1,options:[
          {id:'fixture-large',name:'كبير',name_en:'Large',price_delta:5},{id:'fixture-xl',name:'أكبر',name_en:'XL',price_delta:8}]},
        {id:'fixture-extra',name:'إضافات',name_en:'Extras',min_selections:0,max_selections:1,options:[
          {id:'fixture-cream',name:'كريمة',name_en:'Cream',price_delta:2}]},
      ]};
    const malformed={...product,id:'fixture-unavailable',name:label('صنف غير متاح','Unavailable fixture'),
      modifier_groups:[{...product.modifier_groups[0],min_selections:2,max_selections:2,options:[product.modifier_groups[0].options[0]]}]};
    const menu={table_name:'',table_id:'',branch_name:brand,currency:english?'EGP':'ج.م',appearance:{brand_name:brand},tables:[],products:[product,malformed]};
    const identity={id:'synthetic-visit',order_type:'pickup',table_id:null,table_name:'',has_request:false,status:'open',pin_set:false};
    const writes:string[]=[]; const place:Array<Record<string,unknown>>=[];let placed=false,guestSession='';
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());if(url.hostname==='127.0.0.1'||url.hostname==='localhost')return route.continue();
      const fn=url.pathname.split('/').pop()||'';
      const payload=route.request().method()==='POST'&&url.pathname.includes('/rpc/')?route.request().postDataJSON():null;
      if(fn==='qr_guest_entry')return route.fulfill({json:{enabled:true,branch_name:brand,currency:menu.currency,tables:[]}});
      if(fn==='qr_public_catalog'||fn==='qr_guest_menu')return route.fulfill({json:menu});
      if(fn==='branch_website_theme_public')return route.fulfill({json:'dark'});
      if(fn==='customer_support_qr_branch')return route.fulfill({json:supportBranch});
      if(fn==='qr_guest_lookup')return route.fulfill({json:{registered:true}});
      if(fn==='qr_guest_begin'){writes.push(fn);guestSession=payload.p_session;return route.fulfill({json:identity});}
      if(fn==='qr_guest_place'){writes.push(fn);place.push(payload);if(place.length===1)return route.fulfill({status:500,json:{message:'Synthetic transient response'}});placed=true;return route.fulfill({json:{id:'synthetic-request',status:'pending'}});}
      if(fn==='qr_guest_track')return route.fulfill({json:{visit:{...identity,has_request:placed},requests:placed?[{id:'synthetic-request',status:'pending',
        items:[{product_id:product.id,name:product.name,quantity:1,price:27,modifier_option_ids:['fixture-cream','fixture-large'],modifiers_snapshot:[
          {group_id:'fixture-size',group_name:'الحجم',group_name_en:'Size',option_id:'fixture-large',option_name:'كبير',option_name_en:'Large',price_delta:5},
          {group_id:'fixture-extra',group_name:'إضافات',group_name_en:'Extras',option_id:'fixture-cream',option_name:'كريمة',option_name_en:'Cream',price_delta:2}]},
          {product_id:product.id,name:product.name,quantity:1,price:28,modifier_option_ids:['fixture-xl'],modifiers_snapshot:[
            {group_id:'fixture-size',group_name:'الحجم',group_name_en:'Size',option_id:'fixture-xl',option_name:'أكبر',option_name_en:'XL',price_delta:8}]}],created_at:'2027-01-01T08:00:00Z',requested_table:''}]:[],bills:[],calls:[]}});
      if(url.pathname.includes('/rpc/')&&/place|submit|begin|save|change_fulfillment/.test(fn))writes.push(fn);
      return route.fulfill({json:null});
    });
    await page.goto(english?'/?bunker_order=1#/qr/'+token:'/#/qr/'+token);
    const root=page.locator('main.customer-storefront.customer-order-menu');
    await expect(root).toHaveAttribute('dir',english?'ltr':'rtl');
    const addCard=(name:string)=>page.getByRole('button',{name:label('إضافة ','Add ')+name,exact:true});
    const addDetail=page.getByRole('button',{name:english?/Add to cart/:/أضف إلى السلة/});
    const back=page.getByRole('button',{name:label('العودة للمنيو','Back to menu'),exact:true});
    await addCard(malformed.name).click();await expect(addDetail).toBeDisabled();
    await expect(page.getByRole('alert')).toContainText(label('تعذر تحميل إضافات الصنف','These options cannot be loaded'));
    await back.click();
    await addCard(product.name).click();await expect(addDetail).toBeDisabled();
    await expect(page.getByText(label('إلزامي · اختر 1','Required · Choose 1'),{exact:true})).toBeVisible();
    const progress=page.getByRole('progressbar',{name:label('اكتمال الاختيارات الإلزامية','Required options completed')});
    await expect(progress).toHaveAttribute('aria-valuenow','0');
    await expect(progress).toHaveAttribute('aria-valuemax','1');
    await expect(root.locator('.customer-build-selection')).toHaveCount(0);
    await page.getByRole('checkbox',{name:new RegExp(label('كبير','Large'))}).check();
    await page.getByRole('checkbox',{name:new RegExp(label('كريمة','Cream'))}).check();
    await expect(addDetail).toBeEnabled();await expect(addDetail).toContainText('27.00');
    await expect(progress).toHaveAttribute('aria-valuenow','1');
    const chosen=root.locator('.customer-build-selection');
    await expect(chosen.locator('li')).toHaveCount(2);
    await expect(chosen).toContainText(label('كبير','Large'));
    await expect(chosen).toContainText(label('كريمة','Cream'));
    await page.evaluate(()=>window.scrollTo(0,0));
    const fallback=await root.locator('.customer-detail-stage .customer-detail-image').boundingBox();
    expect(fallback?.height).toBeLessThanOrEqual(100);
    await test.info().attach(`modifier-detail-${language}`,{body:await page.screenshot({animations:'disabled'}),contentType:'image/png'});
    await page.setViewportSize({width:1024,height:768});
    const visual=await root.locator('.customer-detail-visual').boundingBox(),controls=await root.locator('.customer-detail-copy').boundingBox();
    expect(visual).not.toBeNull();expect(controls).not.toBeNull();
    if(visual&&controls){expect(Math.abs(visual.y-controls.y)).toBeLessThan(5);
      expect(english?visual.x+visual.width<=controls.x:controls.x+controls.width<=visual.x).toBe(true);
      const dock=await root.locator('.customer-detail-action').boundingBox();
      expect(dock).not.toBeNull();
      if(dock) { expect(dock.x).toBeGreaterThanOrEqual(controls.x-1);expect(dock.x+dock.width).toBeLessThanOrEqual(controls.x+controls.width+1); }
    }
    await page.emulateMedia({reducedMotion:'reduce'});
    expect(await chosen.locator('li').first().evaluate(el=>getComputedStyle(el).animationName)).toBe('none');
    expect(await progress.locator('span').evaluate(el=>getComputedStyle(el).transitionDuration)).toBe('0s');
    await test.info().attach(`modifier-detail-desktop-${language}`,{body:await page.screenshot({animations:'disabled'}),contentType:'image/png'});
    await page.setViewportSize({width:390,height:844});
    await page.emulateMedia({reducedMotion:'no-preference'});
    await addDetail.click();
    await addCard(product.name).click();
    await page.getByRole('checkbox',{name:new RegExp(label('أكبر','XL'))}).check();
    await expect(addDetail).toContainText('28.00');await addDetail.click();
    await page.getByRole('button',{name:english?/View cart/:/عرض السلة/}).click();
    await expect(root.locator('.customer-cart-item')).toHaveCount(2);
    await expect(root.locator('.customer-modifier-summary')).toContainText([label('كبير','Large'),label('أكبر','XL')]);
    await expect(root.locator('.customer-total')).toContainText('55.00');
    expect(writes).toHaveLength(0);
    await page.getByRole('button',{name:label('اختيار طريقة استلام الطلب','Choose how to receive your order')}).click();
    await page.getByRole('button',{name:english?/Pickup/:/استلام من المطعم/}).click();
    await page.getByLabel(label('رقم الهاتف','Phone number'),{exact:true}).fill('01000000000');
    await page.getByRole('button',{name:label('متابعة','Continue'),exact:true}).click();
    await page.getByRole('button',{name:label('دخول المنيو','Open menu'),exact:true}).click();
    await expect(root.locator('.customer-cart-item')).toHaveCount(2);
    await expect(root.locator('.customer-total')).toContainText('55.00');
    await page.getByRole('button',{name:label('إرسال الطلب للموظف','Place order'),exact:true}).click();
    const retry=page.getByRole('button',{name:label('إعادة إرسال نفس الطلب بأمان','Retry the same order'),exact:true});
    await expect(retry).toBeVisible();
    await expect(page.getByText(label('وصل طلبك للموظف','Your order has reached our team'),{exact:true})).toHaveCount(0);
    expect(place).toHaveLength(1);
    expect(place[0]).toMatchObject({p_token:token,p_session:guestSession,p_table:null,p_items:[
      {product_id:product.id,name:product.name,quantity:1,price:27,notes:'',modifier_option_ids:['fixture-cream','fixture-large']},
      {product_id:product.id,name:product.name,quantity:1,price:28,notes:'',modifier_option_ids:['fixture-xl']}
    ]});
    expect((place[0].p_items as Array<Record<string,unknown>>).every(i=>!('modifiers_snapshot' in i))).toBe(true);
    await retry.click();await expect(page.getByText(label('وصل طلبك للموظف','Your order has reached our team'),{exact:true})).toBeVisible();
    await expect(root.locator('.customer-request-state')).toContainText(label('كبير','Large'));
    expect(place[1]).toEqual(place[0]);expect(writes).toEqual(['qr_guest_begin','qr_guest_place','qr_guest_place']);
  });
}
