'use strict';
// CI use only: copy the relocatable runtime directories, never the runner's
// installed service/data/credentials. No binaries are published by this job.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {createRuntimeManifest,verifyRuntime}=require('../../../branch-hub/native-postgres-runtime.cjs');
const [source,destination]=process.argv.slice(2);
if(process.platform!=='win32'||process.arch!=='x64'||process.env.CI!=='true'||!source||!destination||
 !path.isAbsolute(source)||!path.isAbsolute(destination)||fs.existsSync(destination)||source===destination)throw Error('WINDOWS_RUNTIME_CI_ONLY');
const version=execFileSync(path.join(source,'bin','postgres.exe'),['--version'],{encoding:'utf8',windowsHide:true});
if(!/PostgreSQL\) 17\./.test(version))throw Error('WINDOWS_POSTGRES_17_REQUIRED');
fs.mkdirSync(destination,{recursive:true});
for(const part of ['bin','lib','share'])fs.cpSync(path.join(source,part),path.join(destination,part),{recursive:true,errorOnExist:true,force:false,dereference:false});
const bytes=createRuntimeManifest(destination);
fs.writeFileSync(path.join(destination,'runtime-manifest.json'),bytes,{flag:'wx'});
const pin=crypto.createHash('sha256').update(bytes).digest('hex');verifyRuntime(destination,pin);
process.stdout.write(pin);
