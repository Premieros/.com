import { supabase } from '@/api';
import type { Permission } from '@/lib/permissionDefs';
import type { CollisionPolicy, ImportExportEntity, ImportProgress, ImportResult, ValidationError, ValidationSummary } from './types';
import { ValidationEngine, type ValidationContext } from './validation-engine';

export const MASTER_DATA_ENTITIES = ['products', 'categories', 'suppliers', 'customers'] as const;
export type MasterDataEntity = typeof MASTER_DATA_ENTITIES[number];
export function isMasterDataEntity(entity: ImportExportEntity): entity is MasterDataEntity {
  return (MASTER_DATA_ENTITIES as readonly string[]).includes(entity);
}

const managementPermission = {
  categories: 'categories.manage', suppliers: 'suppliers.manage', customers: 'customers.manage',
} as const;
export function canImportMasterData(entity: MasterDataEntity, can: (permission: Permission) => boolean): boolean {
  if (!can('settings.manage')) return false;
  return entity === 'products'
    ? can('products.view') && can('products.import') && (can('products.create') || can('products.edit'))
    : can(managementPermission[entity]);
}

type RecordRow = {
  id: string; branch_id: string; name: string; name_en?: string | null; description?: string | null;
  sku?: string | null; barcode?: string | null; category_id?: string | null; phone?: string | null;
  tax_number?: string | null; customer_type?: string; employee_user_id?: string | null;
  product_units?: Array<{unit_name: string; is_base: boolean}>;
};
type WarehouseRow = { id: string; name: string; branch_id: string };
type PermissionMap = Record<string, boolean>;
export type MasterDataScope = {
  actorId: string; branchId: string; branchName: string; entity: MasterDataEntity;
  rows: RecordRow[]; categories: RecordRow[]; warehouses: WarehouseRow[]; permissions: PermissionMap;
  validation: ValidationContext;
};

const stringValue = (value: unknown): string => String(value ?? '').trim();
const nullable = (value: unknown): string | null => stringValue(value) || null;
const key = (value: unknown): string => stringValue(value).toLocaleLowerCase('en-US');
const same = (a: unknown, b: unknown): boolean => !!key(a) && key(a) === key(b);
const present = (value: unknown): boolean => value != null && stringValue(value) !== '';
const activeValue = (value: unknown): boolean => !['false','0','no','inactive','لا','غير نشط'].includes(key(value));
const categoryCode = (row: RecordRow): string => row.description?.startsWith('كود: ') ? row.description.slice(5) : '';
const confirmed = (row: {id?: string; branch_id?: string} | null, branchId: string, expectedId?: string): string => {
  if (!row?.id || row.branch_id !== branchId || (expectedId && row.id !== expectedId)) {
    throw new Error('MASTER_IMPORT_WRITE_UNCONFIRMED');
  }
  return row.id;
};

async function checkPermission(permission: Permission): Promise<boolean> {
  const { data, error } = await supabase.rpc('can_permission', {p_permission: permission});
  if (error) throw Error('MASTER_IMPORT_PERMISSION_CHECK_FAILED');
  return data === true;
}

async function authorize(entity: MasterDataEntity, branchId: string, actorId: string, action?: 'create' | 'update') {
  if (!branchId || !actorId) throw Error('MASTER_IMPORT_BRANCH_REQUIRED');
  const {data: auth, error: authError} = await supabase.auth.getUser();
  if (authError || auth.user?.id !== actorId) throw Error('MASTER_IMPORT_SESSION_CHANGED');
  const {data: allowed, error: scopeError} = await supabase.rpc('user_may_access_branch', {p_branch_id: branchId});
  if (scopeError || allowed !== true) throw Error('MASTER_IMPORT_BRANCH_DENIED');
  // Positive proof of a current, active visible row; no fallback to primary or all branches.
  const {data: branch, error: branchError} = await supabase.from('branches').select('id,name')
    .eq('id', branchId).eq('is_active', true).maybeSingle();
  if (branchError || branch?.id !== branchId) throw Error('MASTER_IMPORT_BRANCH_DENIED');
  const checks: Permission[] = entity === 'products'
    ? ['settings.manage','products.view','products.import','products.create','products.edit']
    : ['settings.manage', managementPermission[entity]];
  const permissions: PermissionMap = Object.fromEntries(await Promise.all(checks.map(async p => [p, await checkPermission(p)])));
  if (!canImportMasterData(entity,p=>permissions[p]===true)) throw Error('MASTER_IMPORT_PERMISSION_DENIED');
  if (action && entity==='products' && !permissions[action==='create'?'products.create':'products.edit']) {
    throw Error('MASTER_IMPORT_PERMISSION_DENIED');
  }
  return { branchName: branch.name, permissions };
}

async function readRows(entity: MasterDataEntity | 'warehouses', branchId: string): Promise<RecordRow[]> {
  const fields = entity === 'products'
    ? 'id,branch_id,name,sku,barcode,category_id,product_units(unit_name,is_base)'
    : entity === 'categories' ? 'id,branch_id,name,name_en,description'
    : entity === 'suppliers' ? 'id,branch_id,name,phone,tax_number'
    : entity === 'customers' ? 'id,branch_id,name,phone,tax_number,customer_type,employee_user_id'
    : 'id,branch_id,name';
  const all: RecordRow[] = [];
  // Don't mistake the API's row limit for the end of the catalog.
  const pageSize = 250;
  for(let offset=0;offset<50000;offset+=pageSize){
    let query = supabase.from(entity).select(fields).eq('branch_id',branchId);
    if (entity==='customers') query = query.eq('customer_type','customer').is('employee_user_id',null);
    const {data,error}=await query.order('id').range(offset,offset+pageSize-1);
    if(error)throw Error('MASTER_IMPORT_CATALOG_READ_FAILED');
    const rows=(data??[]) as unknown as RecordRow[];
    if(rows.some(row=>row.branch_id!==branchId))throw Error('MASTER_IMPORT_BRANCH_DENIED');
    all.push(...rows);
    if(rows.length<pageSize)return all;
  }
  throw Error('MASTER_IMPORT_CATALOG_LIMIT');
}

export async function loadMasterDataScope(entity: MasterDataEntity, branchId: string, actorId: string): Promise<MasterDataScope> {
  const {branchName,permissions}=await authorize(entity,branchId,actorId);
  const [rows,categories,warehouses]=await Promise.all([
    readRows(entity,branchId), entity==='products'?readRows('categories',branchId):Promise.resolve([]),readRows('warehouses',branchId),
  ]);
  // Recheck access after the bounded catalog reads; do not treat a revoked scope
  // returning no rows as an empty catalog.
  await authorize(entity,branchId,actorId);
  const validation: ValidationContext = {
    existingProducts: entity==='products'?rows.map(row=>({id:row.id,sku:row.sku||'',name:row.name,barcode:row.barcode,category_id:row.category_id})):[],
    existingCategories: (entity==='categories'?rows:categories).map(row=>({id:row.id,name:row.name,code:categoryCode(row)})),
    existingComponents:[],
    existingSuppliers:entity==='suppliers'?rows.map(row=>({id:row.id,name:row.name,phone:row.phone||undefined})):[],
    existingCustomers:entity==='customers'?rows.map(row=>({id:row.id,name:row.name,phone:row.phone||undefined})):[],
    existingWarehouses:warehouses,existingBranches:[{id:branchId,name:branchName}],existingUsers:[],
    userBranchId:branchId,isSuperAdmin:false,allowedBranchIds:[branchId],allowedWarehouseIds:warehouses.map(row=>row.id),
  };
  return {actorId,branchId,branchName,entity,rows,categories,warehouses,permissions,validation};
}

type Plan = { existing?:RecordRow; categoryId?:string; error?:string };
function planRow(scope: MasterDataScope, row: Record<string,unknown>): Plan {
  const {entity,rows}=scope;
  const name=stringValue(row.name),code=stringValue(row.code);
  if (!name) return {error:'MASTER_IMPORT_NAME_REQUIRED'};
  if (entity==='products') {
    if (present(row.tax_rate)) return {error:'MASTER_IMPORT_UNSUPPORTED_TAX_RATE'};
    if (!stringValue(row.sku)) return {error:'MASTER_IMPORT_SKU_REQUIRED'};
    if(!Number.isFinite(Number(row.price))||Number(row.price)<0||(present(row.cost)&&(!Number.isFinite(Number(row.cost))||Number(row.cost)<0)))return {error:'MASTER_IMPORT_INVALID_PRICE'};
  } else {
    if (present(row.is_active) && !activeValue(row.is_active)) return {error:'MASTER_IMPORT_UNSUPPORTED_STATUS'};
    if (entity==='categories' && present(row.parent_code)) return {error:'MASTER_IMPORT_UNSUPPORTED_PARENT'};
    if (entity==='suppliers' && (code || present(row.contact_person))) return {error:'MASTER_IMPORT_UNSUPPORTED_SUPPLIER_FIELDS'};
    if (entity==='customers' && (code || (present(row.credit_limit) && Number(row.credit_limit)!==0))) return {error:'MASTER_IMPORT_UNSUPPORTED_CUSTOMER_FIELDS'};
  }
  const matches=rows.filter(existing=>{
    if(entity==='products')return same(row.sku,existing.sku)||same(row.barcode,existing.barcode);
    if(entity==='categories')return same(name,existing.name)||same(code,categoryCode(existing));
    return same(name,existing.name)||same(row.phone,existing.phone)||same(row.tax_number,existing.tax_number);
  });
  if(matches.length>1)return {error:'MASTER_IMPORT_AMBIGUOUS_MATCH'};
  const existing=matches[0];
  if((entity==='customers'||entity==='suppliers')&&existing&&
    !same(row.phone,existing.phone)&&!same(row.tax_number,existing.tax_number)&&
    ((present(row.phone)&&present(existing.phone))||(present(row.tax_number)&&present(existing.tax_number)))){
    return {error:'MASTER_IMPORT_IDENTIFIER_CONFLICT'};
  }
  if(entity==='categories'&&existing&&code&&existing.description&&!categoryCode(existing))return {error:'MASTER_IMPORT_CATEGORY_DESCRIPTION_CONFLICT'};
  if(entity==='products' && existing && !same(row.sku,existing.sku))return {error:'MASTER_IMPORT_SKU_BARCODE_CONFLICT'};
  if(entity==='products' && existing && present(row.unit)){
    const units=existing.product_units?.filter(unit=>unit.is_base)||[];
    if(units.length!==1 || !same(row.unit,units[0].unit_name))return {error:'MASTER_IMPORT_UNIT_CHANGE_UNSUPPORTED'};
  }
  if(entity==='products' && existing && !scope.permissions['products.edit'])return {error:'MASTER_IMPORT_PERMISSION_DENIED'};
  if(entity==='products' && !existing && !scope.permissions['products.create'])return {error:'MASTER_IMPORT_PERMISSION_DENIED'};
  let categoryId: string|undefined;
  if(entity==='products' && present(row.category)){
    const categories=scope.categories.filter(c=>same(row.category,c.id)||same(row.category,c.name)||same(row.category,c.name_en)||same(row.category,categoryCode(c)));
    // No implicit category creation in a separate transaction, and never a sibling category.
    if(categories.length!==1)return {error:categories.length?'MASTER_IMPORT_AMBIGUOUS_CATEGORY':'MASTER_IMPORT_CATEGORY_REQUIRED_FIRST'};
    categoryId=categories[0].id;
  }
  return {existing,categoryId};
}
const messages:Record<string,[string,string]> = {
  MASTER_IMPORT_BRANCH_REQUIRED:['اختر فرع الاستيراد أولاً','Select the import branch first'],
  MASTER_IMPORT_BRANCH_DENIED:['الفرع غير متاح أو تم سحب صلاحية الوصول إليه','Branch inaccessible or access was revoked'],
  MASTER_IMPORT_SESSION_CHANGED:['تغيرت جلسة المستخدم. أعد فتح الاستيراد','User session changed; reopen the import'],
  MASTER_IMPORT_PERMISSION_DENIED:['لا تملك صلاحية استيراد أو تعديل هذه البيانات','You do not have permission to import or edit these records'],
  MASTER_IMPORT_PERMISSION_CHECK_FAILED:['تعذر التحقق من الصلاحيات','Could not verify permissions'],
  MASTER_IMPORT_CATALOG_READ_FAILED:['تعذر تحميل دليل الفرع. لم يبدأ الاستيراد','Could not load branch catalog; import did not start'],
  MASTER_IMPORT_CATALOG_LIMIT:['دليل الفرع كبير جداً للتحقق الآمن','Branch catalog exceeds safe verification limit'],
  MASTER_IMPORT_WRITE_UNCONFIRMED:['لم يتم تأكيد حفظ السجل في الفرع. راجع السجل قبل إعادة المحاولة','Write was not confirmed in this branch; review the record before retrying'],
  MASTER_IMPORT_DUPLICATE_HEADER:['توجد أسماء أعمدة مكررة في الملف؛ استخدم عناوين فريدة','The file contains duplicate column headers; use unique names'],
  MASTER_IMPORT_MISSING_HEADER:['يوجد عمود بيانات بدون عنوان صالح؛ أضف عنواناً قبل الاستيراد','A populated column has no valid header; add a header before importing'],
  MASTER_IMPORT_NAME_REQUIRED:['الاسم مطلوب','Name is required'],
  MASTER_IMPORT_INVALID_PRICE:['تحقق من سعر البيع والتكلفة؛ يجب أن يكونا رقمين غير سالبين','Sale price and cost must be finite non-negative numbers'],
  MASTER_IMPORT_SKU_REQUIRED:['كود المنتج مطلوب','Product SKU is required'],
  MASTER_IMPORT_SKU_BARCODE_CONFLICT:['الباركود يخص منتجاً بكود مختلف','Barcode belongs to a different SKU'],
  MASTER_IMPORT_IDENTIFIER_CONFLICT:['الاسم موجود لكن بيانات التعريف مختلفة؛ راجع الهوية قبل التعديل','Name exists with different identifiers; verify the record before updating'],
  MASTER_IMPORT_CATEGORY_DESCRIPTION_CONFLICT:['للفئة وصف قائم؛ لا يتم استبداله بالكود من الاستيراد','The category already has a description; import will not overwrite it with a code'],
  MASTER_IMPORT_STALE_PREVIEW:['تغيرت بيانات التطابق منذ المعاينة؛ أعد الفحص قبل الاستيراد','Matching data changed since preview; validate again before importing'],
  MASTER_IMPORT_AMBIGUOUS_MATCH:['توجد سجلات متشابهة داخل هذا الفرع. استخدم بيانات تمييز واضحة','Multiple records match in this branch; resolve the ambiguity'],
  MASTER_IMPORT_AMBIGUOUS_CATEGORY:['توجد أكثر من فئة مطابقة داخل الفرع','More than one category matches in the branch'],
  MASTER_IMPORT_CATEGORY_REQUIRED_FIRST:['استورد الفئة إلى نفس الفرع أولاً','Import the category into this branch first'],
  MASTER_IMPORT_UNIT_CHANGE_UNSUPPORTED:['تغيير الوحدة الأساسية لمنتج قائم من شاشة المنتج فقط','Change an existing base unit in the product screen'],
  MASTER_IMPORT_UNSUPPORTED_TAX_RATE:['نسبة الضريبة من إعدادات النظام؛ اترك هذا العمود فارغاً','Tax rate is controlled by system settings; leave this column blank'],
  MASTER_IMPORT_UNSUPPORTED_STATUS:['هذا الدليل لا يحتوي حالة تعطيل؛ اترك العمود فارغاً أو نعم','This directory has no inactive status; leave blank or Yes'],
  MASTER_IMPORT_UNSUPPORTED_PARENT:['لا توجد فئات متداخلة هنا؛ اترك الفئة الأم فارغة','This catalog has no parent category; leave it blank'],
  MASTER_IMPORT_UNSUPPORTED_SUPPLIER_FIELDS:['الدليل لا يدعم كود المورد أو المسؤول؛ اتركهما فارغين','Supplier code/contact person are unsupported; leave them blank'],
  MASTER_IMPORT_UNSUPPORTED_CUSTOMER_FIELDS:['الدليل لا يدعم كود العميل أو حد الائتمان؛ اتركهما فارغين','Customer code/credit limit are unsupported; leave them blank'],
};
export function masterDataImportMessage(error:unknown,isAr:boolean):string {
  const code=error instanceof Error?error.message:String(error);
  const pair=messages[code];
  return pair?pair[isAr?0:1]:(isAr?'تعذر تأكيد العملية. راجع سجل الفرع قبل المحاولة مرة أخرى.':'Operation could not be confirmed. Review branch records before retrying.');
}
function rowError(rowNumber:number,code:string,value:unknown):ValidationError {
  return {rowNumber,column:'branch',value,message:masterDataImportMessage(Error(code),true),messageEn:masterDataImportMessage(Error(code),false),remedy:'راجع بيانات الفرع والصلاحيات.',remedyEn:'Review branch data and permissions.',severity:'error'};
}

export function validateScopedMasterData(scope:MasterDataScope,rows:Record<string,unknown>[]):ValidationSummary {
  const summary=ValidationEngine.validate(scope.entity,rows,scope.validation);
  const errors=[...summary.errors];
  const seen=new Set<string>();
  rows.forEach((row,index)=>{
    const p=planRow(scope,row);if(p.error)errors.push(rowError(index+2,p.error,row.name));
    const identifiers=scope.entity==='products'?[['sku',row.sku],['barcode',row.barcode]]:
      scope.entity==='categories'?[['name',row.name],['code',row.code]]:[['name',row.name],['phone',row.phone],['tax',row.tax_number]];
    for(const [kind,value] of identifiers){
      if(!present(value))continue;
      const identity=kind+':'+key(value);
      if(seen.has(identity))errors.push(rowError(index+2,'MASTER_IMPORT_AMBIGUOUS_MATCH',row.name));
      seen.add(identity);
    }
  });
  const invalid=new Set(errors.map(e=>e.rowNumber-2));
  const validRowIndices=rows.map((_,i)=>i).filter(i=>!invalid.has(i));
  const invalidRowIndices=rows.map((_,i)=>i).filter(i=>invalid.has(i));
  return {...summary,errors,validRows:validRowIndices.length,errorRows:invalidRowIndices.length,validRowIndices,invalidRowIndices,canProceed:validRowIndices.length>0};
}

async function writeRow(scope:MasterDataScope,row:Record<string,unknown>,plan:Plan):Promise<RecordRow>{
  const {entity,branchId,actorId}=scope;
  const existing=plan.existing;
  await authorize(entity,branchId,actorId,existing?'update':'create');
  const name=stringValue(row.name);
  let patch: Record<string,unknown>={name};
  if(entity==='products'){
    const cost=Number(row.cost||0), price=Number(row.price||0), unit=stringValue(row.unit)||'قطعة';
    patch={name,name_en:nullable(row.name_en)||undefined,barcode:nullable(row.barcode)||undefined,category_id:plan.categoryId,
      cost_price:present(row.cost)||!existing?cost:undefined,sale_price:price,wholesale_price:price,is_active:present(row.is_active)?activeValue(row.is_active):existing?undefined:true};
    if(!existing){
      const {data,error}=await supabase.rpc('create_product',{
        p_name:name,p_branch_id:branchId,p_name_en:nullable(row.name_en),p_barcode:nullable(row.barcode),p_sku:stringValue(row.sku),
        p_category_id:plan.categoryId||null,p_cost_price:cost,p_sale_price:price,p_wholesale_price:price,p_product_type:'ready',
        p_is_active:patch.is_active as boolean,p_units:[{unit_name:unit,unit_name_en:unit,conversion_factor:1,sale_price:price,cost_price:cost,is_base:true}],
      });
      if(error)throw Error('MASTER_IMPORT_WRITE_UNCONFIRMED');
      const result=data as {success?:boolean;product_id?:string;branch_id?:string}|null;
      if(result?.success!==true)throw Error('MASTER_IMPORT_WRITE_UNCONFIRMED');
      const id=confirmed({id:result.product_id,branch_id:result.branch_id},branchId);
      return {id,branch_id:branchId,name,sku:stringValue(row.sku),barcode:nullable(row.barcode),category_id:plan.categoryId,product_units:[{unit_name:unit,is_base:true}]};
    }
  } else if(entity==='categories'){
    patch={name,name_en:nullable(row.name_en),...(present(row.code)?{description:'كود: '+stringValue(row.code)}:{})};
  } else {
    patch={name,...(present(row.phone)?{phone:nullable(row.phone)}:{}),...(present(row.email)?{email:nullable(row.email)}:{}),...(present(row.tax_number)?{tax_number:nullable(row.tax_number)}:{}),...(entity==='suppliers'&&present(row.address)?{address:nullable(row.address)}:{})};
  }
  let id:string;
  if(existing){
    let update=supabase.from(entity).update(patch).eq('id',existing.id).eq('branch_id',branchId);
    if(entity==='customers')update=update.eq('customer_type','customer').is('employee_user_id',null);
    const {data,error}=await update.select('id,branch_id').maybeSingle();
    if(error)throw Error('MASTER_IMPORT_WRITE_UNCONFIRMED');
    id=confirmed(data,branchId,existing.id);
  }else{
    const {data,error}=await supabase.from(entity).insert({...patch,branch_id:branchId,...(entity==='customers'?{customer_type:'customer'}:{})})
      .select('id,branch_id').single();
    if(error)throw Error('MASTER_IMPORT_WRITE_UNCONFIRMED');
    id=confirmed(data,branchId);
  }
  return {...existing,...patch,id,branch_id:branchId,name} as RecordRow;
}

/** Applies only safe master data. No purchases/stock/expenses/users are accepted. */
export async function executeScopedMasterData(entity:MasterDataEntity,branchId:string,actorId:string,rows:Record<string,unknown>[],policy:CollisionPolicy,preview:MasterDataScope,previewSummary:ValidationSummary,onProgress?:(progress:ImportProgress)=>void):Promise<ImportResult> {
  if(!isMasterDataEntity(entity))throw Error('MASTER_IMPORT_PERMISSION_DENIED');
  const started=Date.now();
  if(preview.entity!==entity||preview.branchId!==branchId||preview.actorId!==actorId)throw Error('MASTER_IMPORT_STALE_PREVIEW');
  const scope=await loadMasterDataScope(entity,branchId,actorId);
  const summary=validateScopedMasterData(scope,rows);
  const invalid=new Set([...(summary.invalidRowIndices||[]),...(previewSummary.invalidRowIndices||[])]);
  const errors=[...summary.errors];
  rows.forEach((row,index)=>{
    if(invalid.has(index)){
      if(!summary.invalidRowIndices?.includes(index))errors.push(rowError(index+2,'MASTER_IMPORT_STALE_PREVIEW',row.name));
      return;
    }
    const before=planRow(preview,row),after=planRow(scope,row);
    if(before.existing?.id!==after.existing?.id||before.categoryId!==after.categoryId){
      invalid.add(index);errors.push(rowError(index+2,'MASTER_IMPORT_STALE_PREVIEW',row.name));
    }
  });
  let insertedCount=0,updatedCount=0,skippedCount=0,errorCount=0,auditWarnings=0;
  for(let index=0;index<rows.length;index++){
    const row=rows[index];
    if(invalid.has(index)){skippedCount++;errorCount++;continue;}
    const plan=planRow(scope,row);
    try{
      if(plan.error)throw Error(plan.error);
      if(plan.existing && (policy==='add_only'||policy==='skip_existing')){skippedCount++;continue;}
      if(plan.existing && policy==='stop_on_error')throw Error('MASTER_IMPORT_AMBIGUOUS_MATCH');
      const result=await writeRow(scope,row,plan);
      if(plan.existing){scope.rows=scope.rows.map(current=>current.id===result.id?result:current);updatedCount++;}
      else{scope.rows.push(result);insertedCount++;}
      // Record the actual selected branch, not an implied primary branch;
      // a failed audit write must not convert a confirmed record into a retry.
      try {
        const {error:auditError}=await supabase.from('audit_log').insert({
          user_id:actorId,branch_id:branchId,action:'import',entity,entity_id:result.id,
          details:{branch_id:branchId,operation:plan.existing?'update':'create'},
        });
        if(auditError)auditWarnings++;
      }catch{auditWarnings++;}
    }catch(error){
      errorCount++;errors.push(rowError(index+2,error instanceof Error?error.message:String(error),row.name));
      // An unconfirmed write, revoked permission or session change must stop the
      // remainder of the batch; do not blindly repeat or continue on uncertain state.
      // Unknown transport exceptions may have occurred after commit as well.
      // Stop any unexpected execution failure rather than continue or replay.
      skippedCount+=rows.length-index-1;break;
    }finally{
      onProgress?.({current:index+1,total:rows.length,percentage:rows.length?(index+1)/rows.length*100:100,currentStep:'Master data',insertedCount,updatedCount,skippedCount,errorCount});
    }
  }
  return {totalRows:rows.length,successCount:insertedCount+updatedCount,errorCount,warningCount:summary.warningRows+auditWarnings,insertedCount,updatedCount,skippedCount,errors,timeTakenMs:Date.now()-started,entity,fileName:'import_batch'};
}
