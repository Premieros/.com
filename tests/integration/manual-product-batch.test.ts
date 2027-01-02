import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {describe,expect,it} from 'vitest';
const url=process.env.SUPABASE_DB_URL;
const disposable=Boolean(url&&['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname));
(disposable?describe:describe.skip)('manual product batch on disposable canonical PostgreSQL',()=>{
 it('preserves branch/category/permission, manual and generated codes, atomic rejection, canonical audit and exact retry',async()=>{
  const db=new Client({connectionString:url});await db.connect();const q=(s:string,p:unknown[]=[])=>db.query(s,p);
  const [org,orgB,branch,other,actor,blocked,cat,cat2,foreign,op,otherOp,admin]=Array.from({length:12},()=>randomUUID());
  const role='ci_manual_'+actor.slice(0,8),denyRole='ci_manual_'+blocked.slice(0,8);
  const auth=async(id:string)=>{await q('RESET ROLE');await q("SELECT set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[id,JSON.stringify({sub:id,role:'authenticated'})]);await q('SET LOCAL ROLE authenticated');};
  const reject=async(fn:()=>Promise<unknown>,reason:RegExp)=>{await q('SAVEPOINT reject_manual_batch');await expect(fn()).rejects.toThrow(reason);await q('ROLLBACK TO SAVEPOINT reject_manual_batch');await q('RELEASE SAVEPOINT reject_manual_batch');};
  await q('BEGIN');try{
   expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
   await q("INSERT INTO public.organizations(id,name,slug,is_active) VALUES($1,'CI manual',$3,true),($2,'CI foreign',$4,true)",[org,orgB,'ci-manual-'+org,'ci-foreign-'+orgB]);
   await q("INSERT INTO public.branches(id,name,is_active,organization_id) VALUES($1,'CI batch',true,$2),($3,'CI foreign',true,$4)",[branch,org,other,orgB]);
   await q("SELECT set_config('app.register_branch','on',true)");
   for(const [id,r,permissions] of [[actor,role,['products.view','products.create','products.import']],[blocked,denyRole,['products.view','products.create']]] as const){
    await q("INSERT INTO public.roles(role,name_ar,name_en,permissions,scope,is_active) VALUES($1,'CI Batch','CI Batch',$2::jsonb,'global',true)",[r,JSON.stringify(permissions)]);
    const email=id+'@ci.invalid';await q('INSERT INTO auth.users(id,email) VALUES($1,$2)',[id,email]);
    await q("INSERT INTO public.users(id,email,full_name,username,role,branch_id,is_active) VALUES($1,$2,'CI batch',$3,$4,$5,true)",[id,email,'ci-'+id.slice(0,10),r,branch]);
   }
   await q('INSERT INTO auth.users(id,email) VALUES($1,$2)',[admin,admin+'@ci.invalid']);
   await q("INSERT INTO public.users(id,email,full_name,username,role,is_active) VALUES($1,$2,'CI admin',$3,'super_admin',true)",[admin,admin+'@ci.invalid','ci-'+admin.slice(0,10)]);
   await q("SELECT set_config('app.register_branch','off',true)");
   await q("INSERT INTO public.categories(id,branch_id,name) VALUES($1,$4,'CI Category 1'),($2,$4,'CI Category 2'),($3,$5,'CI Foreign')",[cat,cat2,foreign,branch,other]);
   const old=(await q("INSERT INTO public.products(branch_id,barcode,sku,name,category_id) VALUES($1,'٩٠٠٠٠١','900002','Original',$2) RETURNING id",[branch,cat])).rows[0].id;
   await q("INSERT INTO public.product_units(product_id,unit_name,unit_name_en,barcode,is_base) VALUES($1,'قطعة','piece','900003',true)",[old]);
   await q("INSERT INTO public.products(branch_id,barcode,name,category_id) VALUES($1,'000123','Foreign product',$2)",[other,foreign]);
   const rows=[{name:'CI Water',price:5.7,category_id:cat,barcode:'000123'},{name:'CI Milk',price:12.5,category_id:cat2,barcode:null}];
   const run=(items:unknown[]=rows,request=op,target=branch)=>q('SELECT public.create_manual_product_batch($1,$2,$3::jsonb) result',[target,request,JSON.stringify(items)]).then(r=>r.rows[0].result);
   await auth(blocked);await reject(()=>run(),/MANUAL_BATCH_NOT_AUTHORIZED/);await auth(actor);await reject(()=>run(rows,op,other),/MANUAL_BATCH_NOT_AUTHORIZED/);
   expect(await run()).toMatchObject({success:false,error:'BARCODE_GUARD_REQUIRED'});
   await auth(admin);expect((await q("SELECT public.enable_pos_barcode_guard($1,$1,'ENABLE_POS_BARCODE_GUARD') result",[branch])).rows[0].result).toMatchObject({success:true});await auth(actor);
   for(const [change,error] of [[{category_id:''},'CATEGORY_REQUIRED'],[{category_id:foreign},'INVALID_CATEGORY'],[{barcode:'000123'},'DUPLICATE_BARCODE'],[{barcode:'900001'},'DUPLICATE_BARCODE'],[{barcode:'900002'},'DUPLICATE_BARCODE'],[{barcode:'900003'},'DUPLICATE_BARCODE'],[{price:1.234},'INVALID_PRICE']] as const){
    expect(await run([rows[0],{...rows[1],...change}])).toMatchObject({success:false,error,row:2});
   }
   const result=await run();expect(result.success).toBe(true);expect(result.rows[0].barcode).toBe('000123');expect(result.rows[1].barcode).toMatch(/^\d{13}$/);expect(await run()).toEqual(result);
   expect(await run([{...rows[0],name:'Changed'},rows[1]])).toMatchObject({success:false,error:'REQUEST_CHANGED'});
   expect(await run(rows,otherOp)).toMatchObject({success:false,error:'DUPLICATE_BARCODE',row:1});
   await q('RESET ROLE');await q('UPDATE private.pos_barcode_branch_opt_in SET enabled=false WHERE branch_id=$1',[branch]);await auth(actor);expect(await run()).toEqual(result);expect(await run(rows,otherOp)).toMatchObject({success:false,error:'BARCODE_GUARD_REQUIRED'});
   await q('RESET ROLE');
   const ids=result.rows.map((r:{product_id:string})=>r.product_id);const found=(await q("SELECT p.name,p.barcode,p.sale_price::float8 price,p.cost_price::float8 cost,p.category_id,u.unit_name,u.is_base FROM public.products p JOIN public.product_units u ON p.id=u.product_id WHERE p.id=ANY($1::uuid[]) ORDER BY p.name",[ids])).rows;
   expect(found).toEqual([{name:'CI Milk',barcode:result.rows[1].barcode,price:12.5,cost:0,category_id:cat2,unit_name:'قطعة',is_base:true},{name:'CI Water',barcode:'000123',price:5.7,cost:0,category_id:cat,unit_name:'قطعة',is_base:true}]);
   expect((await q("SELECT count(*)::int n FROM public.audit_log WHERE action='PRODUCT_CREATED' AND entity_id=ANY($1::uuid[])",[ids])).rows[0].n).toBe(2);
   expect((await q('SELECT count(*)::int n FROM public.inventory_ledger WHERE product_id=ANY($1::uuid[])',[ids])).rows[0].n).toBe(0);
  }finally{await q('ROLLBACK');await db.end();}
 },120000);
 it('serializes the shared import lock on one branch while another branch remains available',async()=>{
  const a=new Client({connectionString:url}),b=new Client({connectionString:url});await a.connect();await b.connect();
  const branch=randomUUID(),other=randomUUID();
  try{
   expect((await a.query('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
   const definitions=(await a.query("SELECT pg_get_functiondef(x::regprocedure) body FROM unnest(ARRAY['private.create_manual_product_batch(uuid,uuid,jsonb)','public.create_barcode_product_batch(uuid,uuid,jsonb)','public.create_catalog_image_product_batch(uuid,uuid,jsonb)']) s(x)")).rows;
   expect(definitions).toHaveLength(3);const body=definitions[0].body;expect(body).toContain('private.pos_barcode_lock_branch');const helper=(await a.query("SELECT pg_get_functiondef('private.pos_barcode_lock_branch(uuid)'::regprocedure) body")).rows[0].body;for(const d of [...definitions.slice(1),{body:helper}]){expect(d.body).toContain('premier:barcode-import:');expect(d.body).toContain('pg_advisory_xact_lock');}
   await a.query('BEGIN');await b.query('BEGIN');
   await a.query("SELECT pg_advisory_xact_lock(hashtextextended('premier:barcode-import:'||$1::text,0))",[branch]);
   const tryLock=async(id:string)=>(await b.query("SELECT pg_try_advisory_xact_lock(hashtextextended('premier:barcode-import:'||$1::text,0)) acquired",[id])).rows[0].acquired;
   expect(await tryLock(branch)).toBe(false);expect(await tryLock(other)).toBe(true);
   await a.query('COMMIT');expect(await tryLock(branch)).toBe(true);
  }finally{await Promise.allSettled([a.query('ROLLBACK'),b.query('ROLLBACK')]);await Promise.all([a.end(),b.end()]);}
 },30000);
});
