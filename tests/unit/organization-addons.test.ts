import {describe,it,expect} from 'vitest';
import {parseBranchAddons,parseOrgAddons} from '@/core/modules/organizationAddons';
const b='10000000-0000-4000-8000-000000000001',other='10000000-0000-4000-8000-000000000002',org='10000000-0000-4000-8000-000000000003';
const row={feature_key:'incoming_cheques',branch_id:b,admitted:true,enabled:false};
describe('organization add-ons',()=>{
 it('retains admission even when paused so historical reads remain',()=>{
   expect(parseBranchAddons({rows:[row]},[b],'incoming_cheques')).toEqual([row]);
 });
 it('rejects missing, duplicate, foreign and enabled-unadmitted rows',()=>{
   for(const rows of [[],[row,row],[{...row,branch_id:other}],[{...row,admitted:false,enabled:true}]])
     expect(()=>parseBranchAddons({rows},[b],'incoming_cheques')).toThrow();
 });
 it('can display a server-provided additional feature without a new UI toggle implementation',()=>{
   const extra={...row,feature_key:'another_feature',name_ar:'ميزة',name_en:'Feature',branch_name:'Test',active:true};
   expect(parseOrgAddons({organization_id:org,rows:[extra]},org)).toEqual([extra]);
   expect(()=>parseOrgAddons({organization_id:other,rows:[extra]},org)).toThrow();
 });
});
