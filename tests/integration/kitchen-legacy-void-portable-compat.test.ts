import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, it } from 'vitest';
const url = process.env.SUPABASE_DB_URL;
const local = !!url && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
(local ? describe : describe.skip)('legacy text-only VOID portability on canonical schema', () => {
    const db = new Client({ connectionString: url });
    const q = (s: string, v: unknown[] = []) => db.query(s, v);
    const one = async (s: string, v: unknown[] = []) => (await q(s, v)).rows[0];
    beforeAll(async () => { await db.connect(); assert.equal((await one('select auth.is_ci_stub() ok')).ok, true); });
    afterAll(async () => { await db.end(); });
    const auth = async (c: Client, admin: string) => { await c.query("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)", [admin, JSON.stringify({ sub: admin, role: 'authenticated' })]); await c.query('set local role authenticated'); };
    type Mode = 'cloud' | 'native' | 'exact';
    type Fixture = {
        branch: string;
        admin: string;
        manager: string;
        product: string;
        station: string;
        device: string;
        mode: Mode;
    };
    async function fixture(mode: Mode): Promise<Fixture> {
        await q("select set_config('app.user_id','',true),set_config('app.jwt','{}',true)");
        const [org, branch, warehouse, admin, product, category, device, manager] = Array.from({ length: 8 }, () => randomUUID());
        await q("insert into public.organizations(id,name,slug) values($1::uuid,'CI only','ci-'||$1::uuid::text)", [org]);
        await q("insert into public.branches(id,name,is_active,organization_id) values($1,'CI branch',true,$2)", [branch, org]);
        await q("select set_config('app.register_branch','on',true)");
        await q("insert into auth.users(id,email) values($1,$2)", [admin, admin + '@ci.invalid']);
        await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI admin','super_admin',$3,true)", [admin, admin + '@ci.invalid', branch]);
        await q("insert into auth.users(id,email) values($1,$2)", [manager, manager + '@ci.invalid']);
        await q("insert into public.users(id,email,full_name,role,branch_id,is_active) values($1,$2,'CI manager','branch_manager',$3,true)", [manager, manager + '@ci.invalid', branch]);
        await q("update public.roles set permissions=coalesce(permissions,'[]'::jsonb)||'[\"settings.manage\",\"pos.view\",\"pos.print_kitchen\"]'::jsonb where role='branch_manager'");
        await q("select set_config('app.register_branch','off',true),set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)", [admin, JSON.stringify({ sub: admin, role: 'authenticated' })]);
        await q("insert into public.warehouses(id,name,branch_id,is_active,is_default) values($1,'CI WH',$2,true,true)", [warehouse, branch]);
        await q("insert into public.branch_settings(branch_id,tax_enabled,tax_rate,allow_negative_stock,remote_kitchen_print_enabled,kitchen_receipt_print_enabled) values($1,false,0,false,true,true) on conflict(branch_id) do update set remote_kitchen_print_enabled=true,kitchen_receipt_print_enabled=true", [branch]);
        await q("select public.seed_account_mappings($1)", [branch]);
        const station = (await one("select id from public.kitchen_stations where branch_id=$1 and code='drinks' and is_active", [branch])).id;
        await q("insert into public.categories(id,name,branch_id,kitchen_station_id) values($1,'CI prep',$2,$3)", [category, branch, station]);
        await q("insert into public.products(id,name,sku,cost_price,sale_price,wholesale_price,is_active,product_type,branch_id,category_id) values($1,'CI coffee',$2,5,20,20,true,'ready',$3,$4)", [product, 'SKU-' + product, branch, category]);
        const purchase = (await one("select public.process_purchase($1,null,$2,$3,100,0,0,100,100,'cash','completed','CI stock',jsonb_build_array(jsonb_build_object('product_id',$4::text,'quantity',20,'unit_cost',5,'unit_name','piece','batch_number',$5::text))) result", ['PUR-' + product, branch, warehouse, product, 'LOT-' + product])).result;
        assert.equal(purchase.success, true, JSON.stringify(purchase));
        await auth(db, admin);
        if (mode === 'exact') {
            const en = (await one('select public.desktop_portable_enable_exact_station($1,$2) r', [branch, station])).r;
            assert.equal(en.success, true);
        }
        else if (mode === 'native') {
            await q('reset role');
            await auth(db, manager);
            const en = (await one("select public.bind_desktop_print_station($1,$2,'bar','CI printer',80,$3) r", [branch, device, station])).r;
            assert.equal(en.success, true, JSON.stringify(en));
        }
        await q('reset role');
        return { branch, admin, manager, product, station, device, mode };
    }
    async function make(f: Fixture, qty = 1) { await q("select set_config('app.user_id',$1,true),set_config('app.jwt',$2,true)", [f.admin, JSON.stringify({ sub: f.admin, role: 'authenticated' })]); const order = (await one("insert into public.orders(order_number,branch_id,order_type,status,cashier_id,subtotal,total) values($1,$2,'takeaway','open',$3,$4,$4) returning id", ['CI-' + randomUUID(), f.branch, f.admin, qty * 20])).id; const line = (await one('insert into public.order_items(order_id,product_id,quantity,unit_price,total) values($1,$2,$3,20,$4) returning id', [order, f.product, qty, qty * 20])).id; await auth(db, f.admin); const send = (await one('select public.send_to_kitchen_with_branch_print($1,null,true) r', [order])).r; assert.equal(send.success, true, JSON.stringify(send)); await q('reset role'); return { ...f, order, line, send }; }
    const cancel = async (o: Awaited<ReturnType<typeof make>>, qty: number, c = db) => { await auth(c, o.admin); const r = (await c.query('select public.cancel_sent_order_item_exact($1,$2,$3,$4) r', [o.order, o.line, qty, 'CI void only'])).rows[0].r; assert.equal(r.success, true, JSON.stringify(r)); await c.query('reset role'); };
    it('retains unsupported old notices without blocking newer portable tickets', async () => {
        await q('begin');
        try {
            // Save tested current trigger definition; create a real legacy cancellation using exact baseline trigger locally.
            const current = (await one("select pg_get_functiondef('public.enqueue_kitchen_void_print()'::regprocedure) d")).d;
            await q(readFileSync('supabase/migrations/20260919220500_kitchen_void_print_routing.sql', 'utf8'));
            const f = await fixture('cloud');
            const old = await make(f);
            await auth(db, old.admin);
            const prep = (await one("select public.desktop_portable_mobile_claim($1,'bar') r", [old.branch])).r.job;
            await q("select public.desktop_portable_mobile_ack($1,$2,$3,'accepted')", [old.branch, prep.id, prep.claimId]);
            await q('reset role');
            await cancel(old, 1);
            const legacy = await one("select * from public.cloud_print_jobs where branch_id=$1 and payload->>'event'='kitchen_void'", [old.branch]);
            assert.ok(legacy?.id);
            assert.equal(legacy.payload.template, undefined);
            assert.equal(legacy.status, 'pending');
            await q(current);
            const newer = await make(f);
            await auth(db, f.admin);
            const p = (await one("select public.desktop_portable_mobile_claim($1,'bar') r", [f.branch])).r.job;
            assert.ok(p?.id);
            assert.notEqual(p.id, legacy.id);
            assert.equal(p.template.kind, 'kitchen');
            await q("select public.desktop_portable_mobile_ack($1,$2,$3,'accepted')", [f.branch, p.id, p.claimId]);
            await q('reset role');
            await cancel(newer, 1);
            const newVoid = await one("select id,payload from public.cloud_print_jobs where branch_id=$1 and payload->>'event'='kitchen_void' and payload->>'order_id'=$2", [f.branch, newer.order]);
            await auth(db, f.admin);
            const v = (await one("select public.desktop_portable_mobile_claim($1,'bar') r", [f.branch])).r.job;
            assert.equal(v.id, newVoid.id);
            assert.match(v.template.title, /VOID/);
            await q("select public.desktop_portable_mobile_ack($1,$2,$3,'accepted')", [f.branch, v.id, v.claimId]);
            assert.equal((await one("select public.desktop_portable_mobile_claim($1,'bar') r", [f.branch])).r.job, null);
            await q('reset role');
            const after = await one('select * from public.cloud_print_jobs where id=$1', [legacy.id]);
            assert.deepEqual(after, legacy);
            assert.equal((await one('select count(*)::int n from premier_native_print.portable_mobile_claims where job_id=$1', [legacy.id])).n, 0);
            console.log('PASS historical real text-only VOID row byte-for-byte unchanged; newer prep and VOID portable claimed/ACKed');
            // Existing legacy cloud worker can still see its old compatible text-only notice, no forced replay or cleanup.
            await auth(db, f.admin);
            const legacyResult = (await one('select public.claim_cloud_print_jobs($1,$2,12) r', [f.branch, randomUUID()])).r;
            assert.ok(legacyResult.jobs.some((x: {
                id: string;
            }) => x.id === legacy.id));
            await q('reset role');
            console.log('PASS legacy cloud claim protocol unchanged for original row (synthetic transaction only)');
            // Generic malformed kitchen content remains a rejection, not silently hidden by the narrow compatibility guard.
            const malformed = await fixture('cloud');
            await auth(db, malformed.admin);
            const invalid = (await one("select public.enqueue_cloud_kitchen_print($1,'drinks',jsonb_build_object('text','CI malformed generic'),$2) r", [malformed.branch, 'ci-generic-' + randomUUID()])).r;
            assert.equal(invalid.success, true);
            await q('savepoint generic_failure');
            await assert.rejects(q("select public.desktop_portable_mobile_claim($1,'bar') r", [malformed.branch]), (e: unknown) => e instanceof Error && e.message === 'INVALID_PRINT_CONTENT');
            await q('rollback to savepoint generic_failure');
            await q('reset role');
            console.log('PASS unrelated malformed kitchen content still rejected (guard not broadened)');
            await q('rollback');
        }
        catch (e) {
            await q('rollback');
            throw e;
        }
    });
});
