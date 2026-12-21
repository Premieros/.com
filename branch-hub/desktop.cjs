'use strict';
const {app,BrowserWindow,dialog,Menu,safeStorage,clipboard,shell}=require('electron');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {network}=require('./lan-preview.cjs');
const {createWindowsLanStore}=require('./windows-lan.cjs');
const {createProtectedHubStore,createWindowsProtector,validateDescriptor,boundedRead}=require('./windows-identity.cjs');
const {createDesktopRuntime}=require('./desktop-runtime.cjs');
const {createMaintenanceLoop,requestMaintenance}=require('./desktop-maintenance.cjs');
const {createDesktopLinkFlow,requestLink}=require('./desktop-link.cjs');
const isLab=require('./package.json').premierLocalLab===true;
let win,store,runtime,maintenance,linkFlow,lastState,maintenanceState,linkState,busy=false,quitting=false,allowQuit=false;
const statusText={
 unconfigured:'لم يكتمل الربط الموقّع. استخدم الربط من Premier لإنشاء رمز مؤقت واعتماده من المدير.',
 stopped:'تم إيقاف الخادم المحلي.',
 running:'الخادم المحلي يعمل على هذا الكمبيوتر فقط، بتفويض موقّع صالح.',
 blocked:'تم منع بدء الخادم المحلي. راجع إعداد الربط والساعة وصلاحية التفويض.'
};
const reasonText={
 LOCAL_UI_UNAVAILABLE:"معاينة Premier المحلية غير متاحة. تأكد من وجود حزمة الاختبار وأن الخادم يعمل.",
 WINDOWS_DPAPI_UNAVAILABLE:'حماية Windows DPAPI غير متاحة.',
 WINDOWS_DPAPI_ENCRYPT_FAILED:'تعذر تشفير الهوية بواسطة Windows.',
 PROTECTED_IDENTITY_UNREADABLE:'تعذر فك تشفير الهوية المحمية لهذا المستخدم.',
 PROTECTED_IDENTITY_RECOVERY_REQUIRED:'ملف الهوية مفقود مع وجود إعدادات أو بيانات سابقة. يلزم استرجاع معتمد؛ لم يتم حذف شيء.',
 LEGACY_CONFIGURATION_REVIEW_REQUIRED:'يوجد إعداد ربط قديم غير محمي؛ يلزم مراجعته دون حذف البيانات.',
 CENTRAL_KEY_PIN_MISMATCH:'بصمة مفتاح الجهة المركزية لا تطابق البصمة المعتمدة.',
 INVALID_PROVISIONING_DESCRIPTOR:'ملف التهيئة أو البصمة المستقلة غير صالح.',
 HUB_IDENTITY_ALREADY_PROVISIONED:'تم إنشاء هوية محلية مسبقًا. لا يتم استبدالها تلقائيًا.',
 HUB_CHALLENGE_SCOPE_OR_EXPIRY:'التحدي منتهٍ أو يخص جهازًا أو فرعًا أو مستخدمًا آخر.',
 OFFLINE_AUTH_EXPIRED_OR_NOT_YET_VALID:'التفويض أو لقطة الإبطال غير صالحين في الوقت الحالي.',
 PROTECTED_CLOCK_ROLLBACK:'ساعة الجهاز أقدم من آخر تشغيل معتمد.',
 PROTECTED_REVOCATION_ROLLBACK:'تم رفض لقطة إبطال أقدم من المحفوظة.',
 PROTECTED_ENROLLMENT_ROLLBACK:'تم رفض تفويض أقدم أو غير مطابق.',
 HUB_ENROLLMENT_MISMATCH:'التفويض لا يطابق هوية الجهاز والفرع.',
 INVALID_CENTRAL_SIGNATURE:'توقيع الجهة المركزية غير صحيح.',
 HUB_CENTRALLY_SUSPENDED:'تم إيقاف هوية هذا الخادم بقرار مركزي موقّع. البيانات محفوظة؛ يلزم إجراء استرجاع معتمد.',
 SUSPENSION_PERSISTENCE_UNCONFIRMED:'تم منع الطلبات في العملية الحالية، لكن تعذر تأكيد حفظ الإيقاف. يلزم مراجعة الجهاز قبل إعادة التشغيل.',
 LOCAL_STOP_UNCONFIRMED:'تعذر تأكيد إغلاق المستمع؛ يلزم مراجعة العملية المحلية.',
 LOCAL_PORT_IN_USE:'المنفذ المحلي مستخدم بواسطة برنامج آخر.',
 LEGACY_DRAFT_DATA_REVIEW_REQUIRED:'توجد بيانات اختبار قديمة تحتاج مراجعة قبل الربط.',
 HUB_SECURITY_BINDING_OR_EPOCH_ROLLBACK:'قاعدة البيانات الحالية لا تطابق الهوية أو جيل التفويض.',
 REVOCATION_SNAPSHOT_ROLLBACK:'لقطة الإبطال أقدم من سجل قاعدة البيانات.',
 MAINTENANCE_ORIGIN_APPROVAL_REQUIRED:'يجب اعتماد عنوان HTTPS وبصمة الجهة المركزية من المدير بشكل مستقل.',
 MAINTENANCE_ORIGIN_CHANGE_REQUIRES_REVIEW:'لا يمكن استبدال مركز التجديد المعتمد تلقائيًا. يلزم مراجعته.',
 PIN_REQUIRED:'يجب تشغيل البرنامج أول مرة بالبصمة المركزية المستقلة المعتمدة من المدير.',
 HUB_IDENTITY_NOT_PROVISIONED:'لم تُنشأ الهوية المحلية بعد.',
 EXPORT_OUTSIDE_PROFILE_REQUIRED:'اختر ملف JSON جديدًا خارج مجلد بيانات برنامج بريمير.',
 LAB_ORIGIN_REQUIRED:'شغّل نسخة المختبر المحلي من ملف Start-Premier-Local-Lab.cmd فقط.',
 LAB_CA_NOT_APPROVED:'شهادة مركز الاختبار المحلي مفقودة أو غير مطابقة؛ شغّل ملف المختبر المحلي.',
 LAN_AUTHORITY_REQUIRED:'يلزم تفويض فرع صالح وخادم محلي يعمل قبل فتح الشبكة.',
 LAN_START_NOT_CONFIRMED:'تعذر تشغيل HTTPS المحلي. تحقق من عنوان الشبكة والمنفذ والشهادة.',
 LAN_CERTIFICATE_ISSUE_FAILED:'تعذر إصدار شهادة اختبار محلية بواسطة Windows. لم يتم اعتماد أي شهادة.',
 LAN_CERTIFICATE_NOT_APPROVED:'الشهادة المحلية غير صالحة أو لا تطابق عنوان الشبكة.',
 LAN_CERTIFICATE_REVIEW_REQUIRED:'الشهادة المحفوظة منتهية أو غير قابلة للقراءة. يلزم مراجعة معتمدة؛ لن يتم استبدالها تلقائيًا.',
 LAN_INTERFACE_NOT_CONFIRMED:'عنوان الشبكة غير متاح على الجهاز.',
 LAN_SUBNET_NOT_APPROVED:'شبكة الاختبار غير ضمن النطاق المحلي المحدود.',
 INVALID_PROTECTED_FILE:'الملف المحدد غير صالح أو حجمه أكبر من المسموح.'
};
const messageFor=code=>reasonText[code]||'تعذر تأكيد العملية. لم يتم اعتماد تغيير جديد؛ راجع حالة الربط قبل المحاولة مرة أخرى.';
function safeText(v){return String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function render(state){
 lastState=state;
 if(!win||win.isDestroyed())return;
 const lanStatus=state.lan?'HTTPS للشبكة: '+state.lan.url+' — بصمة شهادة الجهة المحلية: '+state.lan.issuerFingerprint:state.lanError?messageFor(state.lanError):'اتصال الشبكة مغلق؛ افتحه من قائمة الربط المحلي عند الحاجة.';
 const details=state.kind==='running'?'الفرع: '+state.branchId+' — المنفذ المحلي: '+state.port:
  state.kind==='blocked'?messageFor(state.code):'';
 // A sandboxed status-only renderer: no preload, no Node, no IPC handlers,
 // no external navigation or network content. Native menus/dialogs do setup.
 const link={pending:'بانتظار موافقة مدير الفرع داخل Premier',linked:'تم اعتماد هوية الفرع وبدء الخدمة المحلية',review:'تعذر تأكيد طلب الربط. راجع المدير؛ لا تستبدل الهوية',disabled:'الربط التجريبي غير مفعّل في المركز',stopped:'أوقف المركز طلب الربط',unavailable:'تعذر الوصول إلى مركز الربط',limited:'تم تأجيل طلب الربط','registered-start-unconfirmed':'تم حفظ هوية الفرع لكن بدء الخدمة غير مؤكد'}[linkState?.kind]||'';
 const central={'suspended-acknowledged':'تم تأكيد استلام قرار الإيقاف لدى المركز','suspended-pending':'محليًا متوقف؛ تأكيد الاستلام لدى المركز غير مؤكد',suspended:'تم اعتماد قرار الإيقاف الموقّع على هذا الجهاز',refreshed:'تم تحديث التفويض من المركز',unavailable:'تعذر الاتصال بالمركز؛ يستمر التفويض السابق حتى انتهاء صلاحيته',denied:'المركز لم يسمح بتجديد التفويض',disabled:'مسار التجديد غير مفعّل في المركز',limited:'تم تأجيل التحديث بسبب حد الطلبات',blocked:'تعذر اعتماد تفويض جديد', 'not-configured':'التجديد التلقائي غير مهيأ'}[maintenanceState?.kind]||'';
 const markup=`<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>PremierOS Branch Hub</title><style>
 body{font-family:Segoe UI,Tahoma,Arial;background:#f5f7fa;color:#18263b;margin:0;display:grid;place-items:center;min-height:100vh;line-height:1.8}
 main{overflow-wrap:anywhere;max-width:620px;margin:24px;padding:28px;background:white;border:1px solid #d4dce5;border-radius:12px}
 h1{font-size:26px;margin:0 0 16px}p{margin:8px 0}small{display:block;color:#536378;margin-top:24px;border-top:1px solid #d4dce5;padding-top:14px}
 </style><main><h1>PremierOS Branch Hub</h1><p><strong>${safeText(state.lan?'الخادم المحلي يعمل على شبكة الفرع بتفويض صالح.':statusText[state.kind]||statusText.blocked)}</strong></p><p>${safeText(details)}</p><p>${safeText(central)}</p><p>${safeText(link)}</p><p>${safeText(lanStatus)}</p><p>للربط الأول اختر «ربط من Premier» من القائمة وأدخل الرمز في إعدادات الفرع النشط.</p><small>نسخة تجريبية: لا تستخدمها للمبيعات أو المدفوعات الفعلية. معاينة الشاشات فقط؛ يلزم اعتماد شهادة الاختبار على كل جهاز. لا تفتح المنفذ على الإنترنت.</small></main></html>`;
 void win.loadURL('data:text/html;charset=UTF-8,'+encodeURIComponent(markup)).catch(()=>{});
}
async function openJSON(title){
 const result=await dialog.showOpenDialog(win,{title,properties:['openFile'],filters:[{name:'JSON',extensions:['json']}]});
 if(result.canceled)return null;
 return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(boundedRead(result.filePaths[0])));
}
async function saveJSON(title,name,value){
 const result=await dialog.showSaveDialog(win,{title,defaultPath:path.join(app.getPath('documents'),name),filters:[{name:'JSON',extensions:['json']}]});
 if(result.canceled||!result.filePath)return;
 const output=path.resolve(result.filePath),profile=path.resolve(app.getPath('userData'));
 const relative=path.relative(profile,output);
 if(path.extname(output).toLowerCase()!=='.json'||!relative||(!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative)))
  throw Error('EXPORT_OUTSIDE_PROFILE_REQUIRED');
 // Never overwrite any existing file, including user data. This export only
 // contains public key material or the one-use challenge proof.
 fs.writeFileSync(output,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});
}
function requireStore(){if(!store)throw Error('WINDOWS_DPAPI_UNAVAILABLE');return store;}
function task(fn){
 return async()=>{
  if(busy||quitting)return;
  busy=true;
  try{await fn();}catch(e){
   const code=typeof e?.message==='string'&&/^[A-Z0-9_]{3,80}$/.test(e.message)?e.message:'UNCONFIRMED';
   await dialog.showMessageBox(win,{type:'error',title:'تعذر إكمال العملية',message:messageFor(code)});
  }finally{busy=false;}
 };
}
async function install(snapshotOnly){
 const input=await openJSON(snapshotOnly?'اختر لقطة الإبطال الموقّعة':'اختر التفويض الموقّع');
 if(!input)return;
 requireStore();
 // Stop the old authority first; no old process can continue serving with
 // stale revocations while protected state is atomically changed.
 await runtime.applyAuthority(input,snapshotOnly);
}
function menu(){
 Menu.setApplicationMenu(Menu.buildFromTemplate([{label:'الربط المحلي',submenu:[
  {label:'ربط من Premier (بدون ملفات)',click:task(async()=>{
   requireStore();
   let pending=store.pendingOnlineLink();
   if(!pending){
    if(store.describe())throw Error('HUB_IDENTITY_ALREADY_PROVISIONED');
    const origin=app.commandLine.getSwitchValue('premier-renewal-origin'),pin=app.commandLine.getSwitchValue('premier-issuer-pin');
    if(!origin||!/^[a-f0-9]{64}$/.test(pin))throw Error('PIN_REQUIRED');
    const confirmation=await dialog.showMessageBox(win,{type:'warning',message:'تحقق من عنوان المركز وبصمته المعتمدة بشكل مستقل قبل الربط.',
     detail:origin+'\n'+pin,buttons:['إلغاء','اعتماد'],defaultId:0,cancelId:0});
    if(confirmation.response!==1)return;
    pending=store.prepareOnlineLink(origin,pin);
   }
   await linkFlow.begin();
   const result=await dialog.showMessageBox(win,{type:'info',message:'أدخل الرمز في أجهزة التشغيل المحلي داخل Premier وقارن بصمة الجهاز.',
    detail:'الرمز: '+pending.code+'\nبصمة الجهاز: '+pending.fingerprint,buttons:['إغلاق','نسخ الرمز'],defaultId:0,cancelId:0});
   if(result.response===1)clipboard.writeText(pending.code);
  })},
  {label:'إنشاء هوية محمية',click:task(async()=>{
   requireStore();
   const pin=app.commandLine.getSwitchValue('premier-issuer-pin');
   if(!/^[a-f0-9]{64}$/.test(pin))throw Error('PIN_REQUIRED');
   const input=await openJSON('اختر ملف تهيئة الفرع المعتمد');if(!input)return;
   const origin=app.commandLine.getSwitchValue('premier-renewal-origin')||undefined;
   const d=validateDescriptor(input,pin,origin);
   const result=await dialog.showMessageBox(win,{type:'warning',title:'تأكيد هوية الفرع',
    message:'أنشئ هوية لهذا الفرع فقط بعد التحقق من البصمة عبر قناة المدير الموثوقة.',
    detail:'المؤسسة: '+d.organizationId+'\nالفرع: '+d.branchId+'\nالمستخدم: '+d.userId+'\nالبصمة المركزية: '+pin+'\nمركز التجديد: '+(origin||'غير مهيأ'),
    buttons:['إلغاء','إنشاء الهوية'],defaultId:0,cancelId:0});
   if(result.response!==1)return;
   const identity=store.initialize(d,pin,origin);
   await dialog.showMessageBox(win,{type:'info',message:'تم إنشاء هوية محمية. لم يصدر تفويض بعد.',detail:'بصمة الجهاز: '+identity.hubFingerprint});
   await runtime.start();
  })},
  {label:'تصدير طلب التحدي (مفتاح عام فقط)',click:task(async()=>saveJSON('احفظ طلب التحدي','hub-begin.json',requireStore().registrationRequest()))},
  {label:'توقيع تحدٍّ صادر من بريمير',click:task(async()=>{const c=await openJSON('اختر التحدي المطابق للفرع');if(c)await saveJSON('احفظ إثبات التحدي','hub-proof.json',requireStore().signChallenge(c));})},
  {label:'عرض البصمات وحالة التهيئة',click:task(async()=>{
   const d=requireStore().describe();
   await dialog.showMessageBox(win,{type:'info',message:d?'هوية الفرع المحمية':'لم تُنشأ هوية بعد',detail:d?'المؤسسة: '+d.organizationId+'\nالفرع: '+d.branchId+'\nبصمة الجهاز: '+d.hubFingerprint+'\nبصمة الجهة المركزية: '+d.issuerFingerprint:''});
  })},
  {label:'اعتماد مركز التجديد التلقائي',click:task(async()=>{
   const identity=requireStore().describe();
   if(!identity)throw Error('HUB_IDENTITY_NOT_PROVISIONED');
   const pin=app.commandLine.getSwitchValue('premier-issuer-pin'),origin=app.commandLine.getSwitchValue('premier-renewal-origin');
   if(!origin||pin!==identity.issuerFingerprint)throw Error('MAINTENANCE_ORIGIN_APPROVAL_REQUIRED');
   const confirmed=await dialog.showMessageBox(win,{type:'warning',message:'تحقق من مركز التجديد وبصمة الجهة المركزية مع المدير.',
    detail:origin+'\n'+pin+'\nالفرع: '+identity.branchId,buttons:['إلغاء','اعتماد'],defaultId:0,cancelId:0});
   if(confirmed.response!==1)return;
   store.configureMaintenanceOrigin(origin,pin);
   if(maintenance)await maintenance.run();
  })},
  {label:'استيراد التفويض الموقّع',click:task(()=>install(false))},
  {label:'استيراد لقطة الإبطال الموقّعة',click:task(()=>install(true))},
  {label:'استيراد قرار إيقاف الخادم الموقّع',click:task(async()=>{
   const input=await openJSON('اختر قرار الإيقاف المركزي الموقّع');
   if(input){requireStore();store.validateSuspension(input);await runtime.applyAuthority(input);await maintenance?.run();}
  })},
  {label:'تشغيل HTTPS على شبكة الاختبار',click:task(async()=>{
   if(lastState?.kind!=='running')throw Error('LAN_AUTHORITY_REQUIRED');
   const addresses=[...new Set(Object.values(os.networkInterfaces()).flat().filter(Boolean).map(x=>x.address))].filter(x=>{try{return network(x);}catch{return false;}});
   if(!addresses.length)throw Error('LAN_INTERFACE_NOT_CONFIRMED');
   // Explicit choice, never bind every interface or choose an address silently.
   const choices=addresses.slice(0,8);
   const result=await dialog.showMessageBox(win,{type:'warning',message:'اختر عنوان شبكة الفرع الخاصة للاختبار فقط.',
    detail:'لا تفتح منفذًا على الإنترنت. سيتم إصدار شهادة محلية قصيرة الصلاحية إذا لم توجد شهادة لهذا الجهاز والعنوان. اعتمدها فقط على أجهزة الاختبار.',
    buttons:['إلغاء',...choices],defaultId:0,cancelId:0});
   if(result.response===0)return;
   const state=await runtime.enableLan(choices[result.response-1]);
   await dialog.showMessageBox(win,{type:'info',message:'HTTPS المحلي جاهز للمعاينة فقط.',detail:state.lan.url+'\nSHA-256: '+state.lan.issuerFingerprint+'\nصدّر شهادة الجهة المحلية من القائمة واعتمدها على أجهزة الاختبار بعد مقارنة البصمة.'});
  })},
  {label:'تصدير شهادة HTTPS العامة (.cer)',click:task(async()=>{
   const certificate=new crypto.X509Certificate(runtime.publicLanCertificate());
   const result=await dialog.showSaveDialog(win,{title:'احفظ شهادة الاختبار العامة فقط',defaultPath:path.join(app.getPath('documents'),'Premier-Pilot-LAN.cer'),filters:[{name:'Public certificate',extensions:['cer']}]});
   if(result.canceled||!result.filePath)return;
   const output=path.resolve(result.filePath),rel=path.relative(path.resolve(app.getPath('userData')),output);
   if(path.extname(output).toLowerCase()!=='.cer'||!rel||(!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel)))throw Error('EXPORT_OUTSIDE_PROFILE_REQUIRED');
   fs.writeFileSync(output,certificate.raw,{flag:'wx',mode:0o600});
  })},
  {label:'إيقاف اتصال HTTPS المحلي',click:task(()=>runtime.disableLan())},
  {label:'فتح معاينة Premier المحلية',click:task(async()=>{
   if(lastState?.kind!=='running'||lastState.localUiAvailable!==true||
      !Number.isInteger(lastState.port)||lastState.port<1||lastState.port>65535)throw Error('LOCAL_UI_UNAVAILABLE');
   await shell.openExternal('http://127.0.0.1:'+lastState.port+'/');
  })},
  {label:'إعادة تشغيل الخادم المحلي',click:task(async()=>{requireStore();await runtime.start();})},
  {type:'separator'},{label:'خروج',role:'quit'}
 ]}]));
}
// Lab metadata is injected exclusively in the separate test build. It cannot
// replace the normal application's profile or reopen its suspended identity.
if(isLab){
 const labProfile=path.join(app.getPath('appData'),'PremierOS Branch Hub Local Lab');
 fs.mkdirSync(labProfile,{recursive:true});const info=fs.lstatSync(labProfile);
 if(!info.isDirectory()||info.isSymbolicLink())throw Error('INVALID_LAB_PROFILE');
 app.setPath('userData',labProfile);
}
if(!app.requestSingleInstanceLock()){app.quit();}
else{
 app.on('second-instance',()=>{if(win&&!win.isDestroyed()){if(win.isMinimized())win.restore();win.focus();}});
 app.whenReady().then(async()=>{
  win=new BrowserWindow({title:isLab?'PremierOS Local Lab — TEST ONLY':'PremierOS Branch Hub',width:850,height:560,minWidth:600,minHeight:400,
   webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,devTools:false}});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',e=>e.preventDefault());
  win.webContents.session.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));
  menu();
  try{
   const userData=app.getPath('userData');
   let labFetch;
   if(isLab){
    const {createLabLoopbackFetch,ORIGIN}=require('./lab-loopback-fetch.cjs');
    if(app.commandLine.getSwitchValue('premier-renewal-origin')!==ORIGIN)throw Error('LAB_ORIGIN_REQUIRED');
    const caPath=path.join(process.env.LOCALAPPDATA||'', 'PremierOS-Local-Lab-Issuer','public-ca.pem');
    if(!path.isAbsolute(caPath))throw Error('LAB_CA_NOT_APPROVED');
    labFetch=createLabLoopbackFetch(boundedRead(caPath,16384),app.commandLine.getSwitchValue('premier-lab-ca-pin'));
   }
   const protector=createWindowsProtector(safeStorage);
   store=createProtectedHubStore({userData,protector});
   runtime=createDesktopRuntime({store,userData,...(isLab?{port:3946,lanPort:3948}:{}),onChange:render,lanStore:createWindowsLanStore({userData,protector}),
    localUiDir:app.isPackaged?path.join(process.resourcesPath,"local-ui"):path.join(__dirname,"local-ui")});
   await runtime.start();
   maintenance=createMaintenanceLoop({store,...(labFetch?{request:(proof,options)=>requestMaintenance(proof,{...options,fetchImpl:labFetch})}:{}),applyAuthority:value=>runtime.applyAuthority(value),prepareSuspensionAck:()=>runtime.prepareSuspensionAck(),
    onChange:state=>{maintenanceState=state;if(lastState)render(lastState);}});
   maintenance.start();
   linkFlow=createDesktopLinkFlow({store,...(labFetch?{request:(proof,options)=>requestLink(proof,{...options,fetchImpl:labFetch})}:{}),onChange:state=>{linkState=state;if(lastState)render(lastState);},
    onApproved:async()=>{const state=await runtime.start();if(state.kind!=='running')throw Error('LOCAL_START_NOT_CONFIRMED');await maintenance.run();}});
   if(store.pendingOnlineLink())linkFlow.resume();
  }catch(e){render({kind:'blocked',code:e?.message||'UNCONFIRMED'});}
 });
 app.on('window-all-closed',()=>app.quit());
 app.on('before-quit',event=>{
  if(allowQuit||!runtime)return;
  event.preventDefault();
  if(quitting)return;
  quitting=true;
  void Promise.resolve(linkFlow?.stop()).catch(()=>{}).then(()=>maintenance?.stop()).catch(()=>{}).then(()=>runtime.stop()).catch(()=>{}).finally(()=>{allowQuit=true;app.quit();});
 });
}
