import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

const connectionString = process.env.SUPABASE_DB_URL;
const local = !!connectionString && ['localhost','127.0.0.1','[::1]'].includes(new URL(connectionString).hostname);
(local ? describe : describe.skip)('Branch customer support contact privacy', () => {
  it('saves identity exactly once, follows by recovery code without PII, and isolates staff by permissions and branch', async () => {
    const db = new Client({ connectionString });
    await db.connect();
    const [org, home, foreign, owner, cashier] = Array.from({length:5}, () => randomUUID());
    const code = randomUUID().replace(/-/g,'');
    const legacyCode = randomUUID().replace(/-/g,'');
    const otherCode = randomUUID().replace(/-/g,'');
    const q = (sql:string,args:unknown[]=[]) => db.query(sql,args);
    await q('begin');
    try {
      expect((await q('select auth.is_ci_stub() ok')).rows[0].ok).toBe(true);
      await q("select set_config('app.register_branch','on',true)");
      await q("insert into public.organizations(id,name,slug) values($1,'CI Support',$1::uuid::text)",[org]);
      await q("insert into public.branches(id,organization_id,name,is_active) values($1,$3,'CI Support 1',true),($2,$3,'CI Support 2',true)",[home,foreign,org]);
      for (const [id,role] of [[owner,'owner'],[cashier,'cashier']]) {
        const email='ci-support-'+id+'@example.invalid';
        await q('insert into auth.users(id,email) values($1,$2)',[id,email]);
        await q('insert into public.users(id,email,username,full_name,role,branch_id,is_active) values($1,$2,$1::uuid::text,$3,$3,$4,true)',[id,email,role,home]);
      }
      await q("select set_config('app.register_branch','off',true)");
      await q("update public.roles set permissions=permissions||'[\"customers.manage\"]'::jsonb where role='owner'");
      await q("update public.roles set permissions=permissions-'customers.manage' where role='cashier'");
      await q("select qr_private.customer_support_start($1,'inquiry','Legacy message',$2)",[home,legacyCode]);
      const denied = async (sql:string,args:unknown[],error:RegExp) => {
        await q('savepoint denied');
        await expect(q(sql,args)).rejects.toThrow(error);
        await q('rollback to savepoint denied');
      };
      const start = "select public.customer_support_start_with_contact($1,'complaint',$2,$3,$4,$5) code";
      const args = [home,'Synthetic complaint',code,'Fixture Customer','+20 100-000-0000'];
      await q('set local role anon');
      expect((await q(start,args)).rows[0].code).toBe(code);
      expect((await q(start,args)).rows[0].code).toBe(code);
      await denied(start,[home,'Synthetic complaint',code,'Different name','01000000000'],/SUPPORT_CONTACT_CHANGED/);
      await denied(start,[home,'Synthetic complaint',otherCode,'','12'],/INVALID_SUPPORT_CONTACT/);
      await denied(start,[home,'Legacy message',legacyCode,'Fixture Customer','01000000000'],/SUPPORT_CONTACT_CHANGED/);
      await denied('select public.customer_support_staff_list_with_contact($1)',[home],/permission denied/);
      await denied('select customer_phone from qr_private.customer_support_threads',[],/permission denied/);
      const follow = (await q('select public.customer_support_follow($1,$2) result',[home,code])).rows[0].result;
      expect(follow).toHaveLength(1);
      expect(follow[0]).toMatchObject({body:'Synthetic complaint',from_staff:false});
      expect(JSON.stringify(follow)).not.toContain('Fixture Customer');
      expect(JSON.stringify(follow)).not.toContain('+201000000000');
      await denied('select public.customer_support_follow($1,$2)',[foreign,code],/SUPPORT_CODE_INVALID/);
      await q('reset role');
      const signIn = async (id:string) => {
        await q('reset role');
        await q("select set_config('app.user_id',$1,true),set_config('request.jwt.claim.sub',$1,true),set_config('app.jwt',$2,true)",[id,JSON.stringify({sub:id,role:'authenticated'})]);
        await q('set local role authenticated');
      };
      await signIn(owner);
      const staff = (await q('select public.customer_support_staff_list_with_contact($1) result',[home])).rows[0].result;
      expect(staff).toHaveLength(2);
      const recorded = staff.find((row:{latest_message:string})=>row.latest_message==='Synthetic complaint');
      expect(recorded).toMatchObject({customer_name:'Fixture Customer',customer_phone:'+201000000000',kind:'complaint'});
      expect(staff.find((row:{latest_message:string})=>row.latest_message==='Legacy message')).toMatchObject({customer_name:null,customer_phone:null});
      await denied('select public.customer_support_staff_list_with_contact($1)',[foreign],/QR_PERMISSION_DENIED/);
      const replied=(await q("select public.customer_support_staff_thread($1,$2,'Fixture reply') result",[home,recorded.id])).rows[0].result;
      expect(replied).toHaveLength(2);
      await signIn(cashier);
      await denied('select public.customer_support_staff_list_with_contact($1)',[home],/QR_PERMISSION_DENIED/);
      await q('reset role');
      const count=(await q('select count(*)::int n from qr_private.customer_support_threads where branch_id=$1',[home])).rows[0].n;
      expect(count).toBe(2);
      expect((await q('select count(*)::int n from qr_private.customer_support_messages where thread_id=$1',[recorded.id])).rows[0].n).toBe(2);
    } finally { await q('rollback'); await db.end(); }
  });
});
