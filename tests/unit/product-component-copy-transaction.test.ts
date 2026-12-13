// @vitest-environment node
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const id = (number: number) => '00000000-0000-0000-0000-' + String(number).padStart(12, '0');
const branch = id(1), other = id(2), source = id(11), destination = id(12), empty = id(13), legacySource = id(14), stockPart = id(15), otherProduct = id(16), legacyTarget = id(17);
const sourceRecipe = id(21), targetRecipe = id(22), prep = id(31), spare = id(32);
const flour = id(41), salt = id(42), oil = id(43), unit = id(44);
const fSource = id(51), fTarget = id(52), oilTarget = id(53), sSource = id(54), gTarget = id(55), gSource = id(56);

describe('product composition copy transaction as authenticated', () => {
  let db: PGlite;
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated;
      CREATE SCHEMA auth;
      GRANT USAGE ON SCHEMA auth,public TO authenticated;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT '${id(90)}'::uuid$$;
      CREATE FUNCTION public.user_may_access_branch(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$SELECT $1='${branch}'::uuid$$;
      CREATE FUNCTION public.can_permission(text) RETURNS boolean LANGUAGE sql STABLE AS
        $$SELECT $1 IN ('products.view','products.edit') OR ($1='recipes.manage' AND current_setting('test.recipe',true)='on')$$;
      CREATE FUNCTION public.is_pos_admin() RETURNS boolean LANGUAGE sql STABLE AS $$SELECT current_setting('test.posadmin',true)='on'$$;
      CREATE TABLE public.products(id uuid PRIMARY KEY,branch_id uuid,name text,is_active boolean DEFAULT true,product_type text DEFAULT 'ready');
      CREATE TABLE public.recipes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),product_id uuid REFERENCES public.products(id),branch_id uuid,name text,yield_quantity numeric(14,4),version int DEFAULT 1,is_active boolean DEFAULT true,UNIQUE(product_id,branch_id));
      CREATE TABLE public.measurement_units(id uuid PRIMARY KEY,name text,symbol text);
      CREATE TABLE public.raw_materials(id uuid PRIMARY KEY,branch_id uuid,name text,unit_id uuid REFERENCES public.measurement_units(id),is_active boolean DEFAULT true);
      CREATE TABLE public.inventory_units(id uuid PRIMARY KEY,branch_id uuid,name text,unit_type text DEFAULT 'manufactured',is_active boolean DEFAULT true);
      CREATE TABLE public.product_unit_links(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),product_id uuid REFERENCES public.products(id),unit_id uuid REFERENCES public.inventory_units(id),quantity numeric(14,4),UNIQUE(product_id,unit_id));
      CREATE TABLE public.product_components(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),product_id uuid REFERENCES public.products(id),component_product_id uuid REFERENCES public.products(id),quantity numeric(14,4),UNIQUE(product_id,component_product_id));
      CREATE TABLE public.recipe_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),recipe_id uuid REFERENCES public.recipes(id),raw_material_id uuid REFERENCES public.raw_materials(id),quantity numeric(14,4),wastage_percent numeric(5,2),note text);
      CREATE TABLE public.audit_log(user_id uuid,branch_id uuid,action text,entity text,entity_id uuid,details jsonb);
      GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA public TO authenticated;
      ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
      CREATE POLICY product_read ON public.products FOR SELECT TO authenticated USING (public.user_may_access_branch(branch_id) AND public.can_permission('products.view'));
      CREATE POLICY product_write ON public.products FOR UPDATE TO authenticated USING (public.user_may_access_branch(branch_id) AND public.can_permission('products.edit'));
      ALTER TABLE public.recipes ENABLE ROW LEVEL SECURITY;
      CREATE POLICY recipe_read ON public.recipes FOR SELECT TO authenticated USING (public.user_may_access_branch(branch_id));
      CREATE POLICY recipe_write ON public.recipes FOR UPDATE TO authenticated USING (public.user_may_access_branch(branch_id)) WITH CHECK (public.user_may_access_branch(branch_id) AND public.can_permission('recipes.manage'));
      CREATE POLICY recipe_add ON public.recipes FOR INSERT TO authenticated WITH CHECK (public.user_may_access_branch(branch_id) AND public.can_permission('recipes.manage'));
      ALTER TABLE public.raw_materials ENABLE ROW LEVEL SECURITY;
      CREATE POLICY material_access ON public.raw_materials TO authenticated USING (public.user_may_access_branch(branch_id));
      ALTER TABLE public.inventory_units ENABLE ROW LEVEL SECURITY;
      CREATE POLICY group_read ON public.inventory_units FOR SELECT TO authenticated USING (public.user_may_access_branch(branch_id));
      CREATE POLICY group_write ON public.inventory_units TO authenticated USING (public.is_pos_admin());
      ALTER TABLE public.recipe_items ENABLE ROW LEVEL SECURITY;
      CREATE POLICY item_read ON public.recipe_items FOR SELECT TO authenticated USING (EXISTS(SELECT 1 FROM public.recipes r WHERE r.id=recipe_id AND public.user_may_access_branch(r.branch_id)));
      CREATE POLICY item_add ON public.recipe_items FOR INSERT TO authenticated WITH CHECK (public.can_permission('recipes.manage') AND EXISTS(SELECT 1 FROM public.recipes r JOIN public.raw_materials m ON m.id=raw_material_id AND m.branch_id=r.branch_id AND m.is_active WHERE r.id=recipe_id AND public.user_may_access_branch(r.branch_id)));
      CREATE POLICY item_write ON public.recipe_items FOR UPDATE TO authenticated USING (public.can_permission('recipes.manage') AND EXISTS(SELECT 1 FROM public.recipes r WHERE r.id=recipe_id AND public.user_may_access_branch(r.branch_id)))
        WITH CHECK (public.can_permission('recipes.manage') AND EXISTS(SELECT 1 FROM public.recipes r JOIN public.raw_materials m ON m.id=raw_material_id AND m.branch_id=r.branch_id AND m.is_active WHERE r.id=recipe_id AND public.user_may_access_branch(r.branch_id)));
      ALTER TABLE public.product_unit_links ENABLE ROW LEVEL SECURITY;
      CREATE POLICY links_scope ON public.product_unit_links AS RESTRICTIVE TO authenticated USING (EXISTS(SELECT 1 FROM public.products p WHERE p.id=product_id AND public.user_may_access_branch(p.branch_id)));
      CREATE POLICY links_read ON public.product_unit_links FOR SELECT TO authenticated USING (EXISTS(SELECT 1 FROM public.products p WHERE p.id=product_id AND public.user_may_access_branch(p.branch_id)));
      CREATE POLICY links_edit ON public.product_unit_links TO authenticated USING (public.is_pos_admin());
      ALTER TABLE public.product_components ENABLE ROW LEVEL SECURITY;
      CREATE POLICY components_scope ON public.product_components TO authenticated USING (EXISTS(SELECT 1 FROM public.products p WHERE p.id=product_id AND public.user_may_access_branch(p.branch_id)));
      ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
      CREATE POLICY audit_insert ON public.audit_log FOR INSERT TO authenticated WITH CHECK(public.user_may_access_branch(branch_id));
      INSERT INTO public.products(id,branch_id,name) VALUES
        ('${source}','${branch}','Source'),('${destination}','${branch}','Target'),('${empty}','${branch}','Empty'),
        ('${legacySource}','${branch}','Legacy source'),('${stockPart}','${branch}','Part'),('${legacyTarget}','${branch}','Legacy target'),
        ('${otherProduct}','${other}','Not the active branch');
      INSERT INTO public.recipes(id,product_id,branch_id,name,yield_quantity) VALUES
        ('${sourceRecipe}','${source}','${branch}','Batch recipe',2),('${targetRecipe}','${destination}','${branch}','Target recipe',1);
      INSERT INTO public.measurement_units(id,name,symbol) VALUES ('${unit}','grams','g');
      INSERT INTO public.raw_materials(id,branch_id,name,unit_id) VALUES ('${flour}','${branch}','Flour','${unit}'),('${salt}','${branch}','Salt','${unit}'),('${oil}','${branch}','Oil','${unit}');
      INSERT INTO public.inventory_units(id,branch_id,name) VALUES ('${prep}','${branch}','Prep'),('${spare}','${branch}','Spare');
      INSERT INTO public.recipe_items VALUES
        ('${fSource}','${sourceRecipe}','${flour}',6,15,'source note'),
        ('${sSource}','${sourceRecipe}','${salt}',2,5,'source salt'),
        ('${fTarget}','${targetRecipe}','${flour}',1,12,'keep target note'),
        ('${oilTarget}','${targetRecipe}','${oil}',8,4,'untouched');
      INSERT INTO public.product_unit_links VALUES
        ('${gSource}','${source}','${prep}',3),('${gTarget}','${destination}','${prep}',1),(gen_random_uuid(),'${destination}','${spare}',6);
      INSERT INTO public.product_components(product_id,component_product_id,quantity) VALUES ('${legacySource}','${stockPart}',7);
    `);
    await db.exec(readFileSync('supabase/migrations/20261213063929_product_component_copy.sql','utf8'));
  }, 30000);
  afterAll(async () => { await db?.close(); });

  async function request(src: string, dest: string | null, selections: string[] | null, proof: unknown = null, permissions = true, selectedBranch = branch) {
    await db.exec("SET ROLE authenticated; SET test.recipe TO '" + (permissions ? 'on' : 'off') + "'; SET test.posadmin TO '" + (permissions ? 'on' : 'off') + "';");
    try {
      return (await db.query<{ result: {
        changes?: { key: string; quantity: number; wastage_percent: number; operation: string; unit_name: string }[];
        proof?: unknown; changed_rows?: number;
      } }>('SELECT public.copy_product_components($1,$2,$3,$4::jsonb,$5::jsonb) result',
        [selectedBranch, src, dest, selections == null ? null : JSON.stringify(selections), proof == null ? null : JSON.stringify(proof)])).rows[0].result;
    } finally {
      await db.exec('RESET ROLE');
    }
  }
  const rawAndGroup = ['raw:' + flour,'raw:' + salt,'group:' + prep];

  it('requires fresh previews and rolls back on a later failure', async () => {
    const result = await request(source,destination,rawAndGroup);
    await db.query('UPDATE public.recipe_items SET quantity=8 WHERE id=$1',[fSource]);
    await expect(request(source,destination,rawAndGroup,result.proof)).rejects.toThrow(/COMPONENT_COPY_REFRESH_REQUIRED/);
    await db.query('UPDATE public.recipe_items SET quantity=6 WHERE id=$1',[fSource]);

    const latest = await request(source,destination,rawAndGroup);
    await db.exec(`CREATE FUNCTION public.fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'TEST_AUDIT_STOP'; END$$;
      CREATE TRIGGER fail_audit BEFORE INSERT ON public.audit_log FOR EACH ROW EXECUTE FUNCTION public.fail_audit();`);
    await expect(request(source,destination,rawAndGroup,latest.proof)).rejects.toThrow(/TEST_AUDIT_STOP/);
    await db.exec('DROP TRIGGER fail_audit ON public.audit_log;');
    expect((await db.query('SELECT quantity::int FROM public.recipe_items WHERE id=$1',[fTarget])).rows[0]).toEqual({ quantity: 1 });
    expect((await db.query('SELECT quantity::int FROM public.product_unit_links WHERE id=$1',[gTarget])).rows[0]).toEqual({ quantity: 1 });
  });

  it('updates only selected quantities, converts yield exactly, and preserves existing row identities and metadata', async () => {
    const preview = await request(source,destination,rawAndGroup);
    expect(preview.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'raw:' + flour, quantity: 3, unit_name: 'g', wastage_percent: 12, operation: 'replace' }),
      expect.objectContaining({ key: 'raw:' + salt, quantity: 1, wastage_percent: 5, operation: 'add' }),
      expect.objectContaining({ key: 'group:' + prep, quantity: 3, operation: 'replace' }),
    ]));
    expect(await request(source,destination,rawAndGroup,preview.proof)).toMatchObject({ changed_rows: 3 });
    expect((await db.query('SELECT id,quantity::int,wastage_percent::int,note FROM public.recipe_items WHERE id IN ($1,$2,$3) ORDER BY id',
      [fSource,fTarget,oilTarget])).rows).toEqual([
      { id:fSource,quantity:6,wastage_percent:15,note:'source note' },
      { id:fTarget,quantity:3,wastage_percent:12,note:'keep target note' },
      { id:oilTarget,quantity:8,wastage_percent:4,note:'untouched' },
    ]);
    expect((await db.query('SELECT id,quantity::int FROM public.product_unit_links WHERE id=$1',[gTarget])).rows[0]).toEqual({ id:gTarget,quantity:3 });
    expect((await db.query('SELECT count(*)::int AS n FROM public.product_unit_links WHERE product_id=$1 AND unit_id=$2 AND quantity=6',[destination,spare])).rows[0]).toEqual({ n:1 });
    expect((await db.query('SELECT yield_quantity::int,version FROM public.recipes WHERE id=$1',[targetRecipe])).rows[0]).toEqual({yield_quantity:1,version:2});
    const replay = await request(source,destination,rawAndGroup);
    expect(replay.changes?.every((row) => row.operation === 'unchanged')).toBe(true);
    expect(await request(source,destination,rawAndGroup,replay.proof)).toMatchObject({changed_rows:0});
    expect((await db.query('SELECT count(*)::int AS n FROM public.audit_log WHERE entity_id=$1',[destination])).rows[0]).toEqual({n:1});
  });

  it('rejects wrong branch, duplicate selection, missing capabilities and mixed legacy composition', async () => {
    await expect(request(source,otherProduct,['raw:'+flour])).rejects.toThrow(/COMPONENT_COPY_PRODUCT_NOT_AVAILABLE/);
    await expect(request(otherProduct,null,null,null,true,other)).rejects.toThrow(/COMPONENT_COPY_DENIED/);
    await expect(request(source,destination,['raw:'+flour,'raw:'+flour])).rejects.toThrow(/INVALID_COMPONENT_SELECTION/);
    await expect(request(source,destination,['raw:'+flour],null,false)).rejects.toThrow(/COMPONENT_COPY_RECIPE_DENIED/);
    await expect(request(source,destination,['group:'+prep],null,false)).rejects.toThrow(/COMPONENT_COPY_GROUP_DENIED/);
    await expect(request(legacySource,destination,['product:'+stockPart])).rejects.toThrow(/COMPONENT_COPY_MIXED_LEGACY/);
    await expect(request(legacySource,stockPart,['product:'+stockPart])).rejects.toThrow(/COMPONENT_COPY_CYCLE/);
    const legacy = await request(legacySource,legacyTarget,['product:'+stockPart],null,false);
    expect(await request(legacySource,legacyTarget,['product:'+stockPart],legacy.proof,false)).toMatchObject({changed_rows:1});
  });

  it('rejects non-exact yield conversion and inactive target recipes', async () => {
    await db.query('UPDATE public.recipes SET yield_quantity=7 WHERE id=$1',[sourceRecipe]);
    await expect(request(source,destination,['raw:'+flour])).rejects.toThrow(/COMPONENT_COPY_YIELD_PRECISION/);
    await db.query('INSERT INTO public.recipes(product_id,branch_id,name,yield_quantity,is_active) VALUES ($1,$2,$3,1,false)',[empty,branch,'Archived']);
    await expect(request(source,empty,['raw:'+flour])).rejects.toThrow(/COMPONENT_COPY_INACTIVE_TARGET_RECIPE/);
    await db.query('DELETE FROM public.recipes WHERE product_id=$1',[empty]);
    const fresh = await request(source,empty,['raw:'+flour]);
    expect(fresh.changes?.[0]).toMatchObject({quantity:6,wastage_percent:15,operation:'add'});
    expect(await request(source,empty,['raw:'+flour],fresh.proof)).toMatchObject({changed_rows:1});
    expect((await db.query('SELECT yield_quantity::int FROM public.recipes WHERE product_id=$1',[empty])).rows[0]).toEqual({yield_quantity:7});
  });
});
