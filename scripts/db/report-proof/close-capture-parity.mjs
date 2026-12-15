import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
if (process.env.GITHUB_ACTIONS!=='true' || process.env.GITHUB_REF_NAME!=='work/historical-dashboard-read-proof') throw new Error('Use only the dedicated disposable runner');
let connect;
{
  const { default: pg } = await import('pg');
  connect=async()=>{
    const client=new pg.Client({host:'127.0.0.1',port:55473,user:'fixture_owner',database:'postgres',
      password:'dedicated_test_only',ssl:false,statement_timeout:10000,application_name:'premier-report-fixture'});
    await client.connect();
    return {query:client.query.bind(client),exec:client.query.bind(client),close:client.end.bind(client)};
  };
}
const db=await connect();
const identity=await db.query("SELECT current_user AS current_user,current_database() AS current_database,current_setting('server_version_num')::int AS version");
assert.deepEqual(identity.rows.map(r=>[r.current_user,r.current_database,Math.floor(r.version/10000)]),[['fixture_owner','postgres',17]]);
async function competingWrite(sql,params,expected) {
  if (!connect) return db.query(sql,params);
  const other=await connect();
  let second;
  try {
    await db.exec('BEGIN');
    const first=await db.query(sql,params);
    assert.equal(first.rows.length,expected);
    second=other.query(sql,params);
    second.catch(()=>{});
    let sawLock=false;
    for(let i=0;i<100;i++){
      const res=await db.query("SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name='premier-report-fixture' AND wait_event_type='Lock' AND state='active' AND pid<>pg_backend_pid()) AS waiting");
      if(res.rows[0].waiting){sawLock=true;break;}
      await new Promise(r=>setTimeout(r,15));
      // Clear PostgreSQL's transaction-local statistics snapshot.
      await db.query('SELECT pg_stat_clear_snapshot()');
    }
    assert.ok(sawLock,'other writer must actually overlap');
    await db.exec('COMMIT');
    assert.equal((await second).rows.length,0,'only one overlapping writer records a revision');
    return first;
  } finally {
    await db.exec('ROLLBACK');
    if(second) await second.catch(()=>{});
    await other.close();
  }
}
const b='11111111-1111-4111-8111-111111111111', foreign='22222222-2222-4222-8222-222222222222';
const start='2026-12-14 03:00:00+02', end='2026-12-15 03:00:00+02';
const cut='2026-12-14 10:10:00.000123+02';
try {
await db.exec(`
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE snapshot_reader;
CREATE TABLE sales(id int PRIMARY KEY, invoice_number text, branch_id uuid, created_at timestamptz,
 order_type text,total numeric,paid_amount numeric,payment_method text,refunded_amount numeric,discount_amount numeric);
CREATE TABLE sale_payments(sale_id int,branch_id uuid,payment_method text,amount numeric,refunded_amount numeric);
CREATE TABLE sale_items(sale_id int,product_id int,quantity numeric,refunded_quantity numeric);
CREATE TABLE products(id int PRIMARY KEY,name text);
INSERT INTO sales VALUES
 (1,'1','${b}','2026-12-14 02:59:59.999999+02',null,500,500,'cash',0,0),
 (2,'2','${b}','${start}',null,100,75,'CASH',10,3),
 (3,'3','${b}','${cut}',null,125,70,'cash',5,2.25),
 (4,'4','${b}','${cut}',null,20,20,'CARD',0,0),
 (5,'5','${b}','2026-12-14 10:10:00.000124+02',null,39,38,'CASH',3,1),
 (6,'6','${b}','2026-12-15 02:59:59.999999+02',null,40,20,null,0,0),
 (7,'7','${b}','${end}',null,500,250,'cash',0,0),
 (8,'8','${foreign}','${cut}',null,900,900,'cash',0,0),
 (9,'9','${b}','${cut}',null,2,0,'card',4,0),
 (10,'10','${b}','2026-12-14 11:45:00+02',null,0,0,'cash',0,0);
INSERT INTO sale_payments VALUES (3,null,'CARD',90,10),(3,'${b}','CASH',30,3),(9,null,'Card',2,4);
CREATE TABLE sealed_close(org int,branch uuid,starts timestamptz,ends timestamptz,PRIMARY KEY(org,branch,starts),CHECK(starts<ends));
CREATE TABLE saved_revision(org int,branch uuid,starts timestamptz,version int,revision int,event text,asof timestamptz,
 PRIMARY KEY(org,branch,starts,version,revision),UNIQUE(org,branch,event),
 FOREIGN KEY(org,branch,starts) REFERENCES sealed_close(org,branch,starts));
CREATE TABLE saved_point(org int,branch uuid,starts timestamptz,version int,revision int,at timestamptz,
 orders bigint,sales numeric,returns numeric,discounts numeric,payments numeric,methods jsonb,
 PRIMARY KEY(org,branch,starts,version,revision,at),
 FOREIGN KEY(org,branch,starts,version,revision) REFERENCES saved_revision);
CREATE TABLE fixture_access(actor text,org int,branch uuid,visible_from timestamptz,PRIMARY KEY(actor,org,branch));
INSERT INTO fixture_access VALUES ('owner',1,'${b}','${start}'),('limited',1,'${b}','${cut}'),('other',2,'${foreign}','${start}');
INSERT INTO sealed_close VALUES(1,'${b}','${start}','${end}'),(2,'${foreign}','${start}','${end}');
ALTER TABLE fixture_access ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_scope ON fixture_access TO snapshot_reader USING(actor=current_setting('fixture.actor',true));
ALTER TABLE sealed_close ENABLE ROW LEVEL SECURITY;
ALTER TABLE saved_revision ENABLE ROW LEVEL SECURITY;
ALTER TABLE saved_point ENABLE ROW LEVEL SECURITY;
CREATE POLICY scoped_close ON sealed_close TO snapshot_reader USING(EXISTS(SELECT 1 FROM fixture_access a WHERE (a.org,a.branch)=(sealed_close.org,sealed_close.branch)));
CREATE POLICY scoped_revision ON saved_revision TO snapshot_reader USING(EXISTS(SELECT 1 FROM fixture_access a WHERE (a.org,a.branch)=(saved_revision.org,saved_revision.branch)));
CREATE POLICY scoped_point ON saved_point TO snapshot_reader USING(EXISTS(SELECT 1 FROM fixture_access a WHERE (a.org,a.branch)=(saved_point.org,saved_point.branch) AND at>=a.visible_from));
GRANT SELECT ON fixture_access,sealed_close,saved_revision,saved_point TO snapshot_reader;
`);
await db.exec(await readFile(new URL('../../../supabase/migrations/20260928161500_dashboard_sales_snapshot.sql',import.meta.url),'utf8'));
const capture=`
WITH revision AS (
 INSERT INTO saved_revision
 SELECT org,branch,starts,1,0,$4,$5::timestamptz FROM sealed_close WHERE org=$1 AND branch=$2 AND starts=$3 AND $5::timestamptz>=ends
 ON CONFLICT DO NOTHING RETURNING *
), source AS MATERIALIZED (
 SELECT s.*, r.org,r.starts,r.version,r.revision FROM revision r JOIN sealed_close c USING(org,branch,starts)
 JOIN sales s ON s.branch_id=r.branch AND s.created_at>=c.starts AND s.created_at<c.ends
), pay AS (
 SELECT s.created_at,coalesce(p.branch_id,s.branch_id) branch,lower(coalesce(p.payment_method,'other')) method,
 greatest(coalesce(p.amount,0)-coalesce(p.refunded_amount,0),0) amount FROM source s JOIN sale_payments p ON p.sale_id=s.id
 UNION ALL
 SELECT s.created_at,s.branch_id,lower(coalesce(s.payment_method,'other')),greatest(coalesce(s.paid_amount,0)-coalesce(s.refunded_amount,0),0)
 FROM source s WHERE NOT EXISTS(SELECT 1 FROM sale_payments p WHERE p.sale_id=s.id)
), pay_points AS (
 SELECT created_at,sum(total) amount,jsonb_agg(jsonb_build_object('branch_id',branch,'method',method,'total',total,'count',n)) FILTER(WHERE n>0) methods
 FROM (SELECT created_at,branch,method,sum(amount) total,count(*) FILTER(WHERE amount>0) n FROM pay GROUP BY 1,2,3) p GROUP BY 1
)
INSERT INTO saved_point
SELECT s.org,s.branch_id,s.starts,s.version,s.revision,s.created_at,count(*),
 sum(greatest(coalesce(s.total,0)-coalesce(s.refunded_amount,0),0)),sum(coalesce(s.refunded_amount,0)),
 sum(coalesce(s.discount_amount,0)),coalesce(p.amount,0),coalesce(p.methods,'[]')
FROM source s LEFT JOIN pay_points p USING(created_at)
GROUP BY s.org,s.branch_id,s.starts,s.version,s.revision,s.created_at,p.amount,p.methods RETURNING at
`;
assert.equal((await db.query(capture,[1,b,start,'close-1','2026-12-15 02:59:59+02'])).rows.length,0,'no early close');
assert.equal((await competingWrite(capture,[1,b,start,'close-1',end],5)).rows.length,5);
assert.equal((await db.query(capture,[1,b,start,'close-1',end])).rows.length,0,'replay does not recapture');
await db.query(capture,[2,foreign,start,'close-2',end]);
const read=`
WITH eligible AS (
 SELECT r.org,r.branch,r.starts,r.version,r.revision
 FROM sealed_close c JOIN fixture_access a USING(org,branch) JOIN saved_revision r USING(org,branch,starts)
 WHERE c.org=$1 AND c.branch=$2 AND c.starts=$3 AND c.starts<=$4 AND c.ends>$5
 AND $4::timestamptz<=$5::timestamptz AND r.version=1 AND r.asof<=$6
 ORDER BY r.revision DESC LIMIT 1
), pts AS MATERIALIZED (
 SELECT p.* FROM eligible e JOIN saved_point p USING(org,branch,starts,version,revision) WHERE p.at BETWEEN $4 AND $5
), summary AS (
 SELECT jsonb_build_object('orders',coalesce(sum(orders),0),'sales',coalesce(sum(sales),0),'payments',coalesce(sum(payments),0),
 'returns',coalesce(sum(returns),0),'discounts',coalesce(sum(discounts),0)) AS previous FROM pts
), timeseries AS (
 SELECT to_char(date_trunc('hour',at AT TIME ZONE 'Africa/Cairo'),'YYYY-MM-DD"T"HH24:00:00') AS bucket,sum(sales) AS sales FROM pts GROUP BY 1
), methods AS (
 SELECT m.branch_id,m.method,sum(m.total) total,sum(m.count) count FROM pts
 CROSS JOIN LATERAL jsonb_to_recordset(pts.methods) m(branch_id uuid,method text,total numeric,count bigint) GROUP BY 1,2
)
SELECT previous,coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY bucket) FROM timeseries t),'[]') AS previous_series,
 coalesce((SELECT jsonb_agg(to_jsonb(m) ORDER BY total DESC,branch_id,method) FROM methods m),'[]') AS previous_payment_methods
FROM summary WHERE EXISTS(SELECT 1 FROM eligible)
`;
const baseline=async(a,z)=>(await db.query("SELECT get_dashboard_sales_snapshot($1,$2,$2,$3,$4,'hour','Africa/Cairo') s",[b,end,a,z])).rows[0].s;
const normalize=({previous,previous_series,previous_payment_methods})=>({previous,previous_series,previous_payment_methods:[...previous_payment_methods].sort((a,b)=>a.method.localeCompare(b.method))});
const ranges=[[start,cut],[start,'2026-12-15 02:59:59.999999+02'],[cut,cut],['2026-12-14 04:00+02','2026-12-14 05:00+02'],['2026-12-14 10:10:00.000124+02','2026-12-14 11:45+02']];
const expected=await Promise.all(ranges.map(([a,z])=>baseline(a,z)));
const owner=async actor=>{await db.exec('RESET ROLE');await db.query("SELECT set_config('fixture.actor',$1,false)",[actor]);await db.exec('SET ROLE snapshot_reader');};
const saved=async(a,z,org=1,branch=b,asof=end)=>(await db.query(read,[org,branch,start,a,z,asof])).rows[0];
await owner('owner');
for(let i=0;i<ranges.length;i++) assert.deepEqual(normalize(await saved(...ranges[i])),normalize(expected[i]));
assert.equal(await saved(start,end),undefined,'mixed/open boundary is not a saved interval');
assert.equal(await saved(start,cut,2,foreign),undefined,'cross tenant denied');
await assert.rejects(()=>db.query('SELECT id FROM sales'),'saved reader has no invoice-table privilege');
await assert.rejects(()=>db.exec('DELETE FROM saved_point'),'no saved-row writes for reader');
await owner('limited');
assert.deepEqual(normalize(await saved(start,cut)),normalize(expected[2]));
await db.exec('RESET ROLE');
// Demonstrate the legacy live join changes when collection is recorded after close.
await db.query("INSERT INTO sale_payments VALUES (3,$1,'cash',8.50,0)",[b]);
const afterCollection=await baseline(start,cut);
assert.equal(afterCollection.previous.payments,expected[0].previous.payments+8.50);
await owner('owner');
assert.deepEqual(normalize(await saved(start,cut)),normalize(expected[0]));
await db.exec('RESET ROLE');
// Model an approved event, not automatic publication of the live change. Copying
// points makes as-of behavior explicit in this test; not a production storage design.
const revisedAt='2026-12-15 09:10+02';
const correction=`
WITH next AS (
 INSERT INTO saved_revision
 SELECT p.org,p.branch,p.starts,p.version,p.revision+1,$4,$5::timestamptz FROM saved_revision p
 WHERE p.org=$1 AND p.branch=$2 AND p.starts=$3 AND p.version=1 AND p.revision=0 AND p.asof<$5
 AND EXISTS(SELECT 1 FROM saved_point s WHERE (s.org,s.branch,s.starts,s.version,s.revision,s.at)=(p.org,p.branch,p.starts,p.version,p.revision,$6::timestamptz))
 ON CONFLICT DO NOTHING RETURNING *
)
INSERT INTO saved_point
SELECT p.org,p.branch,p.starts,p.version,n.revision,p.at,p.orders,p.sales,p.returns,p.discounts,
 p.payments+CASE WHEN p.at=$6 THEN 8.50 ELSE 0 END,
 p.methods||CASE WHEN p.at=$6 THEN jsonb_build_array(jsonb_build_object('branch_id',p.branch,'method','cash','total',8.50,'count',1)) ELSE '[]'::jsonb END
FROM next n JOIN saved_point p USING(org,branch,starts,version) WHERE p.revision=n.revision-1 RETURNING at
`;
const event=[1,b,start,'approved-collection-fixture',revisedAt,cut];
assert.equal((await competingWrite(correction,event,5)).rows.length,5);
assert.equal((await db.query(correction,event)).rows.length,0);
await owner('owner');
assert.deepEqual(normalize(await saved(start,cut,1,b,revisedAt)),normalize(afterCollection));
assert.deepEqual(normalize(await saved(start,cut)),normalize(expected[0]));
console.log('PASS: close-gated capture, idempotent replay, PostgreSQL microsecond boundary, exact orders/sales/payments/refunds/discounts + hourly and payment methods, empty/foreign/mixed coverage, restricted history, no reader sales access, immutable close versus later collection and replay-safe explicit revision');
  if(connect) console.log('PASS: independent PostgreSQL sessions observed lock contention on close capture and correction; each committed once');
} finally { await db.close(); }
