export type ChequeSetupChoice = {id:string;branch_id:string;code:string;name:string};
export type ChequeSetupPage = {branch_id:string;party_account_id:string|null;holding_account_id:string|null;ready:boolean;locked:boolean;has_more:boolean;next_id:string|null;rows:ChequeSetupChoice[]};
export type ChequeSetupLoaders = {
  load:(branch:string,cursor:string|null)=>Promise<unknown>;
  configure:(branch:string,holding:string)=>Promise<unknown>;
};
const uuid=(x:unknown):x is string=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const nullableUuid=(x:unknown):x is string|null=>x===null||uuid(x);
const record=(x:unknown):Record<string,unknown>|null=>x&&typeof x==='object'&&!Array.isArray(x)?x as Record<string,unknown>:null;
export function parseChequeSetupPage(value:unknown,branch:string,cursor:string|null):ChequeSetupPage|null{
  const x=record(value);
  if(!x||!uuid(branch)||x.branch_id!==branch||!nullableUuid(cursor)||!nullableUuid(x.party_account_id)||!nullableUuid(x.holding_account_id)
    ||typeof x.ready!=='boolean'||typeof x.locked!=='boolean'||typeof x.has_more!=='boolean'||!nullableUuid(x.next_id)
    ||!Array.isArray(x.rows)||x.rows.length>20||(x.ready&&(!x.party_account_id||!x.holding_account_id||x.party_account_id===x.holding_account_id))
    ||(x.locked&&(x.rows.length||x.has_more)))return null;
  const rows:ChequeSetupChoice[]=[];let last=cursor;
  for(const v of x.rows){
    const row=record(v);
    if(!row||!uuid(row.id)||row.branch_id!==branch||row.id===x.party_account_id||(last!==null&&row.id<=last)
      ||typeof row.code!=='string'||!row.code.trim()||typeof row.name!=='string'||!row.name.trim())return null;
    rows.push({id:row.id,branch_id:branch,code:row.code,name:row.name});last=row.id;
  }
  if(x.has_more?(rows.length!==20||x.next_id!==last):x.next_id!==null)return null;
  return{branch_id:branch,party_account_id:x.party_account_id,holding_account_id:x.holding_account_id,ready:x.ready,locked:x.locked,has_more:x.has_more,next_id:x.next_id,rows};
}
export function validChequeSetupAck(value:unknown,branch:string,holding:string,party:string|null):boolean{
  const x=record(value);
  return !!x&&uuid(branch)&&uuid(holding)&&uuid(party)&&holding!==party&&x.configured===true&&x.branch_id===branch&&x.holding_account_id===holding&&x.party_account_id===party;
}


// Status visible to register roles; no native account identifiers in this RPC.
export type ChequePilotState={branch_id:string;enabled:boolean;configured:boolean};
export function parseChequePilotState(value:unknown,branch:string):ChequePilotState|null{
  const x=record(value);
  if(!uuid(branch)||!x||x.branch_id!==branch||typeof x.enabled!=='boolean'||typeof x.configured!=='boolean'
    ||Object.keys(x).length!==3)return null;
  return {branch_id:branch,enabled:x.enabled,configured:x.configured};
}
