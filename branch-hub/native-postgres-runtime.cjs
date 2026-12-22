'use strict';
// Main-process native database lifecycle. No HTTP/IPC, service install, global
// PostgreSQL configuration, cloud connection, or production migration path.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),net=require('node:net');
const {execFile}=require('node:child_process');
const FORMAT=1,MAJOR=17,OWNER='premier_local_owner';
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const fail=code=>{throw Error(code);};
const id=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{3,80}$/.test(value);
const digest=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const validPort=n=>Number.isInteger(n)&&n>=1024&&n<=65535;
const exists=file=>{try{fs.lstatSync(file);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}};
function safeDir(dir,create=false){
 if(create)fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const stat=fs.lstatSync(dir);
 if(!stat.isDirectory()||stat.isSymbolicLink())fail('NATIVE_PG_UNSAFE_DIRECTORY');
 return dir;
}
function safeFile(file,limit=128*1024*1024){
 const info=fs.lstatSync(file);
 if(!info.isFile()||info.isSymbolicLink()||info.size>limit)fail('NATIVE_PG_UNSAFE_FILE');
 const bytes=fs.readFileSync(file);
 if(bytes.length!==info.size)fail('NATIVE_PG_FILE_CHANGED');
 return bytes;
}
function samePath(a,b){const norm=x=>path.normalize(fs.realpathSync(x));return process.platform==='win32'?norm(a).toLowerCase()===norm(b).toLowerCase():norm(a)===norm(b);}
function runtimeEntries(root){
 safeDir(root);
 const entries=[];
 function walk(dir,relative){
  safeDir(dir);
  for(const name of fs.readdirSync(dir).sort()){
   if(!name||/[\\/:\x00-\x1f]/.test(name)||name==='.'||name==='..')fail('NATIVE_PG_UNSAFE_RUNTIME_PATH');
   const file=path.join(dir,name),rel=relative+'/'+name,stat=fs.lstatSync(file);
   if(stat.isSymbolicLink())fail('NATIVE_PG_UNSAFE_RUNTIME_PATH');
   if(stat.isDirectory())walk(file,rel);
   else if(stat.isFile()){
    const data=safeFile(file);entries.push({path:rel,bytes:data.length,sha256:sha(data)});
   }else fail('NATIVE_PG_UNSAFE_RUNTIME_PATH');
  }
 }
 for(const part of ['bin','lib','share'])walk(path.join(root,part),part);
 const sorted=entries.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 if(sorted.length<4||sorted.length>20000||sorted.reduce((n,x)=>n+x.bytes,0)>1024*1024*1024)fail('NATIVE_PG_RUNTIME_SIZE_INVALID');
 for(const name of ['initdb','pg_ctl','postgres','psql','pg_controldata'])
  if(!sorted.some(x=>x.path==='bin/'+name+'.exe'))fail('NATIVE_PG_RUNTIME_INCOMPLETE');
 return sorted;
}
function createRuntimeManifest(root){
 return Buffer.from(JSON.stringify({format:FORMAT,platform:'win32',arch:'x64',major:MAJOR,files:runtimeEntries(root)}));
}
function verifyRuntime(root,expectedHash){
 if(!path.isAbsolute(root)||!digest(expectedHash))fail('NATIVE_PG_RUNTIME_PIN_REQUIRED');
 const actual=safeFile(path.join(root,'runtime-manifest.json'),16*1024*1024);
 if(sha(actual)!==expectedHash||!actual.equals(createRuntimeManifest(root)))fail('NATIVE_PG_RUNTIME_INTEGRITY_FAILED');
 // No unexpected top-level locations from which DLLs or configuration may load.
 if(fs.readdirSync(root).sort().join(',')!=='bin,lib,runtime-manifest.json,share')fail('NATIVE_PG_RUNTIME_INTEGRITY_FAILED');
 return true;
}
function clusterConfig(port){
 if(!validPort(port))fail('NATIVE_PG_PORT_INVALID');
 return [
  "listen_addresses = '127.0.0.1'",'port = '+port,"unix_socket_directories = ''",
  "password_encryption = 'scram-sha-256'",'ssl = off','fsync = on','synchronous_commit = on','full_page_writes = on',
  'logging_collector = off',"log_statement = 'none'","log_min_error_statement = 'panic'",
  'max_connections = 32','shared_buffers = 64MB',''
 ].join('\n');
}
const HBA='host all all 127.0.0.1/32 scram-sha-256\n';
function binding(scope){
 if(!scope||![scope.organizationId,scope.branchId,scope.hubId].every(id))fail('NATIVE_PG_SCOPE_REQUIRED');
 return [scope.organizationId,scope.branchId,scope.hubId];
}
function validateState(s,scope){
 if(!s||Object.keys(s).sort().join(',')!=='configHash,format,major,password,phase,port,scope,systemId'||s.format!==FORMAT||s.major!==MAJOR||JSON.stringify(s.scope)!==JSON.stringify(binding(scope))||
   !['initializing','ready'].includes(s.phase)||!validPort(s.port)||
   typeof s.password!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(s.password)||
   (s.phase==='ready'?(!/^\d{10,25}$/.test(s.systemId??'')||!digest(s.configHash)):(s.systemId!==null||s.configHash!==null)))fail('NATIVE_PG_IDENTITY_MISMATCH');
 return s;
}
function protectedWrite(file,state,protector,first){
 const encrypted=protector.encrypt(JSON.stringify(state));
 if(!Buffer.isBuffer(encrypted)||encrypted.length<1||encrypted.length>65536)fail('NATIVE_PG_PROTECT_FAILED');
 const temp=path.join(path.dirname(file),'.native-'+crypto.randomUUID()+'.tmp');
 let fd;
 try{
  fd=fs.openSync(temp,'wx',0o600);fs.writeFileSync(fd,encrypted);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
  if(first){fs.linkSync(temp,file);fs.unlinkSync(temp);}
  else{safeFile(file,65536);fs.renameSync(temp,file);}
 }finally{
  if(fd!==undefined)fs.closeSync(fd);
  if(exists(temp))fs.unlinkSync(temp);
 }
}
async function freePort(){
 return await new Promise((resolve,reject)=>{
  const server=net.createServer();server.once('error',reject);
  server.listen({host:'127.0.0.1',port:0,exclusive:true},()=>{const port=server.address().port;server.close(err=>err?reject(err):resolve(port));});
 });
}
function environment(bin,extra={}){
 const env={};
 for(const k of ['SystemRoot','WINDIR','SYSTEMDRIVE','TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA','COMSPEC','HOMEDRIVE','HOMEPATH','PATHEXT','USERNAME','USERDOMAIN'])
  if(process.env[k]!==undefined)env[k]=process.env[k];
 const win=process.env.SystemRoot||process.env.WINDIR||'C:\\Windows';
 return {...env,PATH:[bin,path.join(win,'System32'),win].join(path.delimiter),LC_ALL:'C',PGCONNECT_TIMEOUT:'5',PGSSLMODE:'disable',...extra};
}
function createRunner(root){
 const bin=path.join(root,'bin');
 return function run(tool,args,{input,password,stdinPrompt=false,timeout=60000}={}){
  if(!['initdb','pg_ctl','postgres','psql','pg_controldata'].includes(tool))fail('NATIVE_PG_COMMAND_DENIED');
  return new Promise((resolve,reject)=>{
   const child=execFile(path.join(bin,tool+'.exe'),args,{cwd:bin,env:environment(bin,{...(password?{PGPASSWORD:password}:{}),...(stdinPrompt?{OSTYPE:'msys'}:{})}),
    windowsHide:true,encoding:'utf8',timeout,maxBuffer:2*1024*1024},(error,stdout,stderr)=>{
     if(error&&typeof error.code!=='number')return reject(Error('NATIVE_PG_'+tool.toUpperCase()+'_UNCONFIRMED'));
     resolve({code:error?.code??0,stdout,stderr});
   });
   child.stdin?.on('error',()=>{});child.stdin?.end(input);
  });
 };
}
function ok(result,code){if(result.code!==0)fail(code);return result.stdout;}
function createNativePostgresRuntime({runtimeRoot,manifestHash,userData,scope,protector,isAuthorized}={}){
 if(process.platform!=='win32'||process.arch!=='x64')fail('NATIVE_PG_WINDOWS_X64_REQUIRED');
 if(!path.isAbsolute(userData)||!protector||typeof protector.encrypt!=='function'||typeof protector.decrypt!=='function'||typeof isAuthorized!=='function')fail('NATIVE_PG_CONFIG_REQUIRED');
 binding(scope);
 const ownerScope=Object.freeze({...scope}),root=path.join(userData,'native-postgres'),identityFile=path.join(root,'identity.dpapi'),
  data=path.join(root,'cluster'),staging=path.join(root,'cluster-initializing'),log=path.join(root,'postgres.log');
 const run=createRunner(runtimeRoot);
 let state=null,active=false,queue=Promise.resolve();
 const serialize=fn=>{const p=queue.then(fn);queue=p.catch(()=>{});return p;};
 const assertAuthority=()=>{if(isAuthorized()!==true)fail('NATIVE_PG_AUTHORITY_REQUIRED');};
 function load(){
  safeDir(root);
  if(!exists(identityFile))fail('NATIVE_PG_IDENTITY_RECOVERY_REQUIRED');
  let value;
  try{value=JSON.parse(protector.decrypt(safeFile(identityFile,65536)));}catch{fail('NATIVE_PG_IDENTITY_UNREADABLE');}
  return validateState(value,ownerScope);
 }
 async function systemId(dir){
  safeDir(dir);
  if(safeFile(path.join(dir,'PG_VERSION'),32).toString().trim()!==String(MAJOR))fail('NATIVE_PG_MAJOR_MISMATCH');
  const out=ok(await run('pg_controldata',[dir]),'NATIVE_PG_CONTROL_READ_FAILED');
  const result=out.match(/^Database system identifier:\s*(\d{10,25})\s*$/m);
  if(!result)fail('NATIVE_PG_CONTROL_READ_FAILED');
  return result[1];
 }
 async function initialize(){
  assertAuthority();safeDir(userData);safeDir(root,true);
  if(fs.readdirSync(root).length!==0)fail('NATIVE_PG_IDENTITY_RECOVERY_REQUIRED');
  const s={format:FORMAT,major:MAJOR,scope:binding(ownerScope),phase:'initializing',port:await freePort(),password:crypto.randomBytes(32).toString('base64url'),systemId:null,configHash:null};
  protectedWrite(identityFile,s,protector,true);
  // PostgreSQL's Windows simple_prompt explicitly supports stdin/stderr
  // when OSTYPE=msys (src/common/sprompt.c in PG17). Use its two prompts
  // with pipes; no console, plaintext file, trust auth or elevated postgres
  // single-user process. initdb itself runs its required restricted bootstrap.
  const init=await run('initdb',['-D',staging,'--username='+OWNER,'--auth=scram-sha-256','--pwprompt','--encoding=UTF8','--locale=C','--no-instructions'],{
    input:s.password+'\n'+s.password+'\n',stdinPrompt:true,timeout:120000
  });
  ok(init,'NATIVE_PG_INITDB_FAILED');
  fs.writeFileSync(path.join(staging,'pg_hba.conf'),HBA,{mode:0o600});
  fs.appendFileSync(path.join(staging,'postgresql.conf'),'\n'+clusterConfig(s.port));
  s.systemId=await systemId(staging);
  s.configHash=sha(safeFile(path.join(staging,'postgresql.conf'),1024*1024));
  assertAuthority();
  fs.renameSync(staging,data);
  s.phase='ready';protectedWrite(identityFile,s,protector,false);
  return s;
 }
 function ensureFiles(s){
  safeDir(data);
  if(exists(staging))fail('NATIVE_PG_IDENTITY_RECOVERY_REQUIRED');
  if(safeFile(path.join(data,'pg_hba.conf'),8192).toString()!==HBA)fail('NATIVE_PG_ACCESS_CONFIG_CHANGED');
  // Refuse unexpected overrides, include directives, or changed listen/auth
  // settings. Exact bootstrap file and auto-conf are pinned below.
  const config=path.join(data,'postgresql.conf');
  if(!safeFile(config,1024*1024).toString().endsWith(clusterConfig(s.port)))fail('NATIVE_PG_ACCESS_CONFIG_CHANGED');
  if(sha(safeFile(config,1024*1024))!==s.configHash)fail('NATIVE_PG_ACCESS_CONFIG_CHANGED');
  const auto=safeFile(path.join(data,'postgresql.auto.conf'),8192).toString();
  if(auto.split(/\r?\n/).some(line=>line.trim()&&!line.trim().startsWith('#')))fail('NATIVE_PG_ACCESS_CONFIG_CHANGED');
 }
 async function status(){return (await run('pg_ctl',['-D',data,'status'],{timeout:10000})).code;}
 async function verifyServer(s){
  const result=await run('psql',['-X','-w','-A','-t','-h','127.0.0.1','-p',String(s.port),'-U',OWNER,'-d','postgres','-v','ON_ERROR_STOP=1','-c',
   "select json_build_object('system',(select system_identifier::text from pg_control_system()),'data',current_setting('data_directory'),'host',current_setting('listen_addresses'),'port',current_setting('port'),'sync',current_setting('synchronous_commit'),'fsync',current_setting('fsync'),'fpw',current_setting('full_page_writes'),'user',current_user,'scram',(select rolpassword like 'SCRAM-SHA-256$%' from pg_authid where rolname=current_user),'server',host(inet_server_addr()),'major',current_setting('server_version_num')::int/10000)"],{password:s.password,timeout:15000});
  if(result.code!==0)fail('NATIVE_PG_SERVER_UNCONFIRMED');
  let row;try{row=JSON.parse(result.stdout.trim());}catch{fail('NATIVE_PG_SERVER_UNCONFIRMED');}
  if(row.system!==s.systemId||row.user!==OWNER||row.scram!==true||row.host!=='127.0.0.1'||row.server!=='127.0.0.1'||row.port!==String(s.port)||row.sync!=='on'||row.fsync!=='on'||row.fpw!=='on'||row.major!==MAJOR||!samePath(row.data,data))fail('NATIVE_PG_SERVER_IDENTITY_MISMATCH');
  return row;
 }
 async function startCurrent(){
  assertAuthority();active=false;verifyRuntime(runtimeRoot,manifestHash);
  if(!exists(root)){state=await initialize();}
  else if(!exists(identityFile)&&fs.readdirSync(safeDir(root)).length===0){state=await initialize();}
  else state=load();
  if(state.phase!=='ready')fail('NATIVE_PG_IDENTITY_RECOVERY_REQUIRED');
  ensureFiles(state);
  if(await systemId(data)!==state.systemId)fail('NATIVE_PG_CLUSTER_MISMATCH');
  assertAuthority();
  const current=await status();
  if(current===3){
   if(exists(log))safeFile(log,128*1024*1024);
   ok(await run('pg_ctl',['-D',data,'-l',log,'-w','-t','60','start'],{timeout:90000}),'NATIVE_PG_START_UNCONFIRMED');
  }else if(current!==0)fail('NATIVE_PG_STATUS_UNCONFIRMED');
  await verifyServer(state);assertAuthority();active=true;
  return Object.freeze({kind:'running',major:MAJOR});
 }
 async function stopCurrent(){
  active=false;
  if(!exists(root))return {kind:'stopped'};
  state=load();
  if(state.phase!=='ready')fail('NATIVE_PG_IDENTITY_RECOVERY_REQUIRED');
  verifyRuntime(runtimeRoot,manifestHash);ensureFiles(state);
  if(await systemId(data)!==state.systemId)fail('NATIVE_PG_CLUSTER_MISMATCH');
  const current=await status();
  if(current===3)return {kind:'stopped'};
  if(current!==0)fail('NATIVE_PG_STATUS_UNCONFIRMED');
  // Never use a PID or stop an unrelated installed service. Authenticate and
  // verify the system identifier/data directory before stopping this cluster.
  await verifyServer(state);
  ok(await run('pg_ctl',['-D',data,'-m','fast','-w','-t','60','stop'],{timeout:90000}),'NATIVE_PG_STOP_UNCONFIRMED');
  if(await status()!==3)fail('NATIVE_PG_STOP_UNCONFIRMED');
  return {kind:'stopped'};
 }
 return Object.freeze({
  start(){return serialize(startCurrent);},stop(){return serialize(stopCurrent);},
  // Privileged DB driver only; never in a status, renderer or network response.
  connectionOptions(){assertAuthority();if(!active||!state)fail('NATIVE_PG_NOT_RUNNING');
   return Object.freeze({host:'127.0.0.1',port:state.port,user:OWNER,password:state.password,database:'postgres'});}
 });
}
module.exports={createNativePostgresRuntime,createRuntimeManifest,verifyRuntime,clusterConfig,HBA,validateState};
