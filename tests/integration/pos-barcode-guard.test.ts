import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {describe,it,expect} from 'vitest';
const url=process.env.SUPABASE_DB_URL;
const local=Boolean(url&&['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname));
(local?describe:describe.skip)('optional POS barcode guard on disposable canonical database',()=>{
 it('adopts only explicitly audited branches and preserves existing canonical writes',async()=>{
  const db=new Client({connectionString:url});await db.connect();
  const q=(s:string,p:unknown[]=[])=>db.query(s,p);
  const [org,branch,other,user,admin,cat,cat2,p1,p2]=Array.from({length:9},()=>randomUUID());
  const role='ci_pos_guard_'+user.slice(0,8);
  const auth=async(id:string)=>{await q('RESET ROLE');await q("SELECT set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[id,JSON.stringify({sub:id,role:'authenticated'})]);await q('SET LOCAL ROLE authenticated');};
  const reject=async(fn:()=>Promise<unknown>,reason:RegExp)=>{await q('SAVEPOINT guard_reject');await expect(fn()).rejects.toThrow(reason);await q('ROLLBACK TO SAVEPOINT guard_reject');await q('RELEASE SAVEPOINT guard_reject');};
  const insert=(id:string,b:string,c:string,barcode:string)=>q("INSERT INTO public.products(id,branch_id,category_id,name,barcode) VALUES($1,$2,$3,'CI barcode',$4)",[id,b,c,barcode]);
  const state=async(b:string)=>(await q('SELECT public.get_pos_barcode_guard_state($1) result',[b])).rows[0].result;
  const audit=async(b:string)=>(await q('SELECT public.audit_pos_barcode_guard($1) result',[b])).rows[0].result;
  const enable=async(b:string,c=b)=>(await q("SELECT public.enable_pos_barcode_guard($1,$2,'ENABLE_POS_BARCODE_GUARD') result",[b,c])).rows[0].result;
  await q('BEGIN');try{
   expect((await q('SELECT auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
   await q("INSERT INTO public.organizations(id,name,slug,is_active) VALUES($1,'CI barcode guard',$2,true)",[org,'ci-barcode-'+org]);
   await q("INSERT INTO public.branches(id,name,is_active,organization_id) VALUES($1,'CI opted',true,$3),($2,'CI legacy',true,$3)",[branch,other,org]);
   await q("INSERT INTO public.roles(role,name_ar,name_en,permissions,scope,is_active) VALUES($1,'CI barcode','CI barcode',$2::jsonb,'global',true)",[role,JSON.stringify(['products.view','products.create','products.edit','products.import'])]);
   await q("SELECT set_config('app.register_branch','on',true)");
   await q("INSERT INTO auth.users(id,email) VALUES($1,$2),($3,$4)",[user,user+'@ci.invalid',admin,admin+'@ci.invalid']);
   await q("INSERT INTO public.users(id,email,full_name,username,role,branch_id,is_active) VALUES($1,$2,'CI barcode',$3,$4,$5,true)",[user,user+'@ci.invalid','ci-'+user.slice(0,10),role,branch]);
   await q("INSERT INTO public.users(id,email,full_name,username,role,is_active) VALUES($1,$2,'CI admin',$3,'super_admin',true)",[admin,admin+'@ci.invalid','ci-'+admin.slice(0,10)]);
   await q("SELECT set_config('app.register_branch','off',true)");
   await q("INSERT INTO public.categories(id,branch_id,name) VALUES($1,$3,'CI A'),($2,$4,'CI legacy')",[cat,cat2,branch,other]);
   await insert(p1,other,cat2,'٠٠١٢٣');await insert(p2,other,cat2,'00123');
   expect((await q('SELECT count(*)::int n FROM private.pos_barcode_branch_opt_in WHERE branch_id IN ($1,$2) AND enabled',[branch,other])).rows[0].n).toBe(0);
   await auth(user);expect(await state(branch)).toEqual({branch_id:branch,enabled:false});
   await reject(()=>q('SELECT public.audit_pos_barcode_guard($1)',[branch]),/BARCODE_GUARD_FORBIDDEN/);
   await reject(()=>enable(branch),/BARCODE_GUARD_FORBIDDEN/);
   await auth(admin);await reject(()=>enable(branch,other),/BARCODE_GUARD_CONFIRMATION_REQUIRED/);
   expect(await audit(other)).toMatchObject({cross_product_conflicts:1,enabled:false});
   expect(await enable(other)).toMatchObject({success:false,error:'BARCODE_AUDIT_CONFLICT'});
   expect(await state(other)).toMatchObject({enabled:false});
   expect(await enable(branch)).toMatchObject({success:true,enabled:true});
   expect(await enable(branch)).toMatchObject({success:true,already:true});
   await auth(user);expect(await state(branch)).toMatchObject({enabled:true});
   const first=(await q("SELECT public.create_product(p_name=>'CI product',p_branch_id=>$1,p_category_id=>$2,p_barcode=>'00077',p_sale_price=>5) result",[branch,cat])).rows[0].result;
   expect(first.success).toBe(true);
   await reject(()=>insert(randomUUID(),branch,cat,'۰۰۰۷۷'),/BARCODE_CONFLICT/);
   await q("UPDATE public.products SET sale_price=9 WHERE id=$1",[first.product_id]);
   await reject(()=>q('SELECT * FROM private.pos_barcode_registry'),/permission denied/);
   await q('RESET ROLE');expect((await q('SELECT sale_price::float8 price FROM public.products WHERE id=$1',[first.product_id])).rows[0].price).toBe(9);
   await auth(admin); // use an actual authorized branch actor, not stale fixture user context
   await insert(randomUUID(),other,cat2,'00123'); // historical unopted behavior remains available
   await q('RESET ROLE');
   expect((await q('SELECT count(*)::int n FROM private.pos_barcode_registry WHERE branch_id=$1',[other])).rows[0].n).toBe(0);
   expect((await q('SELECT count(*)::int n FROM public.inventory_ledger WHERE product_id=$1',[first.product_id])).rows[0].n).toBe(0);
  }finally{await q('ROLLBACK');await db.end();}
 },30000);
});
