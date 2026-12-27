// @vitest-environment node
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

const migration=readFileSync('supabase/migrations/20261227130449_company_landing_content.sql','utf8');
const rollback=readFileSync('scripts/db/rollback/20261227130449_company_landing_content_reverse.sql','utf8');
const admin='00000000-0000-0000-0000-000000000001';
const owner='00000000-0000-0000-0000-000000000002';
const disabled='00000000-0000-0000-0000-000000000003';

it('publishes only validated marketing content; isolated RLS, role and revision checks',async()=>{
  const db=new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE SCHEMA private;
      REVOKE ALL ON SCHEMA private FROM PUBLIC,anon;
      GRANT USAGE ON SCHEMA private TO authenticated,service_role;
      GRANT USAGE ON SCHEMA auth TO authenticated,anon;
      CREATE TABLE public.users(id uuid primary key,role text,is_active boolean);
      INSERT INTO public.users VALUES ('${admin}','super_admin',true),('${owner}','owner',true),('${disabled}','super_admin',false);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('test.actor',true),'')::uuid$$;
      CREATE FUNCTION public.is_pos_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$SELECT EXISTS(SELECT 1 FROM public.users u WHERE u.id=auth.uid() AND u.is_active AND u.role='super_admin')$$;
      REVOKE ALL ON FUNCTION public.is_pos_admin() FROM PUBLIC,anon;
      GRANT EXECUTE ON FUNCTION public.is_pos_admin() TO authenticated,service_role;
    `);
    await db.exec(migration);
    await db.exec(rollback);
    await db.exec(migration);
    const actor=async(role:'anon'|'authenticated',id='')=>{
      await db.exec('RESET ROLE');
      await db.query("SELECT set_config('test.actor',$1,false)",[id]);
      await db.exec('SET ROLE '+role);
    };
    const read=async()=>(await db.query<{value:unknown}>('SELECT public.get_company_landing_content() value')).rows[0].value;
    const publish=async(content:unknown,rev:number)=>(await db.query<{version:number}>('SELECT public.publish_company_landing_content($1::jsonb,$2) version',[JSON.stringify(content),rev])).rows[0].version;
    await actor('anon');
    expect(await read()).toEqual({revision:0,content:{}});
    await expect(publish({'ar.hero.line1':'New'},0)).rejects.toThrow();
    await expect(db.exec("SELECT private.publish_company_landing_content('{}',0)")).rejects.toThrow(/permission denied/);
    for(const id of [owner,disabled,'']){
      await actor('authenticated',id);
      await expect(publish({'ar.hero.line1':'Not published'},0)).rejects.toThrow(/FORBIDDEN/);
      expect(await read()).toEqual({revision:0,content:{}});
    }
    await actor('authenticated',admin);
    for(const value of [{'branch.id':'not public'},{'ar.hero.line1':' '},{'image.about':'https://other.example/photo.jpg'},{'image.about':'data:image/svg+xml;base64,AAAA'},{'ar.hero.line1':123},{'ar.hero.line1':'x'.repeat(601)},{'image.about':'data:image/jpeg;base64,'+'A'.repeat(90000)},{'image.about':'data:image/jpeg;base64,/9j/AAAA'}]){
      await expect(publish(value,0)).rejects.toThrow(/INVALID_LANDING_CONTENT/);
    }
    await expect(db.exec("UPDATE public.company_landing_content SET content='{}',revision=revision+1 WHERE id=1")).rejects.toThrow(/permission denied/);
    const content={'ar.hero.line1':'نص جديد','en.hero.line1':'New heading','image.about':'data:image/jpeg;base64,/9j/4P/Z'};
    // Minimal signature fixture, not a rendered marketing image.
    expect(await publish(content,0)).toBe(1);
    await expect(publish({'ar.hero.line1':'stale'},0)).rejects.toThrow(/LANDING_CONFLICT/);
    await actor('anon');
    expect(await read()).toEqual({revision:1,content});
    await actor('authenticated',owner);
    await expect(db.exec("UPDATE public.company_landing_content SET content='{}',revision=revision+1 WHERE id=1")).rejects.toThrow(/permission denied/);
    expect(await read()).toEqual({revision:1,content});
    await actor('authenticated',admin);
    expect(await publish({},1)).toBe(2);
    expect(await read()).toEqual({revision:2,content:{}});
    await db.exec('RESET ROLE');
    await expect(db.exec(rollback)).rejects.toThrow(/LANDING_CONTENT_ROLLBACK_REVIEW_REQUIRED/);
  } finally {await db.close();}
},30_000);
