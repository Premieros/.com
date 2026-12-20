'use strict';
// Current permission check, based on the inspected definitions of Premier's
// may_use_branch, user_may_access_branch, can_permission and is_pos_admin.
// No service key, synthetic JWT, set_config(request.jwt.claims), or user data
// returned. The trusted issuer supplies the scope from its registered row.
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const ELIGIBLE_SQL=`SELECT EXISTS (
 SELECT 1 FROM premier_hub_authority.approved_hubs p
 JOIN public.branches b ON b.id=p.branch_id AND b.organization_id=p.organization_id AND b.is_active IS TRUE
 JOIN public.users u ON u.id=p.owner_id AND u.is_active IS TRUE
 JOIN auth.users au ON au.id=u.id AND au.deleted_at IS NULL AND au.is_anonymous IS FALSE
   AND (au.banned_until IS NULL OR au.banned_until<=pg_catalog.statement_timestamp())
 LEFT JOIN public.branches home ON home.id=u.branch_id
 WHERE p.organization_id=$1 AND p.branch_id=$2 AND p.hub_id=$3 AND p.owner_id=$4
   AND p.fingerprint=$5 AND p.epoch=$6 AND p.enabled IS TRUE
   AND (u.role='super_admin' OR u.branch_id=b.id
     OR (u.role='owner' AND home.organization_id=b.organization_id)
     OR (home.id IS NOT NULL AND EXISTS (
       SELECT FROM public.user_branch_access a WHERE a.user_id=u.id AND a.branch_id=b.id
       AND (u.role<>'owner' OR home.organization_id=b.organization_id)
     )))
   AND (u.role='super_admin' OR EXISTS (
     SELECT FROM public.roles r WHERE r.role=u.role AND r.is_active IS TRUE
       AND COALESCE(r.permissions,'[]'::jsonb) ? 'pos.view'
       AND COALESCE(r.permissions,'[]'::jsonb) ? 'settings.manage'
   ))
) AS allowed`;
const ROLE_SQL=`SELECT
 pg_has_role(current_user,'premier_hub_authority_reader','USAGE') AS reader,
 NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND NOT r.rolcreatedb
 AND NOT EXISTS (SELECT FROM pg_roles x WHERE x.rolname NOT IN (current_user,'premier_hub_authority_reader')
                  AND pg_has_role(current_user,x.oid,'MEMBER'))
 AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                  WHERE (n.nspname,c.relname) IN (('public','users'),('public','branches'),('public','roles'),('public','user_branch_access'),('auth','users'),('premier_hub_authority','approved_hubs'))
                    AND (pg_has_role(current_user,c.relowner,'MEMBER') OR NOT c.relrowsecurity
                      OR has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE') OR has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE')))
 AND NOT EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
                  WHERE p.prosecdef AND n.nspname NOT LIKE 'pg_%' AND n.nspname<>'information_schema'
                    AND has_schema_privilege(current_user,n.oid,'USAGE') AND has_function_privilege(current_user,p.oid,'EXECUTE'))
 AND NOT EXISTS (SELECT FROM pg_namespace n WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname<>'information_schema'
                    AND has_schema_privilege(current_user,n.oid,'CREATE'))
 AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                  WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname<>'information_schema' AND c.relkind IN ('r','p','v','m','f')
                    AND (n.nspname,c.relname) NOT IN (('public','users'),('public','branches'),('public','roles'),('public','user_branch_access'),('auth','users'),('premier_hub_authority','approved_hubs'))
                    AND has_schema_privilege(current_user,n.oid,'USAGE')
                    AND (has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') OR has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,TRIGGER')))
 AS restricted FROM pg_roles r WHERE r.rolname=current_user`;
function createPremierRegisteredHubAuthority({pool,enabled=false}={}){
 if(!enabled)return async()=>false;
 if(enabled!==true||!pool||typeof pool.connect!=='function')throw Error('PREMIER_REGISTERED_AUTHORITY_CONFIG_REQUIRED');
 return async function authorize(scope,signal){
  if(!scope||!['organizationId','branchId','hubId','userId'].every(k=>uuid(scope[k]))||
    typeof scope.fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(scope.fingerprint)||scope.epoch!==1||
    !['refresh','renew'].includes(scope.operation))return false;
  if(signal?.aborted)throw Error('PREMIER_REGISTERED_AUTHORITY_UNAVAILABLE');
  let client,broken=false;
  try{
   client=await pool.connect();
   if(signal?.aborted)throw Error('AUTHORITY_ABORTED');
   await client.query('BEGIN READ ONLY');
   await client.query("SET LOCAL search_path TO pg_catalog, pg_temp");
   await client.query("SET LOCAL statement_timeout TO '1800ms'");
   await client.query("SET LOCAL lock_timeout TO '500ms'");
   await client.query("SET LOCAL idle_in_transaction_session_timeout TO '5s'");
   const role=(await client.query(ROLE_SQL)).rows[0];
   if(role?.reader!==true||role.restricted!==true)throw Error('PREMIER_REGISTERED_AUTHORITY_ROLE_REQUIRED');
   const result=await client.query(ELIGIBLE_SQL,[scope.organizationId,scope.branchId,scope.hubId,scope.userId,scope.fingerprint,scope.epoch]);
   if(signal?.aborted||result.rows.length!==1||typeof result.rows[0].allowed!=='boolean')throw Error('AUTHORITY_RESULT_UNCONFIRMED');
   await client.query('COMMIT');
   return result.rows[0].allowed;
  }catch{
   if(client)try{await client.query('ROLLBACK');}catch{broken=true;}
   throw Error('PREMIER_REGISTERED_AUTHORITY_UNAVAILABLE');
  }finally{client?.release(broken?Error('AUTHORITY_CONNECTION_UNCERTAIN'):undefined);}
 };
}
module.exports={createPremierRegisteredHubAuthority};
