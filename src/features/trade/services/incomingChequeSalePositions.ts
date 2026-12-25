export type SalePositionSource={id:string;branch_id:string;total:number;paid_amount:number;refunded_amount:number};
export type SaleChequePosition={id:string;branch_id:string;position_date:string;total:number;native_paid:number;refunded:number;instrument_paid:number;effective_paid:number;open_amount:number};
export type SaleChequePositionLoader=(branchId:string,saleIds:readonly string[])=>Promise<unknown>;
const uuid=(x:unknown):x is string=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const record=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x);
const cents=(x:unknown)=>typeof x==='string'&&/^\d{1,12}\.\d{2}$/.test(x)?Number(x.replace('.','')):null;
const sourceCents=(x:number)=>Number.isFinite(x)&&x>=0&&Number.isSafeInteger(Math.round(x*100))?Math.round(x*100):null;
const date=(x:unknown):x is string=>{
  if(typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(x))return false;
  const d=new Date(x+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===x;
};
export function parseSaleChequePositions(value:unknown,branch:string,sales:readonly SalePositionSource[]):SaleChequePosition[]|null{
  if(!uuid(branch)||sales.length<1||sales.length>20||!record(value)||value.branch_id!==branch||!date(value.position_date)||
    !Array.isArray(value.rows)||value.rows.length!==sales.length)return null;
  const requests=new Map(sales.map(s=>[s.id,s]));
  if(requests.size!==sales.length||sales.some(s=>!uuid(s.id)||s.branch_id!==branch))return null;
  const result:SaleChequePosition[]=[];
  let previous='';
  for(const row of value.rows){
    if(!record(row)||!uuid(row.id)||row.id<=previous||row.branch_id!==branch)return null;
    const s=requests.get(row.id);if(!s)return null;previous=row.id;
    const total=cents(row.total),native=cents(row.native_paid),refunded=cents(row.refunded),allocated=cents(row.instrument_paid),effective=cents(row.effective_paid),open=cents(row.open_amount);
    if(total===null||native===null||refunded===null||allocated===null||effective===null||open===null||
      total!==sourceCents(s.total)||native!==sourceCents(s.paid_amount)||refunded!==sourceCents(s.refunded_amount)||
      effective!==native+allocated||open!==Math.max(0,total-native-refunded-allocated)||
      (allocated>0&&allocated>Math.max(0,total-native-refunded)))return null;
    result.push({id:row.id,branch_id:branch,position_date:value.position_date,total:total/100,native_paid:native/100,
      refunded:refunded/100,instrument_paid:allocated/100,effective_paid:effective/100,open_amount:open/100});
  }
  return result;
}
export async function loadSaleChequePositions(load:SaleChequePositionLoader,sales:readonly SalePositionSource[],allowed:ReadonlySet<string>):Promise<Map<string,SaleChequePosition>>{
  const result=new Map<string,SaleChequePosition>(),groups=new Map<string,SalePositionSource[]>();
  for(const s of sales){
    if(!allowed.has(s.branch_id))throw Error('SALE_POSITION_SCOPE_CHANGED');
    const rows=groups.get(s.branch_id)??[];if(rows.some(r=>r.id===s.id))continue;rows.push(s);groups.set(s.branch_id,rows);
  }
  for(const [branch,rows] of groups){
    for(let i=0;i<rows.length;i+=20){
      const batch=rows.slice(i,i+20);
      const parsed=parseSaleChequePositions(await load(branch,batch.map(s=>s.id)),branch,batch);
      if(!parsed)throw Error('SALE_POSITION_UNVERIFIED');
      for(const p of parsed)result.set(p.id,p);
    }
  }
  return result;
}
