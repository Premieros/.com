import { supabase } from '@/lib/supabase';
import { currentEmployeePreview, type EmployeePreviewRecord } from '@/lib/employeePreviewTransport';

export type EmployeeCandidate = { employee_id: string; full_name: string | null; role_name: string };
export type EmployeeProduct = { id: string; name: string; sku: string | null; barcode: string | null; sale_price: number; image_position_x:number; image_position_y:number; image_zoom:number; has_image:boolean };
export type EmployeeContext = {
  actor_id: string; employee_id: string; branch_id: string; preview_id: string;
  full_name: string | null; role: string; permissions: string[]; expires_at: string; catalog_allowed: boolean; stock_allowed:boolean;
};
type PreviewAction = 'list' | 'begin' | 'context' | 'catalog' | 'stock' | 'end';
type Reply = Partial<EmployeeContext> & {
  success?: boolean; mode?: string; error?: string; rows?: unknown[]; not_started?: boolean; replayed?: boolean;
};
/** Fixed RPC only. Never call ordinary catalog, employee, finance, Storage,
 * Realtime or authentication-as-employee routes from this adapter. */
export async function employeePreviewAction(action: PreviewAction, record: EmployeePreviewRecord, offset = 0): Promise<Reply> {
  const live = currentEmployeePreview();
  if (!live || live.actorId !== record.actorId || live.branchId !== record.branchId
      || live.requestId !== record.requestId || live.previewId !== record.previewId
      || live.employeeId !== record.employeeId) throw Error('PREVIEW_LOCAL_SCOPE_MISMATCH');
  const { data, error } = await supabase.rpc('premier_employee_preview', {
    p_action:action,p_branch_id:record.branchId,p_employee_id:record.employeeId ?? null,
    p_preview_id:record.previewId ?? null,p_request_id:record.requestId ?? null,p_offset:offset,
  });
  if (error || !data || typeof data !== 'object') throw Error('PREVIEW_CONNECTION_UNCONFIRMED');
  const reply=data as Reply;
  if (reply.success !== true) throw Error(reply.error || 'PREVIEW_ACCESS_DENIED');
  if (reply.mode !== 'read_only_permission_preview') throw Error('PREVIEW_PROTOCOL_MISMATCH');
  if (action !== 'end' && reply.branch_id !== record.branchId) throw Error('PREVIEW_PROTOCOL_MISMATCH');
  if (action === 'begin' || action === 'context') {
    if (reply.actor_id !== record.actorId || reply.employee_id !== record.employeeId
        || typeof reply.preview_id !== 'string'
        || (action === 'context' && reply.preview_id !== record.previewId)
        || !reply.expires_at || Number.isNaN(Date.parse(reply.expires_at))) throw Error('PREVIEW_PROTOCOL_MISMATCH');
  }
  return reply;
}
export function readEmployeeCandidates(reply: Reply): EmployeeCandidate[] {
  if (!Array.isArray(reply.rows) || reply.rows.length>20) throw Error('PREVIEW_PROTOCOL_MISMATCH');
  return reply.rows.map(value=>{
    const row=value as EmployeeCandidate;
    if (!row || typeof row.employee_id!=='string' || typeof row.role_name!=='string'
      || (row.full_name!==null && typeof row.full_name!=='string')) throw Error('PREVIEW_PROTOCOL_MISMATCH');
    return { employee_id:row.employee_id,full_name:row.full_name,role_name:row.role_name };
  });
}
export function readEmployeeContext(reply: Reply): EmployeeContext {
  if (!Array.isArray(reply.permissions) || reply.permissions.some(value=>typeof value!=='string')
    || typeof reply.catalog_allowed!=='boolean' || typeof reply.stock_allowed!=='boolean' || typeof reply.role!=='string'
    || (reply.full_name!==null && typeof reply.full_name!=='string')) throw Error('PREVIEW_PROTOCOL_MISMATCH');
  return {
    actor_id:reply.actor_id!,employee_id:reply.employee_id!,branch_id:reply.branch_id!,preview_id:reply.preview_id!,
    full_name:reply.full_name,role:reply.role,permissions:reply.permissions,
    expires_at:reply.expires_at!,catalog_allowed:reply.catalog_allowed,stock_allowed:reply.stock_allowed,
  };
}
export function readEmployeeCatalog(reply: Reply): EmployeeProduct[] {
  if (!Array.isArray(reply.rows) || reply.rows.length>20) throw Error('PREVIEW_PROTOCOL_MISMATCH');
  return reply.rows.map(value=>{
    const row=value as EmployeeProduct;
    if (!row || typeof row.id!=='string' || typeof row.name!=='string' || !Number.isFinite(Number(row.sale_price))) {
      throw Error('PREVIEW_PROTOCOL_MISMATCH');
    }
    return {id:row.id,name:row.name,sku:typeof row.sku==='string'?row.sku:null,
      barcode:typeof row.barcode==='string'?row.barcode:null,sale_price:Number(row.sale_price),
      image_position_x:Number(row.image_position_x),image_position_y:Number(row.image_position_y),
      image_zoom:Number(row.image_zoom),has_image:row.has_image===true};
  });
}

export type ImageResetAttempt={id:string;productId:string;x:number;y:number;zoom:number};
export async function resetEmployeeProductImage(record:EmployeePreviewRecord,attempt:ImageResetAttempt):Promise<void>{
  const live=currentEmployeePreview();
  if(!live?.previewId||live.previewId!==record.previewId||live.actorId!==record.actorId||live.branchId!==record.branchId) throw Error('PREVIEW_LOCAL_SCOPE_MISMATCH');
  const {data,error}=await supabase.rpc('premier_employee_preview_adjust_image',{
    p_preview_id:record.previewId,p_branch_id:record.branchId,p_request_id:attempt.id,p_product_id:attempt.productId,
    p_before_x:attempt.x,p_before_y:attempt.y,p_before_zoom:attempt.zoom,p_after_x:0,p_after_y:0,p_after_zoom:1,
  });
  if(error||!data||typeof data!=='object')throw Error('IMAGE_RESULT_UNCONFIRMED');
  if(data.success!==true)throw Error(data.error||'IMAGE_RESULT_UNCONFIRMED');
  if(data.product_id!==attempt.productId||data.request_id!==attempt.id||data.image_view?.x!==0||data.image_view?.y!==0||Number(data.image_view?.zoom)!==1)throw Error('IMAGE_RESULT_UNCONFIRMED');
}

export type EmployeeStock={item_id:string;item_type:'product'|'raw'|'manufactured';item_name:string;branch_id:string;warehouse_id:string;warehouse_name:string|null;quantity:number;unit_cost:number;sale_price:number;cost_source:string;current_stock_value:number};
export function readEmployeeStock(reply:Reply,branchId:string):EmployeeStock[]{
  if(!Array.isArray(reply.rows)||reply.rows.length>20)throw Error('PREVIEW_PROTOCOL_MISMATCH');
  return reply.rows.map(value=>{
    const r=value as EmployeeStock;
    if(!r||r.branch_id!==branchId||typeof r.item_id!=='string'||typeof r.item_name!=='string'||typeof r.warehouse_id!=='string'||!['product','raw','manufactured'].includes(r.item_type)||typeof r.cost_source!=='string'||![r.quantity,r.unit_cost,r.sale_price,r.current_stock_value].every(n=>n!==null&&Number.isFinite(Number(n))))throw Error('PREVIEW_PROTOCOL_MISMATCH');
    return {...r,quantity:Number(r.quantity),unit_cost:Number(r.unit_cost),sale_price:Number(r.sale_price),current_stock_value:Number(r.current_stock_value)};
  });
}
