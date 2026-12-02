import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {excludedCodec} from '../shared/stream-tier.js';
import {createResolutionLimiter} from './pengu-source.mjs';

const origin='https://stremverse1.alwaysdata.net';
export function stremverseManifest(value){
 const u=new URL(value);if(u.origin!==origin||u.username||u.password||u.search||u.hash||!/^\/[A-Za-z0-9_-]+\/manifest\.json$/.test(u.pathname))throw Error('Invalid StremVerse manifest');return u.href;
}
export function stremverseReference(value){try{const u=new URL(value);if(u.origin!==origin||u.username||u.password||u.search||u.hash||!/^\/[A-Za-z0-9_-]+\/stream\/tv\/ttv(?:%3A|:)direct_[a-f0-9]{16}\.json$/.test(u.pathname))return null;return u.href;}catch{return null;}}
export function stremverseMediaUrl(value,root=false){try{
 const u=new URL(value);if(u.origin!==origin||u.username||u.password||u.hash)return null;
 if(root)return /^\/sv-s\d+\/[a-f0-9]{32}\.m3u8$/.test(u.pathname)&&!u.search?u.href:null;
 if(/^\/sv-s\d+\/[a-f0-9]{32}\.(?:m3u8|ts|m4s|mp4|key)$/.test(u.pathname)&&!u.search)return u.href;
 return /^\/sv-s\d+$/.test(u.pathname)&&u.searchParams.has('s')&&u.searchParams.get('s').length<=16384&&[...u.searchParams.keys()].every(k=>k==='s')?u.href:null;
 }catch{return null;}}
export function stremverseChannelName(meta){
 let name=String(meta.name||'').normalize('NFKC').trim();
 if(!name||meta.adult||excludedCodec({name})||/dstv|\badult\b|\bxxx\b/i.test(name))return '';
 name=name.replace(/^Sky Sports? Main Events$/i,'Sky Sports Main Event');
 if(/^Sky Sports?(?:\+| (?:Action|Arena|Cricket|F1|Football|Golf|Main Event|Mix|News|NFL|Premier League|Racing|Tennis))$/i.test(name))name='UK: '+name;
 return name;
}
export function createStremverseCatalog({manifestUrl,dataRoot,fetcher=(...args)=>fetch(...args),now=Date.now}){
 const base=stremverseManifest(manifestUrl).replace(/\/manifest\.json$/,''),fingerprint=createHash('sha256').update(base+'|iptv-v1').digest('hex');
 const file=join(dataRoot,'stremverse-channels.json');let channels=[],savedAt=0,loaded,pending,retryAt=0,saving=Promise.resolve();const searches=new Map(),jobs=new Map(),budget=[];
 const persist=()=>saving=saving.catch(()=>{}).then(async()=>{await mkdir(dataRoot,{recursive:true});const temp=file+'.'+process.pid+'.tmp';await writeFile(temp,JSON.stringify({fingerprint,savedAt,channels}),{mode:0o600});await rename(temp,file);});
 async function load(){if(!loaded)loaded=(async()=>{try{const d=JSON.parse(await readFile(file,'utf8'));if(d.fingerprint===fingerprint){channels=(d.channels||[]).filter(c=>stremverseReference(c.url)&&!excludedCodec(c));savedAt=d.savedAt||0;}}catch{}})();await loaded;}
 async function query(text,skip=0){const r=await fetcher(base+'/catalog/tv/stremverse_iptv/search='+encodeURIComponent(text)+'&skip='+skip+'&limit=100.json',{signal:AbortSignal.timeout(20000),redirect:'error'});if(!r.ok)throw Object.assign(Error('StremVerse catalog HTTP '+r.status),{status:r.status});const d=await r.json();if(!Array.isArray(d.metas))throw Error('Invalid StremVerse catalog');return d.metas;}
 function merge(metas){const entries=new Map(channels.map(c=>[c.id,c]));for(const m of metas){if(!/^ttv:direct_[a-f0-9]{16}$/.test(m.id||''))continue;const name=stremverseChannelName(m);if(!name)continue;const url=base+'/stream/tv/'+encodeURIComponent(m.id)+'.json',id=createHash('sha256').update(url).digest('hex').slice(0,24);entries.set(id,{id,name,url,provider:'StremVerse',languages:m.genres||[]});}channels=[...entries.values()];}
 async function catalog({refresh=false}={}){await load();if(now()<retryAt){if(channels.length)return channels;throw Error('StremVerse catalog cooling down');}if(channels.length&&((!refresh&&now()-savedAt<86400000)||now()-savedAt<30*60000))return channels;
  if(!pending)pending=(async()=>{for(const text of ['sky','sport','espn','bein','tnt','arena','canal','tsn','dazn','hub','premier','cricket','eurosport'])for(let skip=0;skip<400;skip+=100){const metas=await query(text,skip);merge(metas);if(metas.length<100)break;}savedAt=now();await persist();return channels;})().catch(error=>{retryAt=now()+5*60000;throw error;}).finally(()=>pending=null);
  if(channels.length&&!refresh){void pending.catch(()=>{});return channels;}return pending;
 }
 catalog.search=async(text,{priority=false}={})=>{await load();text=String(text||'').trim().slice(0,100);if(text.length<3)return channels;const key=text.toLowerCase();if((searches.get(key)||0)>now())return channels;if(jobs.has(key))return jobs.get(key);
  while(budget.length&&budget[0]<now()-3600000)budget.shift();if(budget.length>=(priority?60:40))return channels;budget.push(now());
  const job=(async()=>{const metas=await query(text);merge(metas);searches.set(key,now()+(metas.length?86400000:30*60000));await persist();return channels;})().catch(error=>{searches.set(key,now()+5*60000);throw error;}).finally(()=>jobs.delete(key));jobs.set(key,job);return job;
 };catalog.revision=()=>channels.length;return catalog;
}
export function createStremverseResolver({fetcher=(...args)=>fetch(...args),now=Date.now}={}){
 const cache=new Map(),pending=new Map(),failed=new Map(),cooldown=new Map(),limit=createResolutionLimiter();
 const resolve=async reference=>{
  if(!stremverseReference(reference))throw Error('Invalid StremVerse reference');
  const hit=cache.get(reference);if(hit?.expiresAt>now())return hit.url;if(pending.has(reference))return pending.get(reference);if((cooldown.get(reference)||0)>now())throw Error('StremVerse playback cooling down');
  const job=limit(async()=>{const r=await fetcher(reference,{signal:AbortSignal.timeout(20000),redirect:'error'});if(!r.ok)throw Object.assign(Error('StremVerse playback HTTP '+r.status),{status:r.status,retryAfter:r.headers.get('Retry-After')});const d=await r.json();
   // IPTV references are channel-specific. Do not use merged event bundles.
   const choices=(d.streams||[]).filter(s=>stremverseMediaUrl(s.url,true)&&!excludedCodec({name:[s.name,s.title,s.description].filter(Boolean).join(' ')})&&(failed.get(s.url)||0)<=now());
   if(!choices.length)throw Error('No compatible StremVerse channel source');
   const url=choices[0].url;cache.set(reference,{url,expiresAt:now()+5*60000});return url;
  }).catch(error=>{if(error.code!=='RESOLUTION_BUSY'){let seconds=Number(error.retryAfter);if(!Number.isFinite(seconds))seconds=(Date.parse(error.retryAfter)-now())/1000;cooldown.set(reference,now()+(error.status===429?Math.max(60,Number.isFinite(seconds)?seconds:60):20)*1000);}throw error;}).finally(()=>pending.delete(reference));pending.set(reference,job);return job;
 };
 resolve.invalidate=(reference,url)=>{cache.delete(reference);if(url)failed.set(url,now()+120000);};return resolve;
}
