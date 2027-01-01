import messageCatalog from './controlCenterMessageCatalog.json';
// Opt-in only. Keep disabled until the separately approved SQL candidate is applied.
// No raw error message, URL/query, tokens, order ID or customer data enters the event.
export const CONTROL_CENTER_ENABLED=import.meta.env.VITE_CONTROL_CENTER_TELEMETRY==='1';
export const CONTROL_CENTER_EVENT='premier-control-center-issue';
export const CONTROL_CENTER_PAGES=new Set<string>(["/dashboard","/super-admin","/v2","/pos","/delivery","/drive-thru","/operations","/inventory-center","/procurement-center","/people","/finance","/administration","/manufacturing-center","/floor-plan","/order-board","/products","/pricing","/product-modifiers","/product-modifier-options","/categories","/components","/inventory","/stock-balances","/stock-health","/warehouses","/raw-materials","/recipes","/production","/production/units","/transfers","/inventory-ledger","/stock-counts","/inventory-batches","/stock-valuation","/low-stock-alerts","/inventory-units","/kitchen-stations","/waste-center","/kitchen-display","/costing","/branches","/purchases","/purchases/requests","/purchases/rfqs","/purchases/receiving","/customers","/business-records","/suppliers","/expenses","/sales","/shifts","/reports","/reports/view","/reports/peak-hours","/reports/consumption","/reports/month-review","/reports/period-documents","/financial-reports","/accounting","/accounts","/opening-balances","/employee-receivables","/payments","/journal","/treasury","/reconciliation","/users","/permissions","/employees","/approvals","/audit-log","/settings","/settings/integrations","/ai-connections","/customer-service","/settings/basic","/system-health","/import-export"]);
const knownCodes=new Set<string>(["PERMISSION_DENIED","TARGET_OUT_OF_SCOPE","BRANCH_ACCESS_DENIED","AUTH_REQUIRED","ROLE_NOT_ASSIGNABLE","INVALID_PRODUCT_TYPE","EMAIL_REQUIRED","USERNAME_TAKEN","EMAIL_TAKEN","INSUFFICIENT_STOCK","INSUFFICIENT_RAW_MATERIAL_STOCK","INSUFFICIENT_UNIT_STOCK","INSUFFICIENT_PRODUCT_STOCK","BUSINESS_DAY_NOT_FINISHED","WAREHOUSE_REQUIRED","SUPPLIER_REQUIRED","TABLE_BUSY","ORDER_CLOSED","ORDER_NOT_FOUND","ORDER_NOT_EDITABLE","KITCHEN_STATION_NOT_CONFIGURED","TIMEOUT_ERROR","NETWORK_TIMEOUT","SQLSTATE_57014","CHUNK_LOAD_ERROR","PAYMENT_UNCONFIRMED","PRINT_API_CONTEXT_HTTP_502","ASSIGNMENT_SAVE_FAILED","CLIENT_EXCEPTION","UNKNOWN_ERROR"]);
export function canonicalTelemetryPage(path:string):string|null{
 if(CONTROL_CENTER_PAGES.has(path))return path;
 // Keep only the canonical POS route for UUID-addressed orders. No ID is sent.
 if(/^\/pos\/[a-f0-9-]{36}$/i.test(path))return '/pos';
 return null;
}
export function safeTelemetryCode(input:unknown):string {
 const code=typeof input==='object'&&input!==null&&'code' in input?String((input as {code:unknown}).code):'';
 if(code==='57014')return 'SQLSTATE_57014';
 if(knownCodes.has(code))return code;
 // RPC result envelopes expose a distinct, exact symbolic error field.
 // An explicit transport code keeps precedence; details/roles are never inputs.
 if(!code&&typeof input==='object'&&input!==null&&Object.prototype.hasOwnProperty.call(input,'error')){
  const rpcCode=(input as {error:unknown}).error;
  if(typeof rpcCode==='string'&&knownCodes.has(rpcCode))return rpcCode;
 }
 const text=typeof input==='string'?input:input instanceof Error?input.message:'';
 // Exact symbolic code only; common technical markers emit a fixed code.
 if(knownCodes.has(text))return text;
 const localized=exactCatalogTelemetryCode(text);
 if(localized)return localized;
 if(/(?:deadline exceeded|statement timeout|timed out|timeout)/i.test(text))return 'TIMEOUT_ERROR';
 if(/ChunkLoadError|Failed to fetch dynamically imported module/i.test(text))return 'CHUNK_LOAD_ERROR';
 if(/failed to fetch|networkerror|network timeout/i.test(text))return 'NETWORK_TIMEOUT';
 return 'UNCLASSIFIED';
}
type StaticMessage = { codes: string[]; ar: string; en: string };
const catalog: Record<string,StaticMessage> = messageCatalog;
// A caller may already have localized a known guard. Only an exact static
// catalog match with one unique existing code is safe classification; never
// classify arbitrary detail, fuzzy prefixes, or ambiguous technical labels.
function exactCatalogTelemetryCode(visible:unknown):string|null {
 if(typeof visible!=='string')return null;
 const codes=new Set<string>();
 for(const entry of Object.values(catalog)){
  if(visible!==entry.ar&&visible!==entry.en)continue;
  for(const code of entry.codes)if(knownCodes.has(code))codes.add(code);
 }
 return codes.size===1?[...codes][0]:null;
}
export function safeTelemetryMessageKey(code:string,key:unknown):string {
 if(typeof key!=='string'||key.length>80)return 'UNAVAILABLE';
 const match=/^([A-Z_0-9]+):(ar|en)$/.exec(key);
 if(!match||!Object.prototype.hasOwnProperty.call(catalog,match[1]))return 'UNAVAILABLE';
 return catalog[match[1]].codes.includes(code)?key:'UNAVAILABLE';
}
export function telemetryMessageKey(code:string,visible:unknown):string {
 if(typeof visible!=='string')return 'UNAVAILABLE';
 for(const [name,entry] of Object.entries(catalog)){
  if(!entry.codes.includes(code))continue;
  if(visible===entry.ar)return name+':ar';
  if(visible===entry.en)return name+':en';
 }
 return 'UNAVAILABLE';
}
export function resolveVisibleTelemetryCode(input:unknown,action:'toast_error'|'react_boundary',visible?:string,diagnosticCode?:string):string {
 const raw=safeTelemetryCode(input);
 if(raw!=='UNCLASSIFIED')return raw;
 if(action==='react_boundary')return 'CLIENT_EXCEPTION';
 // Only an exact already-allowlisted source from a localized caller can
 // fill an unknown result. Raw known transport/RPC codes stay authoritative.
 if(typeof diagnosticCode==='string'){
  const diagnostic=safeTelemetryCode({code:diagnosticCode});
  if(diagnostic!=='UNCLASSIFIED')return diagnostic;
 }
 return exactCatalogTelemetryCode(visible)||raw;
}
export function reportVisibleIssue(input:unknown,action:'toast_error'|'react_boundary',visible?:string,diagnosticCode?:string){
 if(!CONTROL_CENTER_ENABLED||typeof window==='undefined')return;
 // A diagnostic exception must not affect the user's action, even if event dispatch fails.
 try{const code=resolveVisibleTelemetryCode(input,action,visible,diagnosticCode);window.dispatchEvent(new CustomEvent(CONTROL_CENTER_EVENT,{detail:{code,action,messageKey:action==='toast_error'?telemetryMessageKey(code,visible):'UNAVAILABLE'}}));}catch{/* best effort */}
}
