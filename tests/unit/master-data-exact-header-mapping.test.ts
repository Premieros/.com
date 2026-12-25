import { describe, expect, it } from 'vitest';
import { ExcelService } from '@/features/import-export/excel-service';

const csv=(text:string):File=>({name:'fixture.csv',arrayBuffer:async()=>new TextEncoder().encode(text).buffer}) as File;
describe('strict master-data spreadsheet mapping',()=>{
 it('reserves the exact required price header before optional aliases',()=>{
  expect(ExcelService.detectAndMapColumns(['sku','name','price','category'],'products',true))
   .toEqual({sku:'sku',name:'name',price:'price',category:'category'});
  expect(ExcelService.detectAndMapColumns(['SKU','Product Name','Sale Price','Cost'],'products',true))
   .toEqual({sku:'SKU',name:'Product Name',price:'Sale Price',cost:'Cost'});
 });
 it('keeps original column indexes when a blank header column is empty',async()=>{
  const parsed=await ExcelService.readSpreadsheet(csv('sku,,name,price\nSAME,,Target Name,12'),true);
  const mapped=ExcelService.transformMappedRows(parsed.rawRows,ExcelService.detectAndMapColumns(parsed.headers,'products',true));
  expect(mapped).toHaveLength(1);
  expect(mapped[0]).toMatchObject({sku:'SAME',name:'Target Name'});
  expect(Number(mapped[0].price)).toBe(12);
 });
 it('rejects populated columns without valid headers and duplicate headers rather than shifting values',async()=>{
  await expect(ExcelService.readSpreadsheet(csv('sku,,price\nSAME,Unexpected,12'),true)).rejects.toThrow('MASTER_IMPORT_MISSING_HEADER');
  await expect(ExcelService.readSpreadsheet(csv('sku,name,Name,price\nSAME,First,Second,12'),true)).rejects.toThrow('MASTER_IMPORT_DUPLICATE_HEADER');
 });
});
