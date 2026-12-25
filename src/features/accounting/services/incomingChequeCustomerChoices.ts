export type ChequeCustomerChoice = {id:string;branch_id:string;name:string};
export type ChequeCustomerPage = {branch_id:string;rows:ChequeCustomerChoice[];has_more:boolean;next_id:string|null};
export type ChequeCustomerLoader = (branch:string,afterId:string|null)=>Promise<unknown>;
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export function parseChequeCustomerPage(v:unknown,branch:string,afterId:string|null):ChequeCustomerPage|null {
  if(!uuid(branch)||(afterId!==null&&!uuid(afterId))||!obj(v)||v.branch_id!==branch||
    typeof v.has_more!=='boolean'||!Array.isArray(v.rows)||v.rows.length>20||
    (v.has_more&&v.rows.length!==20)||(!v.has_more&&v.next_id!==null))return null;
  const rows:ChequeCustomerChoice[]=[];let previous=afterId;
  for(const row of v.rows){
    if(!obj(row)||!uuid(row.id)||row.branch_id!==branch||(previous!==null&&row.id<=previous)||
       typeof row.name!=='string'||!row.name.trim())return null;
    rows.push({id:row.id,branch_id:branch,name:row.name});previous=row.id;
  }
  if(v.has_more&&v.next_id!==previous)return null;
  return {branch_id:branch,rows,has_more:v.has_more,next_id:v.has_more?previous:null};
}
