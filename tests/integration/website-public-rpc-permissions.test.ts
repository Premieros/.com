import {randomUUID} from 'node:crypto';
import {Client} from 'pg';
import {describe,expect,it} from 'vitest';

const url=process.env.SUPABASE_DB_URL;
const isLocal=Boolean(url&&['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname));

(isLocal?describe:describe.skip)('Website public RPC execution boundaries',()=>{
 it('allows intended public reads without allowing anonymous writes or internal QR scope access',async()=>{
  const db=new Client({connectionString:url});
  await db.connect();
  try{
   const acl=await db.query<{contact:boolean;support:boolean;content:boolean;write_text:boolean;write_links:boolean;internal_scope:boolean;auth_settings:boolean;auth_save:boolean}>(`
    select has_function_privilege('anon','qr_private.branch_contact_links(uuid)','EXECUTE') contact,
    has_function_privilege('anon','qr_private.customer_support_qr_branch(text)','EXECUTE') support,
    has_function_privilege('anon','qr_private.branch_website_content_public(uuid)','EXECUTE') content,
    has_function_privilege('anon','qr_private.branch_website_content_save(uuid,jsonb,integer)','EXECUTE') write_text,
    has_function_privilege('anon','public.branch_website_links_save(uuid,jsonb)','EXECUTE') write_links,
    has_function_privilege('anon','qr_private.guest_scope(text,text)','EXECUTE') internal_scope,
    has_function_privilege('authenticated','qr_private.branch_website_content_settings(uuid)','EXECUTE') auth_settings,
    has_function_privilege('authenticated','qr_private.branch_website_content_save(uuid,jsonb,integer)','EXECUTE') auth_save
   `);
   expect(acl.rows[0]).toEqual({contact:true,support:true,content:true,write_text:false,write_links:false,internal_scope:false,auth_settings:true,auth_save:true});
   await db.query('set role anon');
   const branch=randomUUID();
   const reads=await db.query<{links:object;content:object}>('select public.branch_contact_links($1) links,public.branch_website_content_public($1) content',[branch]);
   expect(reads.rows[0]).toEqual({links:{},content:{}});
   await expect(db.query("select public.customer_support_qr_branch('invalid')")).rejects.toThrow('QR_LINK_INVALID');
   await expect(db.query("select public.branch_website_content_save($1,'{}'::jsonb,0)",[branch])).rejects.toThrow('permission denied');
   await expect(db.query("select public.branch_website_links_save($1,'{}'::jsonb)",[branch])).rejects.toThrow('permission denied');
  }finally{await db.end();}
 });
});
