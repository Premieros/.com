import {expect,it} from 'vitest';
import {indexCatalogDisplaySearch,searchIndexedCatalog} from '@/features/pos/utils/catalogDisplaySearch';
import {findPosBarcodeProduct} from '@/features/pos/utils/posBarcode';

const items=[
  {id:'sku',name:'Item',name_en:'Item',barcode:'777777',sku:'001234',category_id:'a'},
  {id:'long',name:'أرز بسمتي فاخر',name_en:'Premium basmati rice',barcode:'0001234',sku:'RICE-02',category_id:'a'},
  {id:'exact',name:'أَرُزّ بسمتى',name_en:'Basmati rice',barcode:'001234',sku:'RICE-01',category_id:'a'},
  {id:'other',name:'ارز بسمتي',name_en:'Basmati rice',barcode:'1234',sku:'RICE-03',category_id:'b'},
  {id:'water',name:'مياه',name_en:'Water',barcode:'12345',sku:'WATER',category_id:'a'},
];
const index=indexCatalogDisplaySearch(items);
const ids=(q:string,c='')=>searchIndexedCatalog(index,q,c).map(item=>item.id);

it('keeps source order for blank search and preserves the selected category',()=>{
 expect(ids('   ')).toEqual(items.map(i=>i.id));
 expect(ids('','b')).toEqual(['other']);
 expect(ids('أرز','b')).toEqual(['other']);
 expect(ids('مياه','b')).toEqual([]);
});
it('normalizes Arabic spelling/diacritics and ranks exact or multi-token names',()=>{
 expect(ids('ارز    بسمتي','a')).toEqual(['exact','long']);
 expect(ids('rice premium','a')).toEqual(['long']);
 expect(ids('rice فاخر','a')).toEqual(['long']);
 expect(ids('NO-SUCH-ITEM')).toEqual([]);
});
it('ranks exact barcode before SKU and preserves zeros and scanner identity',()=>{
 expect(ids('٠٠١٢٣٤','a')).toEqual(['exact','sku','long']);
 expect(ids('1234','a')).toEqual(['water','sku','long','exact']);
 expect(ids('rice-01','a')).toEqual(['exact']);
 expect(findPosBarcodeProduct(items,'٠٠١٢٣٤')).toMatchObject({kind:'found',product:{id:'exact'},field:'barcode'});
 expect(findPosBarcodeProduct(items,'1234')).toMatchObject({kind:'found',product:{id:'other'},field:'barcode'});
 expect(items[2].barcode).toBe('001234');
});
