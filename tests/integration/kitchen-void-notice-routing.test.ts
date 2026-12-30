import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, it } from 'vitest';
const url = process.env.SUPABASE_DB_URL;
const local = !!url && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
(local ? describe : describe.skip)('approved VOID notice routing on canonical schema', () => {
    const db = new Client({ connectionString: url });
    const q = (s: string, v: unknown[] = []) => (db.query(s, v));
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
    it('preserves authorized voids and routes each NEW notice once with a real template and master switch', async () => {
        await q('begin');
        try {
            assert.equal((await one("select has_function_privilege('anon','public.enqueue_kitchen_void_print()','execute') ok")).ok, false);
            assert.equal((await one("select has_function_privilege('authenticated','public.enqueue_kitchen_void_print()','execute') ok")).ok, false);
            const c = await make(await fixture('cloud'));
            await auth(db, c.admin);
            const prep = (await one("select public.desktop_portable_mobile_claim($1,'bar') r", [c.branch])).r.job;
            assert.ok(prep?.id);
            await q("select public.desktop_portable_mobile_ack($1,$2,$3,'accepted')", [c.branch, prep.id, prep.claimId]);
            await q('reset role');
            await cancel(c, 1);
            const notice = await one("select id,payload from public.cloud_print_jobs where branch_id=$1 and payload->>'event'='kitchen_void'", [c.branch]);
            assert.ok(notice.id);
            assert.equal(notice.payload.template.storeName, 'CI branch');
            assert.match(notice.payload.template.items[0].name, /VOID/);
            assert.equal(notice.payload.template.items[0].qty, '1');
            assert.match(notice.payload.template.items[0].notes, /CI void only/);
            await auth(db, c.admin);
            const cv = (await one("select public.desktop_portable_mobile_claim($1,'bar') r", [c.branch])).r.job;
            assert.equal(cv.id, notice.id);
            assert.match(cv.template.title, /VOID/);
            await q("select public.desktop_portable_mobile_ack($1,$2,$3,'accepted')", [c.branch, cv.id, cv.claimId]);
            assert.equal((await one("select public.desktop_portable_mobile_claim($1,'bar') r", [c.branch])).r.job, null);
            await q('reset role');
            console.log('PASS real cloud portable receives distinct VOID template and ACK once');
            for (const mode of ['cloud', 'native', 'exact'] as const) {
                const off = await fixture(mode);
                await q('update public.branch_settings set kitchen_receipt_print_enabled=false where branch_id=$1', [off.branch]);
                const o = await make(off);
                assert.deepEqual(o.send.branch_print_stations, []);
                await cancel(o, 1);
                assert.equal((await one('select count(*)::int n from public.cloud_print_jobs where branch_id=$1', [off.branch])).n, 0);
                assert.equal((await one('select count(*)::int n from premier_native_print.exact_station_jobs where branch_id=$1', [off.branch])).n, 0);
                assert.equal((await one('select count(*)::int n from public.order_kitchen_voids where order_id=$1', [o.order])).n, 1);
                console.log('PASS master OFF ' + mode + ' no ticket and actual void still recorded');
            }
            const e = await make(await fixture('exact'));
            await auth(db, e.admin);
            const ep = (await one('select public.desktop_portable_exact_station_claim($1,array[$2::uuid]) r', [e.branch, e.station])).r.job;
            await q("select public.desktop_portable_exact_station_ack($1,$2,$3,'accepted')", [e.branch, ep.id, ep.claimId]);
            await q('reset role');
            await cancel(e, 1);
            assert.equal((await one('select count(*)::int n from public.cloud_print_jobs where branch_id=$1', [e.branch])).n, 0);
            const ev = await one("select id,template from premier_native_print.exact_station_jobs where branch_id=$1 and event_key like 'kitchen-void:%'", [e.branch]);
            assert.match(ev.template.items[0].name, /VOID/);
            await auth(db, e.admin);
            const ec = (await one('select public.desktop_portable_exact_station_claim($1,array[$2::uuid]) r', [e.branch, e.station])).r.job;
            assert.equal(ec.id, ev.id);
            await q("select public.desktop_portable_exact_station_ack($1,$2,$3,'accepted')", [e.branch, ec.id, ec.claimId]);
            assert.equal((await one('select public.desktop_portable_exact_station_claim($1,array[$2::uuid]) r', [e.branch, e.station])).r.job, null);
            await q('reset role');
            console.log('PASS exact station receives VOID alone, ACK once, no parallel cloud copy');
            const n = await make(await fixture('native'));
            await auth(db, n.manager);
            const np = (await one('select public.desktop_print_claim($1,$2) r', [n.branch, n.device])).r.job;
            assert.ok(np.ticketId);
            await q("select public.desktop_print_ack($1,$2,$3,$4,'accepted',null)", [n.branch, n.device, np.ticketId, np.claimId]);
            await q('reset role');
            await cancel(n, 1);
            const vn = await one("select id from public.cloud_print_jobs where branch_id=$1 and payload->>'event'='kitchen_void'", [n.branch]);
            assert.equal((await one('select count(*)::int n from premier_native_print.tickets where job_id=$1', [vn.id])).n, 1);
            await auth(db, n.manager);
            const nc = (await one('select public.desktop_print_claim($1,$2) r', [n.branch, n.device])).r.job;
            assert.equal(nc.ticketId, vn.id);
            assert.match(nc.items[0].name, /VOID/);
            assert.match(nc.items[0].note, /CI void only/);
            assert.equal(nc.items[0].quantity, 1);
            await q("select public.desktop_print_ack($1,$2,$3,$4,'accepted',null)", [n.branch, n.device, nc.ticketId, nc.claimId]);
            assert.equal((await one('select public.desktop_print_claim($1,$2) r', [n.branch, n.device])).r.job, null);
            await q('reset role');
            console.log('PASS native legacy sidecar receives explicit VOID item marker/note, ACK once');
            const b = await fixture('native');
            await q('update public.branch_settings set remote_kitchen_print_enabled=false where branch_id=$1', [b.branch]);
            const bo = await make(b);
            assert.equal((await one('select count(*)::int n from public.cloud_print_jobs where branch_id=$1', [b.branch])).n, 0);
            await cancel(bo, 1);
            assert.equal((await one("select count(*)::int n from public.cloud_print_jobs where branch_id=$1 and payload->>'event'='kitchen_void'", [b.branch])).n, 1);
            assert.equal((await one('select count(*)::int n from premier_native_print.tickets where branch_id=$1', [b.branch])).n, 0);
            console.log('PASS remote OFF preserves single legacy VOID notice without new native sidecar, no physical browser delivery claim');
            const m = await make(await fixture('cloud'));
            await q('update public.products set category_id=null where id=$1', [m.product]);
            await cancel(m, 1);
            assert.equal((await one("select count(*)::int n from public.cloud_print_jobs where branch_id=$1 and payload->>'event'='kitchen_void'", [m.branch])).n, 0);
            assert.equal((await one("select count(*)::int n from public.audit_log where branch_id=$1 and action='KITCHEN_VOID_PRINT_ROUTE_MISSING'", [m.branch])).n, 1);
            console.log('PASS missing active route audit, no guessed route and business void succeeds');
            await auth(db, c.admin);
            const repeat = (await one("select public.cancel_sent_order_item_exact($1,$2,1,'CI retry') r", [c.order, c.line])).r;
            assert.equal(repeat.success, false);
            await q('reset role');
            assert.equal((await one("select count(*)::int n from public.cloud_print_jobs where branch_id=$1 and payload->>'event'='kitchen_void'", [c.branch])).n, 1);
            console.log('PASS repeated real void refuses and no duplicate notice');
            // An uncertain physical submission must not create a second cancellation ticket.
            const u = await make(await fixture('cloud'));
            await auth(db, u.admin);
            const up = (await one("select public.desktop_portable_mobile_claim($1,'bar') r", [u.branch])).r.job;
            await q("select public.desktop_portable_mobile_ack($1,$2,$3,'accepted')", [u.branch, up.id, up.claimId]);
            await q('reset role');
            await cancel(u, 1);
            await auth(db, u.admin);
            const uv = (await one("select public.desktop_portable_mobile_claim($1,'bar') r", [u.branch])).r.job;
            assert.match(uv.template.title, /VOID/);
            await q("select public.desktop_portable_mobile_ack($1,$2,$3,'unknown')", [u.branch, uv.id, uv.claimId]);
            assert.equal((await one("select public.desktop_portable_mobile_claim($1,'bar') r", [u.branch])).r.job, null);
            await q('reset role');
            assert.equal((await one("select count(*)::int n from public.cloud_print_jobs where branch_id=$1 and payload->>'event'='kitchen_void'", [u.branch])).n, 1);
            assert.equal((await one('select status from public.cloud_print_jobs where id=$1', [uv.id])).status, 'failed');
            await q('rollback');
        }
        catch (e) {
            await q('rollback');
            throw e;
        }
    });
});
