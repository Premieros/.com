import { describe, expect, it } from 'vitest';
import type { QrProduct } from '../../src/features/qr/service';
import { customerItemKey, customerModifierGroups, customerModifierQuote, customerModifierText } from '../../src/features/qr/customerModifiers';

const product: QrProduct={id:'product',name:'Fixture',price:20,modifier_groups:[
  {id:'size',name:'الحجم',name_en:'Size',min_selections:1,max_selections:1,options:[
    {id:'a',name:'كبير',name_en:'Large',price_delta:5},{id:'b',name:'أكبر',name_en:'XL',price_delta:8}]},
  {id:'extra',name:'إضافات',name_en:'Extras',min_selections:0,max_selections:1,options:[{id:'c',name:'كريمة',name_en:'Cream',price_delta:2}]}
]};

describe('customer modifier selection model',()=>{
  it('requires real groups, bounds options, derives quote without merging distinct variants',()=>{
    expect(customerModifierQuote(product,[]).valid).toBe(false);
    expect(customerModifierQuote(product,['a','b']).valid).toBe(false);
    expect(customerModifierQuote(product,['a','a']).valid).toBe(false);
    expect(customerModifierQuote(product,['a','foreign']).valid).toBe(false);
    const selected=customerModifierQuote(product,['c','a']);
    expect(selected).toMatchObject({valid:true,price:27,ids:['a','c']});
    expect(customerModifierQuote(product,['a','c'])).toEqual(selected);
    expect(customerModifierQuote(product,['b'])).toMatchObject({valid:true,price:28});
    expect(customerItemKey({product_id:product.id,modifier_option_ids:['c','a']})).toBe('product:a,c');
    expect(customerItemKey({product_id:product.id,modifier_option_ids:['b']})).toBe('product:b');
    expect(customerModifierText({modifiers_snapshot:selected.snapshot},true)).toBe('Size: Large · Extras: Cream');
    expect(customerModifierText({modifiers_snapshot:selected.snapshot},false)).toBe('الحجم: كبير · إضافات: كريمة');
  });
  it('preserves old no-option catalog and fails closed for malformed or unavailable groups',()=>{
    const legacy={id:product.id,name:product.name,price:20};
    expect(customerModifierGroups(legacy)).toEqual([]);
    expect(customerModifierQuote(legacy,[])).toMatchObject({valid:true,price:20});
    expect(customerModifierQuote(legacy,['a']).valid).toBe(false);
    expect(customerItemKey({product_id:legacy.id})).toBe('product');
    const unavailable={...product,modifier_groups:[{...product.modifier_groups![0],options:[]}]};
    expect(customerModifierGroups(unavailable)).toBeNull();
    expect(customerModifierQuote(unavailable,[]).valid).toBe(false);
  });
});
