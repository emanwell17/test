import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {join} from 'node:path';
export function flixVpsUrl(value){
 try{const u=new URL(value);return u.origin==='https://vps-65a08dc7.vps.ovh.ca'&&!u.username&&!u.password&&!u.hash&&/^\/(svt|trtv|d4k|dino|cloud)\/hls\/\d+\.m3u8$/.test(u.pathname)?u.href:null;}catch{return null;}
}
export function flixTokenExpiry(value){
 try{const u=new URL(value);if(!flixVpsUrl(u.href))return null;const token=u.searchParams.get('t');const data=JSON.parse(Buffer.from(token.split('.')[0],'base64url').toString());
  if(data.sid!=null&&String(data.sid)!==u.pathname.match(/\/(\d+)\.m3u8$/)[1])throw Error('Channel token mismatch');
  return Number.isFinite(data.exp)&&data.exp>0?data.exp*1000:null;
 }catch(error){if(error.message==='Channel token mismatch')throw error;return null;}
}
export function createFlixnestResolver({dataRoot,fetcher=(...args)=>fetch(...args),now=Date.now,marginMs=60000,onPersistError=()=>console.warn('Selected source cache could not be saved; using memory cache')}={}){
 const file=join(dataRoot,'selected-flixnest-sources.json');const cache=new Map(),pending=new Map(),retryAt=new Map();let loaded,saving=Promise.resolve();
 const persist=()=>{saving=saving.catch(()=>{}).then(async()=>{await mkdir(dataRoot,{recursive:true,mode:0o700});const temp=file+'.'+process.pid+'.tmp';await writeFile(temp,JSON.stringify({version:1,entries:[...cache]}),{mode:0o600});await rename(temp,file);});return saving;};
 async function load(){if(!loaded)loaded=(async()=>{try{const data=JSON.parse(await readFile(file,'utf8'));if(data.version===1)for(const [key,record]of data.entries||[]){if(/^[a-f0-9]{64}$/.test(key)&&flixVpsUrl(record.url)&&record.expiresAt>now()+5000&&Number.isFinite(record.cacheUntil))cache.set(key,record);}}catch{}})();return loaded;}
 return async stableUrl=>{
  const stable=new URL(stableUrl);if(stable.origin!=='https://live.flixnest.app'||stable.username||stable.password||stable.search||stable.hash||!/^\/u\/[A-Za-z0-9_.-]+\/live\/stream\/[^/]+\.m3u8$/.test(stable.pathname))throw Error('Invalid Flixnest channel');
  await load();const key=createHash('sha256').update(stable.href).digest('hex'),hit=cache.get(key);
  if(hit&&hit.cacheUntil>now()&&hit.expiresAt>now()+5000)return hit.url;
  if(pending.has(key))return pending.get(key);
  if((retryAt.get(key)||0)>now()){if(hit&&hit.expiresAt>now()+5000)return hit.url;throw Error('Channel resolution cooling down');}
  const job=(async()=>{
   const response=await fetcher(stable.href,{signal:AbortSignal.timeout(45000)});
   try{
    if(!response.ok)throw Error('IPTV HTTP '+response.status);
    const url=flixVpsUrl(response.url);if(!url)throw Error('Invalid playback source');
    // The claim is a cache hint only; we never change the provider's signed token.
    const expiresAt=flixTokenExpiry(url)||now()+5*60000;
    if(expiresAt<=now()+5000)throw Error('Playback source expired');
    const cacheUntil=Math.min(expiresAt-5000,Math.max(expiresAt-marginMs,now()+30000));
    cache.delete(key);cache.set(key,{url,expiresAt,cacheUntil});retryAt.delete(key);
    while(cache.size>1000)cache.delete(cache.keys().next().value);
    // Disk availability must not invalidate a successfully resolved source.
    await persist().catch(()=>{onPersistError();});return url;
   }finally{try{await response.body?.cancel();}catch{}}
  })().catch(error=>{retryAt.set(key,now()+30000);if(hit&&hit.expiresAt>now()+5000)return hit.url;throw error;}).finally(()=>pending.delete(key));
  pending.set(key,job);return job;
 };
}
