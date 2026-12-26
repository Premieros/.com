import fs from 'node:fs';
import path from 'node:path';
const root=process.cwd(),read=p=>fs.readFileSync(path.join(root,p),'utf8');
const routes=Object.fromEntries([...read('src/core/navigation/routes.ts').matchAll(/^\s*(\w+):\s*'([^']+)'/gm)].map(m=>[m[1],m[2]]));
const routeModules=Object.fromEntries([...read('src/core/modules/module.config.ts').matchAll(/\[APP_ROUTES\.(\w+)\]:\s*'([^']+)'/g)].map(m=>[m[1],m[2]]));
const app=read('src/app/routes.tsx');
const components=Object.fromEntries([...app.matchAll(/const (\w+) = lazy\(\(\) => import\('\.\.\/([^']+)'\)/g)].map(m=>[m[1],['src/'+m[2]+'.tsx','src/'+m[2]+'.ts'].find(p=>fs.existsSync(path.join(root,p)))??null]));
const forbidden=new Set(['/super-admin','/users','/permissions','/employees','/branches','/settings','/settings/basic','/settings/integrations','/ai-connections','/system-health','/import-export','/website-contact/:branchId','/website-editor','/kitchen-stations']);
const sensitive=new Set(['pos','purchases','accounting','costing','expenses','shift_management','advanced_reports','approvals','kds','reports']);
const backendEvidence={
 '/products':{state:'limited_lab_proven',operations:[
  {name:'catalog_preview',permission:'products.view',module:'catalog',branch:'pinned branch + employee RLS',contract:'public.products (active and projected fields)',audit:'private.employee_preview_events:catalog_read'},
  {name:'reset_image_view',permission:['products.view','products.edit'],module:'catalog',branch:'pinned branch + employee RLS + compare-and-swap',contract:'public.products image_position_x/image_position_y/image_zoom only',audit:'private.employee_preview_image_actions (both identities, stable request ID)'}]},
 '/stock-balances':{state:'limited_lab_proven',operations:[
  {name:'current_stock_balances',permission:'inventory.view',module:'inventory',branch:'pinned branch + employee RLS + same-branch warehouse',contract:'public.v_current_stock_position + public.warehouses (source of StockBalancesPage)',audit:'private.employee_preview_events:stock_read'}]},
};
const entries=[];
for(const line of app.split('\n').filter(l=>l.includes('<Route path='))){
 const m=line.match(/<Route path=(?:\{APP_ROUTES\.(\w+)\}|\{\x60\$\{APP_ROUTES\.(\w+)\}([^\x60]+)\x60\}|"([^"]+)")/);
 if(!m)throw Error('Unhandled route syntax: '+line.trim());
 const key=m[1]??m[2],route=key?routes[key]+(m[3]??''):m[4];
 const component=(line.match(/<([A-Z]\w+Page)\b/g)||[]).at(-1)?.slice(1)??null,source=components[component]??null;
 const text=source?read(source):'';
 const permissions=[...(line.match(/permission="([^"]+)"/)?.slice(1)??[]),...(line.match(/permissionsAny=\{\[([^\]]+)\]/)?.[1]?.match(/"[^"]+"/g)??[]).map(p=>p.slice(1,-1))];
 const module=key?routeModules[key]??null:null;
 const operations=[...new Set([...text.matchAll(/\b(?:supabase\.(?:from|rpc)\(\s*['"]([^'"]+)['"]|api\.(\w+(?:\.\w+)+)\s*\()/g)].map(m=>m[1]??m[2]))].sort();
 const directPermissions=[...new Set([...text.matchAll(/\bcan\(\s*['"]([^'"]+)['"]/g)].map(m=>m[1]))].sort();
 const classification=backendEvidence[route]??{state:forbidden.has(route)?'blocked_privileged':line.includes('<ProtectedRoute')?(sensitive.has(module)?'blocked_sensitive_unreviewed':'blocked_unreviewed'):'outside_delegated_scope',operations:[]};
 entries.push({route,routeKey:key??null,component,componentSource:source,routeGuard:line.includes('superAdminOnly')?'super_admin_only':line.includes('ProtectedRoute')?'authenticated_and_module_guard':line.includes('PublicRoute')?'public_only':'public_or_redirect',permissions,permissionMode:line.includes('permissionsAny')?'any':'all',module,staticComponentPermissions:directPermissions,staticDirectDataCalls:operations,classification:classification.state,allowedDelegatedOperations:classification.operations,ordinaryRouteBranchRlsAndAuditNotFullyReviewed:true,unsafeToDelegateWithAdminClient:true,requiredAudit:'Original administrator, effective employee, pinned branch, operation identity and result',remainingGate:classification.state==='limited_lab_proven'?'Only listed operations; all ordinary route actions remain blocked and hosted staging is unverified.':'Trace complete hooks/services/RPC/RLS and dependent IDs; review actor and audit semantics; no delegated route until dedicated broker test.'});
}
const json={schemaVersion:1,source:'src/app/routes.tsx; src/core/navigation/routes.ts; src/core/modules/module.config.ts; source page files',notice:'Static route/operation evidence is not an authorization proof; indirect hooks and RPCs need review. All ordinary app routes remain blocked in preview; only listed lab operations are tested. No production release.',entries};
const output=JSON.stringify(json,null,2)+'\n';
if(process.argv.includes('--check')){
 if(read('docs/architecture/employee-delegation-coverage.json')!==output)throw Error('Delegation coverage matrix stale');
}else fs.writeFileSync(path.join(root,'docs/architecture/employee-delegation-coverage.json'),output);
console.log(entries.length+' UI routes indexed; '+entries.filter(x=>x.classification==='limited_lab_proven').length+' limited lab verticals');
