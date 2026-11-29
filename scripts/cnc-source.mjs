import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {channelIdentity} from '../src/daddy-matching.js';
import {excludedCodec} from '../shared/stream-tier.js';

export function cncMediaUrl(value){
 try{const u=new URL(value);return u.origin==='https://sxcce.dpdns.org'&&!u.username&&!u.password&&!u.search&&!u.hash&&/^\/live\/\d+\.m3u8$/.test(u.pathname)?u.href:null;}catch{return null;}
}
export function canonicalCncName(value){
 let name=String(value).normalize('NFKC').trim();
 const ex=name.match(/^EXYU\|\s*(.*?)(?:\s+(SR|HR|BIH|SLO))(\s*\[BK\])?$/i);
 if(ex)return `${{SR:'RS',HR:'HR',BIH:'BA',SLO:'SI'}[ex[2].toUpperCase()]}: ${ex[1]}${ex[3]?' BACKUP':''}`;
 name=name.replace(/^(?:ASIA|UEFA|LATIN)-([A-Z]{2})\|/i,'$1|').replace(/^PPV\|\s*/i,'PPV: ').replace(/^LATIN-ARG\|/i,'AR:').replace(/^ARG[:|]/i,'AR:').replace(/^DE\|/i,'DE:').replace(/^([A-Z]{2})\|\s*/i,'$1: ');
 return name.replace(/\bSPORT DIGITAL\b/gi,'SPORTDIGITAL').trim();
}
export function cncChannels(metas){
 const result=new Map();
 for(const meta of metas||[])try{
  if(!String(meta.id).startsWith('cnc:'))continue;
  const decoded=Buffer.from(meta.id.slice(4),'base64').toString('utf8');
  if(!decoded.startsWith('ClownIPTV::'))continue;
  const source=JSON.parse(decoded.slice('ClownIPTV::'.length));
  const url=cncMediaUrl(source.url),name=canonicalCncName(source.name||meta.name);
  if(!url||source.adult||!name||/dstv/i.test(name)||excludedCodec({name}))continue;
  result.set(url,{id:createHash('sha256').update(url).digest('hex').slice(0,24),name,url,provider:'Clown IPTV'});
 }catch{}
 return [...result.values()];
}
export function matchingCncChannels(names,channels){
 const normalize=value=>channelIdentity(canonicalCncName(value).replace(/\bARENA\s+(\d+)\s+PREMIUM\b/gi,'ARENA PREMIUM $1').replace(/\s*·\s*(?:LIVE|HD|UHD|FHD)\s*$/i,'').replace(/\s*\[(?:BK|BACKUP)\]/gi,'').replace(/\bBACKUP\b/gi,''));
 const selected=new Map();
 for(const wanted of names){
  const a=normalize(wanted);
  const candidates=channels.filter(entry=>a.name&&normalize(entry.name).name===a.name);
  const regions=new Set(candidates.map(entry=>normalize(entry.name).region));
  for(const entry of candidates){const b=normalize(entry.name);if((a.region&&a.region===b.region)||(!a.region&&regions.size===1))selected.set(entry.id,entry);}
 }
 return [...selected.values()];
}
export function createCncCatalog({manifestUrl,dataRoot,fetcher=fetch,now=Date.now}){
 const base=manifestUrl.replace(/\/manifest\.json$/,''),fingerprint=createHash('sha256').update(manifestUrl+'|sports-index-v3').digest('hex');
 const file=join(dataRoot,'cnc-channels.json');let snapshot,pending,loaded=false,retryAt=0,saving=Promise.resolve();
 const searches=new Map(),searchPending=new Map();
 const persist=()=>{saving=saving.catch(()=>{}).then(async()=>{await mkdir(dataRoot,{recursive:true});await writeFile(file+'.tmp',JSON.stringify({fingerprint,...snapshot}));await rename(file+'.tmp',file);});return saving;};
 async function catalog({refresh=false}={}){
  if(!loaded){loaded=true;try{const saved=JSON.parse(await readFile(file,'utf8'));if(saved.fingerprint===fingerprint&&Array.isArray(saved.channels))snapshot={savedAt:saved.savedAt,channels:saved.channels.filter(c=>cncMediaUrl(c.url)&&!excludedCodec(c)).map(c=>({...c,name:canonicalCncName(c.name)}))};}catch{}}
  if(snapshot&&!refresh&&(now()-snapshot.savedAt<86400000||now()<retryAt))return snapshot.channels;
  if(!pending)pending=(async()=>{
   const queries=['','sport','espn','ppv','event','tsn','dazn','nbc','cbs','fox'];
   const metas=[];
   for(let offset=0;offset<queries.length;offset+=3){
    const pages=await Promise.all(queries.slice(offset,offset+3).map(async query=>{
     const collected=[],seen=new Set();
     for(let skip=0;skip<10000;skip+=100){
      const path=query?'search='+encodeURIComponent(query)+'&skip='+skip:'skip=0';
      const r=await fetcher(base+'/catalog/tv/cnc_ClownIPTV_tv/'+path+'.json',{signal:AbortSignal.timeout(25000),redirect:'error'});
      if(!r.ok)throw Error('CNC channel catalog unavailable');
      const data=await r.json();if(!Array.isArray(data.metas))throw Error('Invalid CNC channel catalog');
      const fresh=data.metas.filter(meta=>!seen.has(meta.id));for(const meta of fresh)seen.add(meta.id);collected.push(...fresh);
      if(!query||data.metas.length<100||!fresh.length)break;
     }
     return collected;
    }));metas.push(...pages.flat());
   }
   const channels=cncChannels(metas);if(!channels.length)throw Error('CNC returned no compatible channels');
   snapshot={savedAt:now(),channels};retryAt=0;
   await persist();
   return channels;
  })().catch(error=>{retryAt=now()+30000;throw error;}).finally(()=>pending=null);
  if(snapshot&&!refresh){void pending.catch(()=>{});return snapshot.channels;}
  return pending;
 }
 catalog.search=async query=>{
  query=String(query||'').trim().slice(0,100);if(query.length<3)return [];
  const key=query.toLowerCase(),hit=searches.get(key);if(hit?.expires>now())return hit.channels;
  if(searchPending.has(key))return searchPending.get(key);
  const job=(async()=>{
   await catalog();
   const r=await fetcher(base+'/catalog/tv/cnc_ClownIPTV_tv/search='+encodeURIComponent(query)+'.json',{signal:AbortSignal.timeout(20000),redirect:'error'});
   if(!r.ok)throw Error('CNC channel search unavailable');const channels=cncChannels((await r.json()).metas);
   if(channels.length){snapshot.channels=[...new Map([...snapshot.channels,...channels].map(channel=>[channel.id,channel])).values()];await persist();}
   searches.set(key,{channels,expires:now()+10*60000});while(searches.size>1000)searches.delete(searches.keys().next().value);
   return channels;
  })().finally(()=>searchPending.delete(key));searchPending.set(key,job);return job;
 };
 return catalog;
}

