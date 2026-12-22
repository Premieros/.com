import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { expect, it } from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const local=!!url&&['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname);
(local?it:it.skip)('scopes Premier MCP grants to active live actors, branches and roles and records financial operations exactly once',async()=>{
  const db=new Client({connectionString:url});await db.connect();
  const q=(sql:string,args:unknown[]=[])=>(db.query(sql,args));
  const [org,otherOrg,branch,other,admin,staff,client,sid,sid2,wh,supplier,customer,shift]=Array.from({length:13},()=>randomUUID());
  const role='mcp_ci_'+randomUUID().slice(0,8);
  try{
    expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
    await q('BEGIN');
    await q("insert into public.organizations(id,name,slug,business_type) values($1,'MCP CI',$1::uuid::text,'retail'),($2,'Other org',$2::uuid::text,'retail')",[org,otherOrg]);
    await q("insert into public.branches(id,name,organization_id,is_active) values($1,'MCP branch',$3,true),($2,'Other branch',$4,true)",[branch,other,org,otherOrg]);
    // Real ordinary users need a current entitlement; the fresh DB fixture
    // has no subscription unless explicitly seeded. It must not inherit admin access.
    await q("insert into public.subscriptions(tenant_id,plan_id,status,trial_ends_at,auto_renew) select $1,id,'trialing',now()+interval '14 days',false from public.plans order by id limit 1",[org]);
    await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]','global',true) on conflict(role) do nothing");
    await q("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values($1,'موظف','MCP staff','[\"products.view\"]','branch',true)",[role]);
    await q("select set_config('app.register_branch','on',true)");
    for(const [user,r] of [[admin,'super_admin'],[staff,role]]){
      await q("insert into auth.users(id,email) values($1,$2)",[user,user+'@ci.invalid']);
      await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI operator',$3,$4,true)",[user,user+'@ci.invalid',r,branch]);
    }
    await q("select set_config('app.register_branch','off',true)");
    await q('alter table auth.sessions add column if not exists oauth_client_id uuid');
    await q("insert into auth.sessions(id,user_id,oauth_client_id) values($1,$2,$5),($3,$4,$5)",[sid,admin,sid2,staff,client]);
    let dbRole='authenticated';
    const identity=async(user:string,oauth:boolean,session:string=sid)=>{
      dbRole=oauth?'premier_mcp_agent':'authenticated';
      await q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true),set_config('request.jwt.claims',$2,true)",[user,JSON.stringify({sub:user,role:dbRole,session_id:session,...(oauth?{client_id:client}:{})})]);
    };
    const rpc=async(sql:string,args:unknown[]=[])=>{
      await q(`SET LOCAL ROLE ${dbRole}`);
      try { return (await q(sql,args)).rows[0].v; } finally { await q('RESET ROLE'); }
    };
    const manage=(action:string)=>rpc('select public.premier_mcp_connections($1,$2) v',[action,client]);
    const call=(tool:string,target:string|null,args:object={},op:string|null=null)=>rpc('select public.premier_mcp_call($1,$2,$3,$4) v',[tool,target,JSON.stringify(args),op]);
    const read=(tool:string,target:string,args:object={})=>rpc('select public.premier_mcp_query($1,$2,$3) v',[tool,target,JSON.stringify(args)]);
    await identity(admin,false);
    expect((await q("select has_function_privilege('authenticated','public.premier_mcp_call(text,uuid,jsonb,uuid)','execute') allowed")).rows[0].allowed).toBe(false);
    expect(await manage('enable')).toMatchObject({success:true});
    await identity(admin,true);
    expect((await q("select has_function_privilege('premier_mcp_agent','public.premier_mcp_connections(text,uuid)','execute') allowed")).rows[0].allowed).toBe(false);
    expect(await call('context',null)).toMatchObject({success:true,advanced:true});
    expect(await call('branch_capabilities',branch)).toMatchObject({success:true,tools:expect.arrayContaining([{tool:'create_customer',write:true},{tool:'create_sale',write:true}])});
    await q("select set_config('request.path','/rpc/premier_mcp_call',true)");
    await rpc("select public.premier_mcp_request_guard() v");
    await q("SAVEPOINT direct_oauth");
    await q("select set_config('request.path','/products',true)");
    try {
      await expect(q("select public.premier_mcp_request_guard() v")).rejects.toThrow('MCP_TOKEN_RESTRICTED_TO_PREMIER_GATEWAY');
    } finally { await q('ROLLBACK TO SAVEPOINT direct_oauth'); }
    await identity(admin,false);
    await q("select set_config('request.path','/products',true)");
    await rpc("select public.premier_mcp_request_guard() v");
    await identity(admin,true);

    expect(await call('nonexistent',branch)).toMatchObject({success:false,error:'UNKNOWN_TOOL'});
    await q('select public.seed_account_mappings($1)',[branch]);
    await q("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'CI WH',$2,true,true)",[wh,branch]);
    await q("insert into public.branch_settings(branch_id,tax_enabled,tax_rate,allow_negative_stock) values($1,false,0,false) on conflict(branch_id) do update set tax_enabled=false,tax_rate=0,allow_negative_stock=false",[branch]);
    await q("insert into public.suppliers(id,name,branch_id) values($1,'CI Supplier',$2)",[supplier,branch]);
    await q("insert into public.customers(id,name,branch_id,customer_type) values($1,'CI Customer',$2,'employee')",[customer,branch]);
    await q("insert into public.shifts(id,branch_id,cashier_id,status,opening_amount) values($1,$2,$3,'open',0)",[shift,branch,admin]);
    // Party operations use UI manage permissions and the same replay ledger.
    const customerOp=randomUUID(), partyArgs={name:'ARAD CI', phone:'1234'};
    const regular=await call('create_customer',branch,partyArgs,customerOp);
    expect(regular).toMatchObject({success:true,customer_id:expect.any(String)});
    expect(await call('create_customer',branch,partyArgs,customerOp)).toMatchObject({success:true,customer_id:regular.customer_id,replayed:true});
    expect(await call('operation_status',branch,{},customerOp)).toMatchObject({success:true,customer_id:regular.customer_id});
    expect(await call('create_customer',branch,{...partyArgs,name:'Other'},customerOp)).toMatchObject({error:'OPERATION_MISMATCH'});
    expect(await call('create_customer',branch,partyArgs,randomUUID())).toMatchObject({error:'PARTY_ALREADY_EXISTS'});
    expect(await call('create_customer',branch,{name:'Invalid',balance:100},randomUUID())).toMatchObject({error:'INVALID_PARTY_FIELDS'});
    expect(await call('create_customer',branch,{name:'Invalid',customer_type:'employee'},randomUUID())).toMatchObject({error:'INVALID_PARTY_FIELDS'});
    expect(await call('create_customer',branch,{name:'   '},randomUUID())).toMatchObject({error:'INVALID_PARTY_FIELDS'});
    expect(await call('update_customer',other,{party_id:regular.customer_id,phone:'changed'},randomUUID())).toMatchObject({error:'PARTY_NOT_ALLOWED'});
    expect(await call('update_customer',branch,{party_id:customer,phone:'changed'},randomUUID())).toMatchObject({error:'PARTY_NOT_ALLOWED'});
    const editOp=randomUUID(),edit={party_id:regular.customer_id,phone:'',notes:'CI update'};
    expect(await call('update_customer',branch,edit,editOp)).toMatchObject({success:true,customer_id:regular.customer_id});
    expect(await call('update_customer',branch,edit,editOp)).toMatchObject({success:true,replayed:true});
    expect(await read('list_customers',branch,{search:'ARAD'})).toMatchObject({success:true,data:[{id:regular.customer_id,name:'ARAD CI',customer_type:'customer'}]});
    expect((await q('select balance::int balance,phone,notes,customer_type from public.customers where id=$1',[regular.customer_id])).rows[0]).toEqual({balance:0,phone:null,notes:'CI update',customer_type:'customer'});
    expect((await q("select count(*)::int n from public.audit_log where entity_id=$1 and user_id=$2 and branch_id=$3 and action in ('create','update')",[regular.customer_id,admin,branch])).rows[0].n).toBe(2);
    const supplierOp=randomUUID(), newSupplierArgs={name:'CI MCP Supplier',tax_number:'123'};
    const newSupplier=await call('create_supplier',branch,newSupplierArgs,supplierOp);
    expect(newSupplier).toMatchObject({success:true,supplier_id:expect.any(String)});
    expect(await call('create_supplier',branch,newSupplierArgs,supplierOp)).toMatchObject({success:true,supplier_id:newSupplier.supplier_id,replayed:true});
    expect(await call('update_supplier',other,{party_id:newSupplier.supplier_id,name:'Wrong'},randomUUID())).toMatchObject({error:'PARTY_NOT_ALLOWED'});
    expect(await call('update_supplier',branch,{party_id:newSupplier.supplier_id,address:'Address'},randomUUID())).toMatchObject({success:true});
    expect(await read('list_suppliers',branch,{search:'MCP Supplier'})).toMatchObject({success:true,data:[{id:newSupplier.supplier_id,name:'CI MCP Supplier'}]});
    const op=randomUUID(),productArgs={name:'CI MCP Product',sku:'MCP-'+op,sale_price:20,cost_price:5};
    const product=await call('create_product',branch,productArgs,op);
    expect(product).toMatchObject({success:true,product_id:expect.any(String)});
    expect(await call('create_product',branch,productArgs,op)).toMatchObject({success:true,product_id:product.product_id,replayed:true});
    expect(await call('create_product',branch,{...productArgs,sale_price:21},op)).toMatchObject({success:false,error:'OPERATION_MISMATCH'});
    expect(await call('operation_status',branch,{},op)).toMatchObject({success:true,product_id:product.product_id});
    expect(await read('list_products',branch,{search:productArgs.sku})).toMatchObject({success:true,data:[{id:product.product_id}]});
    const purchaseOp=randomUUID(),purchase={supplier_id:supplier,warehouse_id:wh,payment_method:'cash',expected_total:25,items:[{product_id:product.product_id,quantity:5,unit_cost:5}]};
    const bought=await call('create_purchase',branch,purchase,purchaseOp);
    expect(bought).toMatchObject({success:true,status:'posted',purchase_id:expect.any(String)});
    expect(await call('create_purchase',branch,purchase,purchaseOp)).toMatchObject({success:true,purchase_id:bought.purchase_id,replayed:true});
    const stock=async()=>Number((await q("select quantity from public.inventory where warehouse_id=$1 and product_id=$2",[wh,product.product_id])).rows[0]?.quantity??0);
    expect(await stock()).toBe(5);
    const saleOp=randomUUID(),sale={shift_id:shift,warehouse_id:wh,customer_id:regular.customer_id,payment_method:'cash',expected_total:20,items:[{product_id:product.product_id,quantity:1}]};
    expect(await call('create_sale',branch,{...sale,expected_total:1},randomUUID())).toMatchObject({success:false,error:'TOTAL_MISMATCH',current_total:20});
    const sold=await call('create_sale',branch,sale,saleOp);
    expect(sold).toMatchObject({success:true,sale_id:expect.any(String)});
    expect(await call('create_sale',branch,sale,saleOp)).toMatchObject({success:true,sale_id:sold.sale_id,replayed:true});
    expect(await stock()).toBe(4);
    expect((await q('select count(*)::int n from public.sales where branch_id=$1',[branch])).rows[0].n).toBe(1);
    const balance=await q('select sum(l.debit-l.credit)::numeric b from public.journal_entries j join public.journal_entry_lines l on j.id=l.journal_entry_id where j.reference_id=any($1::uuid[])',[[sold.sale_id,bought.purchase_id]]);
    expect(Number(balance.rows[0].b)).toBe(0);

    expect((await q('select customer_id,cashier_id,paid_amount::int paid from public.sales where id=$1',[sold.sale_id])).rows[0]).toEqual({customer_id:regular.customer_id,cashier_id:admin,paid:20});
    expect(await read('list_sales',branch)).toMatchObject({success:true,data:[{id:sold.sale_id,customer_id:regular.customer_id}]});
    expect(await call('create_sale',branch,{...sale,payment_method:'credit'},randomUUID())).toMatchObject({error:'CREDIT_EMPLOYEE_ONLY'});
    const foreign=randomUUID();
    await q("insert into public.customers(id,name,branch_id) values($1,'Foreign customer',$2)",[foreign,other]);
    expect(await call('create_sale',branch,{...sale,customer_id:foreign},randomUUID())).toMatchObject({error:'CUSTOMER_NOT_ALLOWED'});
    expect(await stock()).toBe(4);
    const employeeSaleOp=randomUUID(), employeeSale={...sale,customer_id:customer,payment_method:'credit'};
    const employeeResult=await call('create_sale',branch,employeeSale,employeeSaleOp);
    expect(employeeResult).toMatchObject({success:true,sale_id:expect.any(String)});
    expect(await call('create_sale',branch,employeeSale,employeeSaleOp)).toMatchObject({success:true,sale_id:employeeResult.sale_id,replayed:true});
    expect((await q('select customer_id,payment_method,paid_amount::int paid,total::int total from public.sales where id=$1',[employeeResult.sale_id])).rows[0]).toEqual({customer_id:customer,payment_method:'credit',paid:0,total:20});
    expect(await stock()).toBe(3);
    expect((await q('select count(*)::int n from public.sales where branch_id=$1',[branch])).rows[0].n).toBe(2);
    const creditBalance=await q('select count(*)::int n,coalesce(sum(l.debit-l.credit),0)::numeric b from public.journal_entries j join public.journal_entry_lines l on j.id=l.journal_entry_id where j.reference_id=$1',[employeeResult.sale_id]);
    expect(creditBalance.rows[0].n).toBeGreaterThan(0);expect(Number(creditBalance.rows[0].b)).toBe(0);
    const creditSale=randomUUID(),creditPurchase=randomUUID(),receiptOp=randomUUID(),paymentOp=randomUUID();
    await q("insert into public.sales(id,branch_id,customer_id,cashier_id,invoice_number,subtotal,total,paid_amount,payment_method,status) values($1,$2,$3,$4,$5,100,100,0,'credit','completed')",[creditSale,branch,customer,admin,'CI-'+creditSale]);
    await q("insert into public.purchases(id,invoice_number,branch_id,supplier_id,status,total,paid_amount) values($1,$2,$3,$4,'completed',100,0)",[creditPurchase,'CI-'+creditPurchase,branch,supplier]);
    await q("insert into public.treasury_accounts(branch_id,account_id,account_type,account_name,opening_balance) values($1,public.resolve_account_key($1,'cash'),'cash','CI treasury',100) on conflict(branch_id,account_id) do update set opening_balance=100",[branch]);
    const treasury=(await q("select id from public.treasury_accounts where branch_id=$1 and account_id=public.resolve_account_key($1,'cash')",[branch])).rows[0].id;
    const receipt={party_id:customer,invoice_id:creditSale,amount:20,method:'cash'};
    const paid={party_id:supplier,invoice_id:creditPurchase,amount:14,account_id:treasury};
    const receiptResult=await call('receive_customer_payment',branch,receipt,receiptOp);
    expect(receiptResult).toMatchObject({success:true,status:'posted',reference_number:expect.any(String)});
    expect(await call('receive_customer_payment',branch,receipt,receiptOp)).toMatchObject({success:true,reference_number:receiptResult.reference_number,replayed:true});
    const paidResult=await call('pay_supplier',branch,paid,paymentOp);
    expect(paidResult).toMatchObject({success:true,status:'posted',reference_number:expect.any(String)});
    expect(await call('pay_supplier',branch,paid,paymentOp)).toMatchObject({success:true,reference_number:paidResult.reference_number,replayed:true});
    expect((await q('select paid_amount::int n from public.sales where id=$1',[creditSale])).rows[0].n).toBe(20);
    expect((await q('select paid_amount::int n from public.purchases where id=$1',[creditPurchase])).rows[0].n).toBe(14);
    // A new ordinary account cannot inherit admin privileges or its grant.
    await identity(staff,true,sid2);
    expect(await call('context',null)).toMatchObject({success:false,error:'UNAUTHORIZED'});
    await identity(staff,false,sid2);expect(await manage('enable')).toMatchObject({success:true});
    await identity(staff,true,sid2);
    expect(await call('context',null)).toMatchObject({success:true,advanced:false,tools:['list_products']});
    expect(await call('branch_capabilities',branch)).toMatchObject({success:true,tools:[{tool:'list_products',write:false}]});
    expect(await call('branch_capabilities',other)).toMatchObject({error:'BRANCH_NOT_ALLOWED'});
    expect(await call('create_product',branch,productArgs,randomUUID())).toMatchObject({success:false,error:'NOT_ALLOWED'});
    expect(await call('create_customer',branch,{name:'Denied'},randomUUID())).toMatchObject({error:'NOT_ALLOWED'});
    expect(await call('update_supplier',branch,{party_id:newSupplier.supplier_id,name:'Denied'},randomUUID())).toMatchObject({error:'NOT_ALLOWED'});
    expect(await call('create_sale',branch,sale,randomUUID())).toMatchObject({error:'NOT_ALLOWED'});
    expect(await read('list_products',other)).toMatchObject({success:false,error:'BRANCH_NOT_ALLOWED'});
    expect(await read('diagnose_branch',branch)).toMatchObject({success:false,error:'NOT_ALLOWED'});
    // A real non-admin user can use only the branch tools the manager actually granted.
    await identity(admin,false);
    await q("update public.roles set permissions='[\"products.view\",\"customers.view\",\"customers.manage\"]'::jsonb where role=$1",[role]);
    await identity(staff,true,sid2);
    const staffOp=randomUUID(),staffArgs={name:'CI authorized clerk customer'};
    expect(await call('branch_capabilities',branch)).toMatchObject({success:true,tools:expect.arrayContaining([{tool:'create_customer',write:true}])});
    const clerkParty=await call('create_customer',branch,staffArgs,staffOp);
    expect(clerkParty).toMatchObject({success:true,customer_id:expect.any(String)});
    expect(await call('create_customer',other,staffArgs,randomUUID())).toMatchObject({error:'BRANCH_NOT_ALLOWED'});
    expect((await q("select count(*)::int n from public.audit_log where entity_id=$1 and user_id=$2 and branch_id=$3",[clerkParty.customer_id,staff,branch])).rows[0].n).toBe(1);
    await identity(admin,false);
    await q("insert into public.organization_feature_overrides(organization_id,feature_id,enabled) select $1,id,false from public.features where key='customers' on conflict(organization_id,feature_id) do update set enabled=false",[org]);
    await identity(staff,true,sid2);
    expect(await call('branch_capabilities',branch)).toMatchObject({success:true,tools:[{tool:'list_products',write:false}]});
    expect(await call('create_customer',branch,{name:'Module disabled'},randomUUID())).toMatchObject({error:'MODULE_UNAVAILABLE'});
    await identity(admin,false);
    await q("delete from public.organization_feature_overrides where organization_id=$1 and feature_id=(select id from public.features where key='customers')",[org]);
    await identity(staff,true,sid2);

    await identity(admin,false);
    await q("update public.roles set permissions='[\"products.view\"]'::jsonb where role=$1",[role]);
    await identity(staff,true,sid2);
    expect(await call('create_customer',branch,staffArgs,staffOp)).toMatchObject({error:'NOT_ALLOWED'});
    expect(await call('operation_status',branch,{},staffOp)).toMatchObject({error:'NOT_ALLOWED'});

    await identity(admin,false);expect(await manage('disable')).toMatchObject({success:true});
    await identity(admin,true);expect(await call('context',null)).toMatchObject({success:false,error:'UNAUTHORIZED'});
    await identity(admin,false);expect(await manage('enable')).toMatchObject({success:true});
    await q('delete from auth.sessions where id=$1',[sid]);
    await identity(admin,true);expect(await call('context',null)).toMatchObject({success:false,error:'UNAUTHORIZED'});
    expect((await q("select has_function_privilege('anon','public.premier_mcp_call(text,uuid,jsonb,uuid)','execute') a,has_table_privilege('authenticated','private.premier_mcp_links','select') b")).rows[0]).toEqual({a:false,b:false});
  }finally{await q('ROLLBACK');await db.end();}
},30000);
