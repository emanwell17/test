import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {excludedCodec,isFourK} from '../shared/stream-tier.js';
import {channelIdentity} from '../src/daddy-matching.js';
import {createPenguPicker,probePenguMedia} from './pengu-probe.mjs';

export function penguManifest(value){
 const u=new URL(value);if(u.origin!=='https://pengu.uk'||u.username||u.password||u.search||u.hash||!/^\/[^/]+\/manifest\.json$/.test(u.pathname))throw Error('Invalid Pengu manifest');
 const config=JSON.parse(decodeURIComponent(u.pathname.split('/')[1]));if(typeof config.auth_token!=='string'||!config.auth_token)throw Error('Missing Pengu access token');return u.href;
}
export function penguReference(value){try{const u=new URL(value);if(u.origin!=='https://pengu.uk'||u.username||u.password||u.search||u.hash||!/^\/[^/]+\/stream\/tv\/pp-live(?:%3A|:)[\w~%=-]+\.json$/.test(u.pathname))return null;penguManifest(u.origin+'/'+u.pathname.split('/')[1]+'/manifest.json');return u.href;}catch{return null;}}
export function penguMediaUrl(value){try{const u=new URL(value);return u.origin==='https://pengu.uk'&&!u.username&&!u.password&&!u.hash&&[...u.searchParams.keys()].every(k=>k==='psig')&&u.searchParams.has('psig')&&/^\/hls\/pengutv\/(?:[\w-]+\/index\.m3u8|resource\/[\w-]+\/\d+_\d+\.ts)$/.test(u.pathname)?u.href:null;}catch{return null;}}
export function penguExpiry(value){try{if(!penguMediaUrl(value))return null;const n=Number(new URL(value).searchParams.get('psig').split('.')[0]);return Number.isFinite(n)&&n>0?n*1000:null;}catch{return null;}}
export function createPenguCatalog({manifestUrl,dataRoot,fetcher=(...args)=>fetch(...args),now=Date.now}){
 const base=penguManifest(manifestUrl).replace(/\/manifest\.json$/,''),fingerprint=createHash('sha256').update(base+'|sports-v4-english-regions').digest('hex');
 const file=join(dataRoot,'pengu-channels.json');let channels=[],savedAt=0,loaded,pending,retryAt=0,saving=Promise.resolve();const searches=new Map(),searchPending=new Map();const budget=[];
 const persist=()=>saving=saving.catch(()=>{}).then(async()=>{await mkdir(dataRoot,{recursive:true});const temp=file+'.'+process.pid+'.tmp';await writeFile(temp,JSON.stringify({fingerprint,savedAt,channels}),{mode:0o600});await rename(temp,file);});
 async function load(){if(!loaded)loaded=(async()=>{try{const d=JSON.parse(await readFile(file,'utf8'));if(d.fingerprint===fingerprint){channels=(d.channels||[]).filter(c=>penguReference(c.url));savedAt=d.savedAt||0;}}catch{}})();await loaded;}
 async function query(text,skip=0){const suffix='search='+encodeURIComponent(text)+'&skip='+skip+'&limit=100';const r=await fetcher(base+'/catalog/tv/pp-live-channels/'+suffix+'.json',{signal:AbortSignal.timeout(25000),redirect:'error'});if(!r.ok)throw Error('Pengu channel metadata HTTP '+r.status);return (await r.json()).metas||[];}
 function merge(metas){const entries=new Map(channels.map(c=>[c.id,c]));for(const m of metas){if(!/^pp-live:pengutv~[\w-]+$/.test(m.id||''))continue;
  let name=String(m.name||'').replace(/^📺\s*/,'').replace(/^\[([A-Z]{2})\]\s*/,'$1: ').trim();
  // Keep the channel title (the description can be only a category).
  name=name.replace(/^([A-Z]{2,3})\s*[┃|:]\s*/,(_,region)=>({ARG:'AR',USA:'US',GBR:'UK',CAN:'CA'}[region]||region)+': ');
  if(!name||excludedCodec({name})||/dstv/i.test(name))continue;const url=base+'/stream/tv/'+encodeURIComponent(m.id)+'.json';const id=createHash('sha256').update(url).digest('hex').slice(0,24);entries.set(id,{id,name,url,provider:'PenguPlay'});
 }channels=[...entries.values()];}
 async function catalog({refresh=false}={}){await load();if(now()<retryAt){if(channels.length)return channels;throw Error('Pengu metadata cooling down');}if(channels.length&&(!refresh&&now()-savedAt<86400000||now()-savedAt<30*60000))return channels;
  if(!pending)pending=(async()=>{for(const text of ['usa network','main event','NZ: SKY','nbc','cbs','fox','sport','sky','espn','bein','dazn','arena','canal','tsn','tnt','cricket','laliga','movistar','match tv']){for(let skip=0;skip<400;skip+=100){const metas=await query(text,skip);merge(metas);if(metas.length<100)break;}}savedAt=now();await persist();return channels;})().catch(error=>{retryAt=now()+5*60000;throw error;}).finally(()=>pending=null);
  if(channels.length&&!refresh){void pending.catch(()=>{});return channels;}return pending;
 }
 catalog.search=async (text,{priority=false}={})=>{await load();text=String(text||'').trim().slice(0,100);if(text.length<3)return [];const key=text.toLowerCase();if((searches.get(key)||0)>now())return channels;if(searchPending.has(key))return searchPending.get(key);
  while(budget.length&&budget[0]<now()-3600000)budget.shift();if(budget.length>=(priority?60:40))return channels;budget.push(now());
  const job=(async()=>{const metas=await query(text);merge(metas);searches.set(key,now()+(metas.length?86400000:30*60000));await persist();return channels;})().catch(error=>{searches.set(key,now()+5*60000);throw error;}).finally(()=>searchPending.delete(key));searchPending.set(key,job);return job;
 };catalog.revision=()=>channels.length;return catalog;
}
export function penguChannelStreams(streams,channel){
 if(!channel?.name)return [];
 const normalize=value=>channelIdentity(String(value).normalize('NFKC').replace(/\bARENA\s+(\d+)\s+PREMIUM\b/gi,'ARENA PREMIUM $1'));
 const wanted=normalize(channel.name);
 const matches=(streams||[]).flatMap(stream=>{
  const label=String(stream.description||'').match(/^🍿\s*(.+)$/mu)?.[1]||String(stream.title||'').split('\n')[0].replace(/^🍿\s*/u,'').trim();
  if(!label)return [];
  const actual=normalize(label);
  return wanted.name&&actual.name===wanted.name?[{stream,region:actual.region}]:[];
 });
 const regions=new Set(matches.map(match=>match.region));
 return matches.filter(match=>wanted.region?match.region===wanted.region:regions.size===1).map(match=>match.stream);
}
export function createResolutionLimiter({concurrency=4,maxQueued=24,waitMs=15000}={}){
 let active=0;const queue=[];
 const busy=()=>Object.assign(Error('Playback preparation busy; retry shortly'),{status:503,code:'RESOLUTION_BUSY'});
 function start(job){active++;clearTimeout(job.timer);Promise.resolve().then(job.run).then(job.resolve,job.reject).finally(()=>{active--;const next=queue.shift();if(next)start(next);});}
 return run=>new Promise((resolve,reject)=>{
  const job={run,resolve,reject};
  if(active<concurrency){start(job);return;}
  if(queue.length>=maxQueued){reject(busy());return;}
  job.timer=setTimeout(()=>{const index=queue.indexOf(job);if(index>=0){queue.splice(index,1);reject(busy());}},waitMs);
  queue.push(job);
 });
}
export function createPenguResolver({fetcher=(...args)=>fetch(...args),now=Date.now,probe,limit=createResolutionLimiter()}={}){
 const saved=new Map(),pending=new Map(),retryAt=new Map();const picker=createPenguPicker({now,probe:probe||((url,{signal})=>probePenguMedia(url,{signal,fetcher}))});
 const resolve=async (reference,channel)=>{
  const permit4k=Boolean(channel?.locked||isFourK(channel||{})),key=reference+'|'+permit4k;
  if(!penguReference(reference))throw Error('Invalid Pengu reference');const hit=saved.get(key);if(hit?.expires>now())return hit.url;if(pending.has(key))return pending.get(key);
  if((retryAt.get(key)||0)>now())throw Error('Pengu playback metadata cooling down');
  const options={signal:AbortSignal.timeout(25000),redirect:'error'};
  const readSource=async ref=>{const r=await fetcher(ref,options);if(!r.ok)throw Object.assign(Error('Pengu playback metadata HTTP '+r.status),{status:r.status,repairReference:true});const d=await r.json();const streams=(channel?.name?penguChannelStreams(d.streams,channel):d.streams||[]).filter(s=>penguMediaUrl(s.url)&&(penguExpiry(s.url)||0)>now()+60000);if(!streams.length)throw Object.assign(Error('No compatible Pengu HLS URL'),{repairReference:true});return picker(streams,{reference,channel});};
  const job=limit(async()=>{let url;try{url=await readSource(reference);}catch(error){
   if(!error.repairReference||!channel?.name||error.status===401||error.status===403)throw error;
   const wanted=channelIdentity(channel.name),base=new URL(reference).origin+'/'+new URL(reference).pathname.split('/')[1];
   const query=wanted.name.split(' ').slice(-2).join(' ');if(query.length<4)throw error;
   const response=await fetcher(base+'/catalog/tv/pp-live-channels/search='+encodeURIComponent(query)+'&limit=100.json',options);if(!response.ok)throw error;
   const data=await response.json();const matches=(data.metas||[]).filter(m=>{const name=String(m.name||'').replace(/^📺\s*/,'');const actual=channelIdentity(name);return /^pp-live:pengutv~[\w-]+$/.test(m.id||'')&&!excludedCodec({name})&&actual.name===wanted.name&&(!wanted.region||actual.region===wanted.region);});
   // A regionless legacy reference is repaired only when the provider lists
   // exactly one matching channel. Never silently choose a different feed.
   const refs=[...new Set(matches.map(m=>base+'/stream/tv/'+encodeURIComponent(m.id)+'.json'))].filter(ref=>ref!==reference);
   if(refs.length!==1)throw error;url=await readSource(refs[0]);
  }
   saved.set(key,{url,expires:Math.min(now()+10*60000,penguExpiry(url)-60000)});while(saved.size>1000)saved.delete(saved.keys().next().value);return url;
  }).catch(error=>{if(error.code==='RESOLUTION_BUSY')throw error;let seconds=Number(error.retryAfter);if(!Number.isFinite(seconds))seconds=(Date.parse(error.retryAfter)-now())/1000;retryAt.set(key,now()+(error.status===429?Math.max(60,Number.isFinite(seconds)?seconds:60):30)*1000);throw error;}).finally(()=>pending.delete(key));pending.set(key,job);return job;
 };
 resolve.invalidate=(reference,url)=>{picker.invalidate(url);for(const key of saved.keys())if(key.startsWith(reference+'|'))saved.delete(key);};
 return resolve;
}

