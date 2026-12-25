'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
if(process.platform!=='win32')throw Error('Windows DPAPI smoke requires Windows');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'premier-dpapi-'));
try{
 for(const phase of ['create','reopen','stopped']){
  const child=spawnSync(require('electron'),[path.join(__dirname,'windows-dpapi-smoke.cjs'),phase,root],{stdio:'inherit',timeout:180000,windowsHide:true});
  if(child.error)throw child.error;
  if(child.status!==0)throw Error('Electron DPAPI process failed: '+phase+' ('+child.status+')');
 }
}finally{fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
