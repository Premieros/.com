import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const url = process.env.SUPABASE_DB_URL;
const disposable = Boolean(url && ['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname));
(disposable ? describe : describe.skip)('PR 318 canonical atomic product composition', () => {
  const db = new Client({ connectionString: url });
  beforeAll(async () => { await db.connect(); });
  afterAll(async () => { await db.end(); });
  it('creates and edits mixed composition with rollback and stale-snapshot rejection', async () => {
    const org=randomUUID(), branch=randomUUID(), other=randomUUID(), user=randomUUID(), measure=randomUUID(), raw=randomUUID(), group=randomUUID(), foreignGroup=randomUUID();
    const tag=randomUUID().slice(0,8), email='atomic-'+tag+'@ci.invalid';
    await db.query('BEGIN');
    try {
      await db.query("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values('super_admin','مدير النظام','Super Admin','[]'::jsonb,'global',true) on conflict(role) do nothing");
      await db.query('insert into public.organizations(id,name,slug) values($1,$2,$3)',[org,'CI Atomic','ci-atomic-'+tag]);
      await db.query("insert into public.branches(id,name,is_active,organization_id) values($1,'CI Atomic',true,$3),($2,'CI Other',true,$3)",[branch,other,org]);
      await db.query('insert into auth.users(id,email,created_at,updated_at) values($1,$2,now(),now())',[user,email]);
      await db.query("select set_config('app.register_branch','on',true)");
      await db.query("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI Atomic','super_admin',$3,true)",[user,email,branch]);
      await db.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true),set_config('app.register_branch','off',true)",[user,JSON.stringify({sub:user,role:'authenticated'})]);
      await db.query("insert into public.measurement_units(id,code,name,symbol,is_active) values($1,$2,'CI Unit','u',true)",[measure,'CI-A-'+tag]);
      await db.query("insert into public.raw_materials(id,code,name,unit_id,default_cost,is_active,branch_id) values($1,$2,'CI Raw',$3,2,true,$4)",[raw,'CI-R-'+tag,measure,branch]);
      await db.query("insert into public.inventory_units(id,code,name,unit_type,branch_id,is_active) values($1,$2,'CI Group','manufactured',$3,true),($4,$5,'CI Other Group','manufactured',$6,true)",[group,'CI-G-'+tag,branch,foreignGroup,'CI-F-'+tag,other]);
      const call='select public.create_product_operational($1,$2) result';
      const base={p_name:'CI Mixed',p_branch_id:branch,p_sku:'CI-MIX-'+tag,p_sale_price:10,p_unit_links:[{unit_id:group,quantity:0.5}],p_business_attributes:{ci_marker:'atomic'}};
      const items=[{raw_material_id:raw,quantity:2,wastage_percent:1}];
      await db.query('SET LOCAL ROLE authenticated');
      const {rows}=await db.query(call,[base,JSON.stringify(items)]);
      expect(rows[0].result.success).toBe(true);
      const pid=rows[0].result.product_id;
      const ready=(await db.query(call,[{...base,p_name:'CI Ready',p_sku:'CI-READY-'+tag,p_unit_links:[],p_business_attributes:{}},'[]'])).rows[0].result;
      const groupOnly=(await db.query(call,[{...base,p_name:'CI Group Only',p_sku:'CI-GROUP-'+tag,p_business_attributes:{}},'[]'])).rows[0].result;
      expect(ready.success).toBe(true);
      expect(groupOnly.success).toBe(true);
      await db.query('RESET ROLE');
      expect((await db.query('select product_type from public.products where id=$1',[ready.product_id])).rows[0].product_type).toBe('ready');
      expect((await db.query('select product_type from public.products where id=$1',[groupOnly.product_id])).rows[0].product_type).toBe('manufactured');
      expect((await db.query('select count(*)::int n from public.recipes where product_id=any($1::uuid[])',[[ready.product_id,groupOnly.product_id]])).rows[0].n).toBe(0);
      expect((await db.query('select quantity::float8 qty from public.product_unit_links where product_id=$1',[groupOnly.product_id])).rows[0].qty).toBe(.5);
      expect((await db.query("select p.business_attributes attrs, r.yield_quantity::float8 yield, i.quantity::float8 raw_qty, l.quantity::float8 group_qty from public.products p join public.recipes r on r.product_id=p.id join public.recipe_items i on i.recipe_id=r.id join public.product_unit_links l on l.product_id=p.id where p.id=$1",[pid])).rows).toEqual([{attrs:{ci_marker:'atomic'},yield:1,raw_qty:2,group_qty:0.5}]);
      for(const [sku, product, ingredientRows, error] of [
        ['CI-BAD-G-'+tag,{...base,p_unit_links:[{unit_id:foreignGroup,quantity:1}]},items,'INVALID_MANUFACTURED_COMPONENT'],
        ['CI-LATE-'+tag,base,[{raw_material_id:raw,quantity:1e20,wastage_percent:0}],'numeric field overflow'],
      ] as const) {
        await db.query('SAVEPOINT rejected_composition');
        await db.query('SET LOCAL ROLE authenticated');
        await expect(db.query(call,[{...product,p_sku:sku},JSON.stringify(ingredientRows)])).rejects.toThrow(error);
        await db.query('ROLLBACK TO SAVEPOINT rejected_composition');
        await db.query('RESET ROLE');
        expect((await db.query('select id from public.products where sku=$1',[sku])).rowCount).toBe(0);
      }
      expect((await db.query("select has_function_privilege('anon','public.create_product_operational(jsonb,jsonb)','execute') allowed")).rows[0].allowed).toBe(false);
      const editCall='select public.edit_product_operational_composition($1,$2,$3,$4,$5,$6,$7,$8) result';
      const ver=(await db.query('select version from public.recipes where product_id=$1',[pid])).rows[0].version;
      const originalLinks=JSON.stringify([{unit_id:group,quantity:0.5}]);
      const links=JSON.stringify([{unit_id:group,quantity:0.75}]);
      await db.query('SAVEPOINT bad_edit');
      await db.query('SET LOCAL ROLE authenticated');
      await expect(db.query(editCall,[pid,branch,ver,originalLinks,{name:'Must roll back',business_attributes:{ci_marker:'atomic'}},null,JSON.stringify([{raw_material_id:raw,quantity:1e20}]),links])).rejects.toThrow();
      await db.query('ROLLBACK TO SAVEPOINT bad_edit');
      await db.query('RESET ROLE');
      expect((await db.query('select p.name,l.quantity::float8 qty,i.quantity::float8 raw_qty from public.products p join public.product_unit_links l on l.product_id=p.id join public.recipes r on r.product_id=p.id join public.recipe_items i on i.recipe_id=r.id where p.id=$1',[pid])).rows[0]).toEqual({name:'CI Mixed',qty:0.5,raw_qty:2});
      await db.query('SET LOCAL ROLE authenticated');
      expect((await db.query(editCall,[pid,branch,ver,originalLinks,{name:'CI Edited',business_attributes:{ci_marker:'atomic'},sale_price:12},null,JSON.stringify([{raw_material_id:raw,quantity:3,wastage_percent:2}]),links])).rows[0].result.success).toBe(true);
      await db.query('RESET ROLE');
      expect((await db.query('select p.name,p.sale_price::float8 sale_price,l.quantity::float8 group_qty,i.quantity::float8 raw_qty from public.products p join public.product_unit_links l on l.product_id=p.id join public.recipes r on r.product_id=p.id join public.recipe_items i on i.recipe_id=r.id where p.id=$1',[pid])).rows[0]).toEqual({name:'CI Edited',sale_price:12,group_qty:.75,raw_qty:3});
      await db.query('SAVEPOINT stale_edit');
      await db.query('SET LOCAL ROLE authenticated');
      await expect(db.query(editCall,[pid,branch,ver,originalLinks,{name:'Stale'},null,JSON.stringify(items),links])).rejects.toThrow('COMPOSITION_REFRESH_REQUIRED');
      await db.query('ROLLBACK TO SAVEPOINT stale_edit');
      await db.query('RESET ROLE');
      expect((await db.query("select has_function_privilege('anon','public.edit_product_operational_composition(uuid,uuid,integer,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)','execute') allowed")).rows[0].allowed).toBe(false);
      const legacyInput=[{component_product_id:ready.product_id,quantity:2}];
      await db.query('SET LOCAL ROLE authenticated');
      const legacy=(await db.query(call,[{...base,p_name:'CI Legacy',p_sku:'CI-LEGACY-'+tag,p_unit_links:[],p_business_attributes:{},p_legacy_components:legacyInput},'[]'])).rows[0].result;
      expect(legacy.success).toBe(true);
      await db.query('RESET ROLE');
      expect((await db.query('select product_type from public.products where id=$1',[legacy.product_id])).rows[0].product_type).toBe('manufactured');
      const legacyEdit='select public.edit_product_operational_composition($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) result';
      const legacyNext=[{component_product_id:ready.product_id,quantity:3}];
      await db.query('SET LOCAL ROLE authenticated');
      expect((await db.query(legacyEdit,[legacy.product_id,branch,null,null,{name:'CI Legacy Edited'},null,null,null,JSON.stringify(legacyInput),JSON.stringify(legacyNext)])).rows[0].result.success).toBe(true);
      await db.query('RESET ROLE');
      expect((await db.query('select quantity::float8 qty from public.product_components where product_id=$1',[legacy.product_id])).rows[0].qty).toBe(3);
      await db.query('SAVEPOINT stale_legacy');
      await db.query('SET LOCAL ROLE authenticated');
      await expect(db.query(legacyEdit,[legacy.product_id,branch,null,null,{name:'Stale legacy'},null,null,null,JSON.stringify(legacyInput),'[]'])).rejects.toThrow('COMPOSITION_REFRESH_REQUIRED');
      await db.query('ROLLBACK TO SAVEPOINT stale_legacy');
      await db.query('RESET ROLE');
      await db.query('SAVEPOINT cyclic_legacy');
      await db.query('SET LOCAL ROLE authenticated');
      await expect(db.query(legacyEdit,[ready.product_id,branch,null,null,{name:'Cycle'},null,null,null,'[]',JSON.stringify([{component_product_id:legacy.product_id,quantity:1}])])).rejects.toThrow('LEGACY_COMPONENT_CYCLE');
      await db.query('ROLLBACK TO SAVEPOINT cyclic_legacy');
      await db.query('RESET ROLE');
      await db.query('SET LOCAL ROLE authenticated');
      expect((await db.query(legacyEdit,[legacy.product_id,branch,null,null,{name:'CI Cleared'},null,null,null,JSON.stringify(legacyNext),'[]'])).rows[0].result.success).toBe(true);
      // Metadata-only edit must preserve existing operational composition.
      expect((await db.query(legacyEdit,[pid,branch,null,null,{name:'CI Metadata Only'},null,null,null,null,null])).rows[0].result.success).toBe(true);
      await db.query('RESET ROLE');
      expect((await db.query('select product_type from public.products where id=$1',[legacy.product_id])).rows[0].product_type).toBe('ready');
      expect((await db.query('select count(*)::int n from public.product_components where product_id=$1',[legacy.product_id])).rows[0].n).toBe(0);
      expect((await db.query('select p.name,l.quantity::float8 group_qty,i.quantity::float8 raw_qty from public.products p join public.product_unit_links l on l.product_id=p.id join public.recipes r on r.product_id=p.id join public.recipe_items i on i.recipe_id=r.id where p.id=$1',[pid])).rows[0]).toEqual({name:'CI Metadata Only',group_qty:.75,raw_qty:3});
      expect((await db.query("select has_function_privilege('anon','private.replace_legacy_product_components(uuid,uuid,jsonb,jsonb)','execute') allowed")).rows[0].allowed).toBe(false);
      // A product editor is not a group administrator. Unchanged groups must not
      // require DELETE/INSERT permission, and a changed group must be rejected.
      // Create two distinct least-privilege identities before assuming either.
      // RESET ROLE changes the SQL role, not the application's auth.uid().
      const editor=randomUUID(),editorRole='ci_editor_'+tag,editorEmail='editor-'+tag+'@ci.invalid';
      const viewerEditor=randomUUID(),viewerEditorRole='ci_view_editor_'+tag,viewerEditorEmail='view-editor-'+tag+'@ci.invalid';
      for (const fixture of [
        {id:editor,role:editorRole,email:editorEmail,permissions:['products.edit','recipes.manage']},
        {id:viewerEditor,role:viewerEditorRole,email:viewerEditorEmail,permissions:['products.view','products.edit','recipes.manage']},
      ]) {
        await db.query("insert into public.roles(role,name_ar,name_en,permissions,scope,is_active) values($1,'CI Editor','CI Editor',$2::jsonb,'global',true)",[fixture.role,JSON.stringify(fixture.permissions)]);
        await db.query('insert into auth.users(id,email,created_at,updated_at) values($1,$2,now(),now())',[fixture.id,fixture.email]);
        await db.query("select set_config('app.register_branch','on',true)");
        await db.query("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI Editor',$3,$4,true)",[fixture.id,fixture.email,fixture.role,branch]);
        await db.query("select set_config('app.register_branch','off',true)");
      }
      const latestVersion=(await db.query('select version from public.recipes where product_id=$1 and is_active',[pid])).rows[0].version;
      const sameRaw=JSON.stringify([{raw_material_id:raw,quantity:3,wastage_percent:2}]);
      await db.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[editor,JSON.stringify({sub:editor,role:'authenticated'})]);
      await db.query('SET LOCAL ROLE authenticated');
      expect((await db.query("select public.can_permission('products.edit') permitted,public.is_pos_admin() admin")).rows[0]).toEqual({permitted:true,admin:false});
      // Read access is intentionally separate from edit permission. RLS must
      // reject an editor who cannot see the product, even in their own branch.
      await db.query('SAVEPOINT no_product_view');
      expect((await db.query("select public.can_permission('products.view') allowed")).rows[0].allowed).toBe(false);
      await expect(db.query(legacyEdit,[pid,branch,latestVersion,links,{name:'No read access'},null,sameRaw,links,'[]','[]'])).rejects.toThrow('PRODUCT_NOT_FOUND');
      await db.query('ROLLBACK TO SAVEPOINT no_product_view');
      await db.query('RESET ROLE');
      // Switch only the synthetic authentication context. Do not mutate role
      // permissions while impersonating an unprivileged application user.
      await db.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[viewerEditor,JSON.stringify({sub:viewerEditor,role:'authenticated'})]);
      await db.query('SET LOCAL ROLE authenticated');
      expect((await db.query("select public.can_permission('products.view') allowed,public.is_pos_admin() admin,public.user_may_access_branch($1) branch_access",[branch])).rows[0]).toEqual({allowed:true,admin:false,branch_access:true});
      expect((await db.query('select id from public.products where id=$1',[pid])).rowCount).toBe(1);
      expect((await db.query(legacyEdit,[pid,branch,latestVersion,links,{name:'CI Delegated Edit'},null,sameRaw,links,'[]','[]'])).rows[0].result.success).toBe(true);
      await db.query('RESET ROLE');
      expect((await db.query('select version from public.recipes where product_id=$1 and is_active',[pid])).rows[0].version).toBe(latestVersion);
      await db.query('SAVEPOINT denied_group_edit');
      await db.query('SET LOCAL ROLE authenticated');
      await expect(db.query(legacyEdit,[pid,branch,latestVersion,links,{name:'Do not save'},null,sameRaw,originalLinks,'[]','[]'])).rejects.toThrow('GROUP_LINK_EDIT_DENIED');
      await db.query('ROLLBACK TO SAVEPOINT denied_group_edit');
      await db.query('RESET ROLE');
      expect((await db.query('select p.name,l.quantity::float8 qty from public.products p join public.product_unit_links l on l.product_id=p.id where p.id=$1',[pid])).rows[0]).toEqual({name:'CI Delegated Edit',qty:.75});

      // A field-only barcode edit must not revalidate inactive ingredients.
      await db.query('update public.raw_materials set is_active=false where id=$1',[raw]);
      await db.query('SAVEPOINT resubmitted_old_composition');
      await db.query('SET LOCAL ROLE authenticated');
      await expect(db.query(legacyEdit,[pid,branch,latestVersion,links,{barcode:'001'+tag},null,sameRaw,links,'[]','[]']))
        .rejects.toThrow('INVALID_DIRECT_RAW_COMPONENT');
      await db.query('ROLLBACK TO SAVEPOINT resubmitted_old_composition');
      await db.query('RESET ROLE');
      await db.query('SET LOCAL ROLE authenticated');
      expect((await db.query(legacyEdit,[pid,branch,null,null,{barcode:'001'+tag},null,null,null,null,null])).rows[0].result)
        .toMatchObject({success:true,product_id:pid});
      await db.query('RESET ROLE');
      expect((await db.query('select barcode,product_type from public.products where id=$1',[pid])).rows[0])
        .toEqual({barcode:'001'+tag,product_type:'manufactured'});
      expect((await db.query('select version from public.recipes where product_id=$1 and is_active',[pid])).rows[0].version).toBe(latestVersion);

      // Snapshot was captured when the sale was recorded, not from today's
      // product data. Removing it from the live catalog must leave it intact.
      const archiveWarehouse=randomUUID(), archiveSale=randomUUID(), archiveLine=randomUUID();
      await db.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)",[user,JSON.stringify({sub:user,role:'authenticated'})]);
      await db.query("insert into public.warehouses(id,name,branch_id,is_active) values($1,'CI archived product warehouse',$2,true)",[archiveWarehouse,branch]);
      await db.query("insert into public.sales(id,invoice_number,branch_id,warehouse_id,cashier_id,subtotal,total,paid_amount,status) values($1,$2,$3,$4,$5,12,12,12,'completed')",
        [archiveSale,'CI-ARCHIVE-'+tag,branch,archiveWarehouse,user]);
      await db.query("insert into public.sale_items(id,sale_id,product_id,quantity,unit_price,total) values($1,$2,$3,1,12,12)",[archiveLine,archiveSale,pid]);
      const snapshot = async () => (await db.query("select product_name_snapshot,product_barcode_snapshot,total::float8 total from public.sale_items where id=$1",[archiveLine])).rows[0];
      const recorded = await snapshot();
      expect(recorded).toEqual({product_name_snapshot:'CI Delegated Edit',product_barcode_snapshot:'001'+tag,total:12});
      await db.query('SET LOCAL ROLE authenticated');
      expect((await db.query(legacyEdit,[pid,branch,null,null,{barcode:'002'+tag},null,null,null,null,null])).rows[0].result.success).toBe(true);
      expect((await db.query("select public.delete_or_archive_product($1,$2) result",[pid,branch])).rows[0].result)
        .toMatchObject({success:true,action:'archived',product_id:pid});
      expect((await db.query('select id from public.products where id=$1 and branch_id=$2 and is_active',[pid,branch])).rowCount).toBe(0);
      await db.query('RESET ROLE');
      expect(await snapshot()).toEqual(recorded);
    } finally { await db.query('ROLLBACK'); }
  });
});
