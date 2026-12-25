'use strict';
const fs=require('node:fs');
const path=require('node:path');
const MAX_FILE=16*1024*1024;
const MAX_TOTAL=64*1024*1024;
const MIME={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8',
 '.woff2':'font/woff2','.woff':'font/woff','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg',
 '.webp':'image/webp','.svg':'image/svg+xml'};
const CSP="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; media-src 'self'; connect-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// Only the packaged build is used by the desktop runtime. No directory walk
// from a request URL, arbitrary file read, SPA fallback, or user data in HTML.
// Hold the finite allowlisted build in memory for a coherent serving generation.
function loadLocalUi(root){
 const files=new Map();let total=0;
 const add=(url,filename,ext)=>{
  const st=fs.lstatSync(filename);
  if(!st.isFile()||st.isSymbolicLink()||st.size<1||st.size>MAX_FILE||total+st.size>MAX_TOTAL)
   throw Error('LOCAL_UI_INVALID_ASSET');
  const bytes=fs.readFileSync(filename);
  if(bytes.length!==st.size)throw Error('LOCAL_UI_INVALID_ASSET');
  total+=bytes.length;files.set(url,{bytes,type:MIME[ext]});
 };
 if(!fs.lstatSync(root).isDirectory()||fs.lstatSync(root).isSymbolicLink())throw Error('LOCAL_UI_INVALID_ROOT');
 add('/',path.join(root,'local-hub-preview.html'),'.html');
 const assetDir=path.join(root,'assets'),st=fs.lstatSync(assetDir);
 if(!st.isDirectory()||st.isSymbolicLink())throw Error('LOCAL_UI_INVALID_ASSETS');
 for(const name of fs.readdirSync(assetDir)){
  const ext=path.extname(name);
  if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/.test(name)||ext==='.html'||!Object.hasOwn(MIME,ext))
   throw Error('LOCAL_UI_INVALID_ASSET');
  add('/assets/'+name,path.join(assetDir,name),ext);
 }
 if(![...files.keys()].some(k=>k.endsWith('.js'))||![...files.keys()].some(k=>k.endsWith('.css')))
  throw Error('LOCAL_UI_INCOMPLETE');
 return Object.freeze({
  matches(req){return (req.method==='GET'||req.method==='HEAD')&&files.has(req.url);},
  serve(req,res){
   if(req.method!=='GET'&&req.method!=='HEAD')return false;
   const file=files.get(req.url);
   if(!file)return false;
   res.writeHead(200,{'content-type':file.type,'content-length':file.bytes.length,'cache-control':'no-store',
    'content-security-policy':CSP,'x-content-type-options':'nosniff','x-frame-options':'DENY',
    'referrer-policy':'no-referrer','permissions-policy':'camera=(), microphone=(), geolocation=()'});
   res.end(req.method==='HEAD'?undefined:file.bytes);return true;
  }
 });
}
module.exports={loadLocalUi};
