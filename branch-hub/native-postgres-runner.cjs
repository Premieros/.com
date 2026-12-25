'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
if(process.platform!=='win32'||process.env.CI!=='true')throw Error('NATIVE_WINDOWS_CI_ONLY');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'premier-native-pg-'));
let completed=false;
try{
 for(const phase of ['create','reopen','stopped']){
  const result=spawnSync(require('electron'),[path.join(__dirname,'native-postgres-smoke.cjs'),phase,root],{stdio:'inherit',windowsHide:true,timeout:720000});
  if(result.error||result.status!==0)throw Error('Native PostgreSQL Electron phase failed: '+phase+' ('+result.status+')');
 }
 completed=true;
}finally{
 // Never remove a profile that might still have a live or uncertain cluster.
 // The disposable CI runner owns the remaining files if a test fails.
 if(completed)fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:300});
}
