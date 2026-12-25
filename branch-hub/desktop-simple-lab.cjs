'use strict';
// The one-file offline acceptance build. This entry point and issuer modules
// are NEVER included in the production/standard Branch Hub package.
const {app,BrowserWindow,dialog,Menu,safeStorage,clipboard}=require('electron');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {createProtectedHubStore,createWindowsProtector}=require('./windows-identity.cjs');
const {createDesktopRuntime}=require('./desktop-runtime.cjs');
const {createMaintenanceLoop,requestMaintenance}=require('./desktop-maintenance.cjs');
const {createWindowsLanStore}=require('./windows-lan.cjs');
const {network}=require('./lan-preview.cjs');
const {loadOrCreate,startLab,MANAGER}=require('./local-lab-issuer.cjs');
const {createLabLoopbackFetch}=require('./lab-loopback-fetch.cjs');
const {onboardLocalLab}=require('./local-lab-onboarding.cjs');
const LAB_PORT=3946,LAN_PORT=3948,origin='http://127.0.0.1:'+LAB_PORT;
const title='PremierOS Local — نسخة اختبار فقط';
let win,runtime,maintenance,lab,config,store,startup,latest,closing=false,quitReady=false,busy=false,mode='';
const messages={
 HUB_CENTRALLY_SUSPENDED:'تم إيقاف هذا الفرع التجريبي. لم تُحذف بياناته ولم يُستبدل تفويضه.',
 LAB_IDENTITY_SCOPE_MISMATCH:'الهوية المحفوظة لا تطابق فرع الاختبار. لم يتم تغييرها.',
 LAB_RECOVERY_REQUIRED:'ملفات المختبر تحتاج مراجعة. لم يتم حذف البيانات أو إعادة إنشاء الهوية.',
 LAB_CERTIFICATE_REVIEW_REQUIRED:'شهادة المختبر منتهية أو غير صالحة؛ يلزم مراجعتها.',
 LAB_LINK_UNCONFIRMED:'لم يكتمل الربط. أعد فتح البرنامج؛ سيحاول استكمال نفس الطلب فقط.',
 LAB_CA_NOT_APPROVED:'شهادة مركز الاختبار غير مطابقة.',
 LAN_CERTIFICATE_REVIEW_REQUIRED:'شهادة هذا العنوان تحتاج مراجعة. لا تتجاوز تحذير المتصفح.',
 LAN_INTERFACE_NOT_CONFIRMED:'لا توجد شبكة خاصة مناسبة. اتصل بشبكة الفرع أولًا.',
 LAN_START_NOT_CONFIRMED:'تعذر فتح الاتصال بالشبكة.',
 LOCAL_PORT_IN_USE:'المنفذ مستخدم. أغلق النسخة القديمة ونافذة الاختبار السوداء إن كانت مفتوحة.',
 EADDRINUSE:'مركز الاختبار المحلي يعمل بالفعل. أغلق نافذة الاختبار السوداء القديمة ثم أعد التشغيل.',
 OFFLINE_AUTH_EXPIRED_OR_NOT_YET_VALID:'انتهت صلاحية التفويض أو الساعة غير صحيحة. لم يبدأ التشغيل.',
 WINDOWS_LOCAL_LAB_REQUIRED:'هذه الحزمة مخصصة لـ Windows x64.',
 WINDOWS_DPAPI_UNAVAILABLE:'حماية بيانات Windows غير متاحة؛ لم يبدأ التشغيل.'
};
const message=code=>messages[code]||'تعذر تأكيد التشغيل المحلي. لم تُغيّر أي بيانات سابقة.';
const safe=v=>String(v).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const codeOf=e=>e?.code==='EADDRINUSE'?'EADDRINUSE':typeof e?.message==='string'&&/^[A-Z0-9_]{3,80}$/.test(e.message)?e.message:'UNCONFIRMED';
function showStatus(main,details=''){
 if(!win||win.isDestroyed())return;
 mode='status';
 const html='<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><title>PremierOS Local</title><style>body{font:16px Segoe UI,Tahoma,Arial,sans-serif;background:#f3f5f8;color:#14273b;display:grid;place-items:center;min-height:96vh;margin:0}main{max-width:570px;background:#fff;border:1px solid #d8e0e8;border-radius:12px;padding:32px;line-height:1.8}h1{font-size:26px;margin:0}p{margin:12px 0}small{color:#68768a;overflow-wrap:anywhere}</style><main><h1>PremierOS Local</h1><p>'+safe(main)+'</p><small>'+safe(details)+'</small></main></html>';
 void win.loadURL('data:text/html;charset=UTF-8,'+encodeURIComponent(html)).catch(()=>{});
}
function openPreview(force=false){
 if(closing||!win||win.isDestroyed()||latest?.kind!=='running'||latest.localUiAvailable!==true||latest.port!==LAB_PORT)return;
 if(!force&&mode==='preview')return;
 mode='preview';
 void win.loadURL(origin+'/').catch(()=>{if(!closing&&mode==='preview')showStatus('تعذر فتح شاشة Premier المحلية.','أعد فتحها من قائمة التشغيل المحلي.');});
}
function onState(state){
 latest=state;
 if(closing)return;
 if(state.kind==='running'){if(!state.localUiAvailable)showStatus('ملفات واجهة Premier غير متاحة في هذه الحزمة.');else openPreview();}
 else if(state.kind==='blocked')showStatus(message(state.code),state.code);
 else if(state.kind==='stopped')showStatus('الخادم المحلي متوقف.');
 else showStatus('جاري تجهيز الفرع التجريبي...');
}
function act(fn){return async()=>{if(busy||closing)return;busy=true;try{await fn();}catch(e){if(!win?.isDestroyed())await dialog.showMessageBox(win,{type:'error',title:'التشغيل المحلي',message:message(codeOf(e)),detail:codeOf(e)});}finally{busy=false;}};}
async function saveCertificate(){
 const cert=new crypto.X509Certificate(runtime.publicLanCertificate());
 const result=await dialog.showSaveDialog(win,{title:'حفظ شهادة الهاتف العامة',defaultPath:path.join(app.getPath('documents'),'Premier-Local-Network.cer'),filters:[{name:'Public certificate',extensions:['cer']}]});
 if(result.canceled||!result.filePath)return;
 const output=path.resolve(result.filePath),rel=path.relative(app.getPath('userData'),output);
 if(path.extname(output).toLowerCase()!=='.cer'||!rel||(!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel)))throw Error('EXPORT_OUTSIDE_PROFILE_REQUIRED');
 fs.writeFileSync(output,cert.raw,{flag:'wx',mode:0o600});
}
async function connectPhone(){
 if(latest?.kind!=='running')throw Error('LAN_AUTHORITY_REQUIRED');
 const candidates=[...new Set(Object.values(os.networkInterfaces()).flat().filter(Boolean).map(x=>x.address))].filter(x=>{try{return network(x);}catch{return false;}}).slice(0,8);
 if(!candidates.length)throw Error('LAN_INTERFACE_NOT_CONFIRMED');
 if(!latest.lan){
  const result=await dialog.showMessageBox(win,{type:'question',title:'تشغيل أجهزة الفرع',message:'افتح الوصول على شبكة الاختبار الخاصة؟',detail:'يجب أن يكون الهاتف على نفس شبكة Wi-Fi. لا تفتح المنفذ على الإنترنت.',buttons:['إلغاء',...candidates.map(x=>candidates.length===1?'تشغيل ('+x+')':x)],defaultId:0,cancelId:0});
  if(result.response===0)return;
  await runtime.enableLan(candidates[result.response-1]);
 }
 if(!latest?.lan)throw Error('LAN_START_NOT_CONFIRMED');
 const info=latest.lan;
 const answer=await dialog.showMessageBox(win,{type:'info',title:'فتح Premier على الهاتف',message:info.url,detail:'اعتمد شهادة الاختبار العامة مرة واحدة على جهاز الاختبار فقط. قارن البصمة قبل اعتمادها:\nSHA-256: '+info.issuerFingerprint+'\nثم افتح الرابط في Safari. لا تتجاوز تحذير الشهادة.',buttons:['إغلاق','نسخ الرابط','حفظ الشهادة'],defaultId:1,cancelId:0});
 if(answer.response===1)clipboard.writeText(info.url);
 if(answer.response===2)await saveCertificate();
}
function menu(){
 Menu.setApplicationMenu(Menu.buildFromTemplate([{label:'التشغيل المحلي',submenu:[
  {label:'فتح Premier',click:act(()=>openPreview(true))},
  {label:'فتح على الهاتف والتابلت',click:act(connectPhone)},
  {label:'إغلاق اتصال الأجهزة',click:act(async()=>{if(runtime)await runtime.disableLan();})},
  {type:'separator'},
  {label:'حالة الفرع',click:act(async()=>{
   const s=store?.describe();
   await dialog.showMessageBox(win,{type:'info',message:latest?.kind==='running'?'الفرع التجريبي يعمل محليًا':message(latest?.code),detail:(s?'الفرع: '+s.branchId+'\n':'')+(latest?.lan?'رابط الشبكة: '+latest.lan.url:'الشبكة مغلقة')+'\nلا توجد بيانات إنتاج أو عمليات بيع في هذه النسخة.'});
  })},
  {label:'إيقاف هوية الاختبار نهائيًا',click:act(async()=>{
   if(!lab||!config||latest?.kind!=='running')return;
   const authority=await lab.issuer.status(MANAGER,config.scope.branchId);
   if(!authority.registered||authority.suspended)return;
   const result=await dialog.showMessageBox(win,{type:'warning',message:'إيقاف نهائي لهذا الفرع التجريبي؟',detail:'ستبقى البيانات محفوظة ولن تُستبدل الهوية تلقائيًا.',buttons:['إلغاء','إيقاف نهائي'],defaultId:0,cancelId:0});
   if(result.response!==1)return;
   await maintenance.stop();
   await lab.issuer.revoke(MANAGER,{branchId:config.scope.branchId,kind:'hub',targetId:authority.hubId});
   // Fence locally even if the signed response is delayed or unavailable.
   await runtime.stop();
   await maintenance.run();
   if(!store.describe()?.suspended)showStatus('تم تسجيل قرار الإيقاف؛ الخدمة المحلية متوقفة.','سيعاد طلب القرار الموقّع عند بدء التشغيل. لا تحذف البيانات.');
  })},
  {type:'separator'},{label:'خروج',role:'quit'}
 ]}]));
}
async function begin(){
 if(process.platform!=='win32'||!path.isAbsolute(process.env.LOCALAPPDATA||''))throw Error('WINDOWS_LOCAL_LAB_REQUIRED');
 if(require('./package.json').premierLocalLab!==true)throw Error('LAB_BUILD_SCOPE_REQUIRED');
 const userData=app.getPath('userData'),protector=createWindowsProtector(safeStorage);
 store=createProtectedHubStore({userData,protector});
 const existing=store.describe();
 if(!existing){
  const result=await dialog.showMessageBox(win,{type:'question',title:'PremierOS Local',message:'تشغيل الفرع التجريبي على هذا الكمبيوتر؟',detail:'ربط محلي تلقائي ومعاينة شاشات Premier دون إنترنت. لا توجد بيانات حقيقية، مبيعات أو مدفوعات. لن تتغير أي نسخة مثبتة من النظام.',buttons:['إلغاء','تشغيل'],defaultId:1,cancelId:0});
  if(result.response!==1){showStatus('تم إلغاء تشغيل المختبر.');return;}
 }
 config=await loadOrCreate(path.join(process.env.LOCALAPPDATA,'PremierOS-Local-Lab-Issuer'));
 if(closing)return;
 lab=await startLab(config);
 if(closing)return;
 await onboardLocalLab({config,store,issuer:lab.issuer,confirm:async()=>true});
 if(closing)return;
 runtime=createDesktopRuntime({store,userData,port:LAB_PORT,lanPort:LAN_PORT,lanStore:createWindowsLanStore({userData,protector}),onChange:onState,localUiDir:app.isPackaged?path.join(process.resourcesPath,'local-ui'):path.join(__dirname,'local-ui')});
 const fetchImpl=createLabLoopbackFetch(config.root,config.caPin);
 maintenance=createMaintenanceLoop({store,request:(proof,options)=>requestMaintenance(proof,{...options,fetchImpl}),applyAuthority:value=>runtime.applyAuthority(value),prepareSuspensionAck:()=>runtime.prepareSuspensionAck()});
 // Consult the independent lab registry before permitting the UI to open.
 // Do not start a suspended identity while trying to deliver its stop.
 const authority=await lab.issuer.status(MANAGER,config.scope.branchId);
 if(!authority.registered)throw Error('LAB_IDENTITY_SCOPE_MISMATCH');
 if(authority.suspended||store.describe()?.suspended){
  await maintenance.run();
  if(!store.describe()?.suspended)showStatus('هذا الفرع التجريبي موقوف.','بانتظار استلام قرار الإيقاف الموقّع. لن يعمل الخادم.');
  else showStatus(message('HUB_CENTRALLY_SUSPENDED'));
  // Do not schedule a refresh after an unconfirmed terminal stop.
  return;
 }
 const proof=store.maintenanceRequest();
 if(!proof||proof.hubId!==authority.hubId||proof.origin!=='https://127.0.0.1:3947')throw Error('LAB_IDENTITY_SCOPE_MISMATCH');
 const renewal=await maintenance.run();
 if(closing)return;
 if(!['suspended','suspended-pending','suspended-acknowledged'].includes(renewal.kind)&&latest?.kind!=='running')await runtime.start();
 if(closing)return;
 maintenance.start();
}
if(process.platform==='win32'&&require('./package.json').premierLocalLab===true){
 const profile=path.join(app.getPath('appData'),'PremierOS Branch Hub Local Lab');
 fs.mkdirSync(profile,{recursive:true});const stat=fs.lstatSync(profile);
 if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('INVALID_LAB_PROFILE');
 app.setPath('userData',profile);
}else throw Error('LAB_BUILD_SCOPE_REQUIRED');
if(!app.requestSingleInstanceLock())app.quit();
else{
 app.on('second-instance',()=>{if(win&&!win.isDestroyed()){if(win.isMinimized())win.restore();win.focus();}});
 app.whenReady().then(()=>{
  win=new BrowserWindow({title,width:1100,height:760,minWidth:640,minHeight:450,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,devTools:false,webSecurity:true}});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',e=>e.preventDefault());
  win.webContents.on('will-redirect',e=>e.preventDefault());
  win.on('page-title-updated',e=>e.preventDefault());
  const session=win.webContents.session;
  session.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));
  session.setPermissionCheckHandler(()=>false);
  session.webRequest.onBeforeRequest((details,callback)=>{try{const u=new URL(details.url);callback({cancel:!(u.protocol==='data:'||(u.origin===origin&&details.method==='GET'&&(u.pathname==='/'||u.pathname.startsWith('/assets/'))))});}catch{callback({cancel:true});}});
  menu();showStatus('جاري تجهيز Premier Local...','سيتم فتح الشاشة تلقائيًا.');
  startup=begin().catch(async e=>{await maintenance?.stop().catch(()=>{});await runtime?.stop().catch(()=>{});await lab?.close().catch(()=>{});lab=null;if(!closing)showStatus(message(codeOf(e)),codeOf(e));});
 });
 app.on('window-all-closed',()=>app.quit());
 app.on('before-quit',e=>{
  if(quitReady)return;
  e.preventDefault();if(closing)return;closing=true;
  void Promise.resolve(startup).catch(()=>{}).then(()=>maintenance?.stop()).catch(()=>{}).then(()=>runtime?.stop()).catch(()=>{}).then(()=>lab?.close()).catch(()=>{}).finally(()=>{quitReady=true;app.quit();});
 });
}
