// Server-only envelope encryption. Persist ciphertext, never a plaintext key.
// Master key must be a server secret, not a public env variable or database row.
export type ProviderEnvelope={v:1;iv:string;ciphertext:string};
export type ProviderIdentity={id:string;provider:string;accountId:string};
const encoder=new TextEncoder();
const decoder=new TextDecoder('utf-8',{fatal:true});
const b64=(bytes:Uint8Array)=>btoa(Array.from(bytes,b=>String.fromCharCode(b)).join(''));
const unb64=(value:string)=>Uint8Array.from(atob(value),c=>c.charCodeAt(0));
function additional(identity:ProviderIdentity){
  if(!identity.id||!identity.provider||!identity.accountId)throw Error('INVALID_PROVIDER_IDENTITY');
  return encoder.encode(JSON.stringify(['premier-provider-key-v1',identity.id,identity.provider,identity.accountId]));
}
async function master(value:string){
  let raw:ReturnType<typeof unb64>;
  try{raw=unb64(value);}catch{throw Error('VAULT_UNAVAILABLE');}
  if(raw.length!==32)throw Error('VAULT_UNAVAILABLE');
  return crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);
}
export async function sealProviderKey(masterSecret:string,identity:ProviderIdentity,key:string):Promise<ProviderEnvelope>{
  if(typeof key!=='string'||key.trim()!==key||key.length<8||key.length>512||Array.from(key).some(c=>c.charCodeAt(0)<33||c.charCodeAt(0)>126))throw Error('INVALID_PROVIDER_KEY');
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:additional(identity),tagLength:128},await master(masterSecret),encoder.encode(key));
  return {v:1,iv:b64(iv),ciphertext:b64(new Uint8Array(encrypted))};
}
export async function openProviderKey(masterSecret:string,identity:ProviderIdentity,envelope:ProviderEnvelope):Promise<string>{
  try{
    if(envelope.v!==1||envelope.iv.length!==16||envelope.ciphertext.length>800)throw Error();
    const iv=unb64(envelope.iv),cipher=unb64(envelope.ciphertext);
    if(iv.length!==12||cipher.length<24||cipher.length>528)throw Error();
    return decoder.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:additional(identity),tagLength:128},await master(masterSecret),cipher));
  }catch{throw Error('PROVIDER_KEY_UNAVAILABLE');}
}
