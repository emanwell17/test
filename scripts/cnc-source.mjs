import {matchingFlixEvent,matchingFlixTeamChannel} from './flix-event-channels.mjs';
import {rebelMediaUrl} from './rebel-source.mjs';
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {channelIdentity} from '../src/daddy-matching.js';
import {excludedCodec} from '../shared/stream-tier.js';
import {penguReference} from './pengu-source.mjs';
import {stremverseReference} from './stremverse-source.mjs';

export function cncMediaUrl(value){
 if(rebelMediaUrl(value))return value;
 if(process.env.PLAYBACK_PROVIDER==='stremverse')return stremverseReference(value);
 if(process.env.PLAYBACK_PROVIDER==='pengu')return penguReference(value);
 try{const u=new URL(value);if(u.origin==='https://cncverse.dpdns.org'&&!u.username&&!u.password&&!u.search&&!u.hash&&/^\/u\/(?:[a-f0-9]{32}|p_[a-z0-9]{1,64})\/stream\/tv\/cnc%3A[A-Za-z0-9%_=-]+\.json$/.test(u.pathname))return u.href;}catch{}
 if(process.env.PLAYBACK_PROVIDER==='easyplay')return null;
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
export function cncChannelFitsFixture(channel,fixture){
 if(!fixture)return true;
 const titles=[...String(channel.name).matchAll(/\[([^\]]+)\]/g)].map(m=>m[1]).filter(title=>/\s(?:vs?\.?|versus|at)\s|\s-\s|\b20\d{2}-\d{2}-\d{2}\b|grand prix|formula|qualifying/i.test(title));
 return !titles.length||titles.some(name=>matchingFlixEvent({name},fixture));
}
export function matchingCncChannels(names,channels,{fixture}={}){
 const normalize=value=>channelIdentity(canonicalCncName(value).replace(/\s*\[[^\]]+\]\s*$/g,'').replace(/^AU:\s*STAN(?: SPORT)?(?: BG)?\s*0*(\d+)\b/i,'AU: STAN SPORT $1').replace(/^(UK:\s*(?:EPL|CHAMPIONSHIP))\s*:\s*/i,'$1 ').replace(/\bARENA\s+(\d+)\s+PREMIUM\b/gi,'ARENA PREMIUM $1').replace(/\s*·\s*(?:LIVE|HD|UHD|FHD)\s*$/i,'').replace(/\s*\[(?:BK|BACKUP)\]/gi,'').replace(/\bBACKUP\b/gi,''));
 const selected=new Map(),groups=[];
 for(const wanted of names){
  const a=normalize(wanted);
  const candidates=channels.filter(entry=>a.name&&normalize(entry.name).name===a.name&&cncChannelFitsFixture(entry,fixture));
  const regions=new Set(candidates.map(entry=>normalize(entry.name).region));
  groups.push(candidates.filter(entry=>{const b=normalize(entry.name);return (a.region&&a.region===b.region)||(!a.region&&regions.size===1);}));
 }
 // Keep distinct broadcasters ahead of multiple variants of one feed.
 for(let i=0;groups.some(group=>group[i]);i++)for(const group of groups)if(group[i])selected.set(group[i].id,group[i]);
 return [...selected.values()];
}
export function matchingCncFixtureChannels(fixture,channels){
 return channels.filter(channel=>{
  const bracket=String(channel.name).match(/\[([^\]]+)\]/)?.[1];
  return bracket?matchingFlixEvent({name:bracket},fixture):matchingFlixTeamChannel(channel.name,fixture)||(/^(?:next|live)\s*\|/i.test(channel.name)&&matchingFlixEvent({name:channel.name},fixture));
 });
}
export function createCncCatalog({manifestUrl,dataRoot,fetcher=fetch,now=Date.now,provider=process.env.PLAYBACK_PROVIDER==='easyplay'?'EasyPlayLiveTV':'ClownIPTV'}){
 const base=manifestUrl.replace(/\/manifest\.json$/,''),fingerprint=createHash('sha256').update(manifestUrl+'|sports-index-v3|'+provider).digest('hex');
 const decodeChannels=metas=>provider==='ClownIPTV'?cncChannels(metas):(metas||[]).flatMap(meta=>{
  try{const raw=Buffer.from(meta.id.slice(4),'base64').toString();if(!meta.id.startsWith('cnc:')||!raw.startsWith('EasyPlayLiveTV::'))return [];
   const data=JSON.parse(raw.slice('EasyPlayLiveTV::'.length)),name=canonicalCncName(data.name||meta.name);
   if(!name||excludedCodec({name})||/dstv/i.test(name)||!/^[\w-]+$/.test(String(data.streamId)))return [];
   const url=base+'/stream/tv/'+encodeURIComponent(meta.id)+'.json';
   return [{id:createHash('sha256').update(url).digest('hex').slice(0,24),name,url,provider:'EasyPlay TV'}];
  }catch{return [];}
 });
 const file=join(dataRoot,'cnc-channels.json');let snapshot,pending,loaded=false,retryAt=0,saving=Promise.resolve();
 const searches=new Map(),searchPending=new Map();let searchQueue=Promise.resolve();
 const searchBudget=[];
 const persist=()=>{saving=saving.catch(()=>{}).then(async()=>{await mkdir(dataRoot,{recursive:true});await writeFile(file+'.tmp',JSON.stringify({fingerprint,...snapshot,searches:[...searches]}));await rename(file+'.tmp',file);});return saving;};
 async function catalog({refresh=false}={}){
  if(!loaded){loaded=true;try{const saved=JSON.parse(await readFile(file,'utf8'));if(saved.fingerprint===fingerprint&&Array.isArray(saved.channels))snapshot={savedAt:saved.savedAt,channels:saved.channels.filter(c=>cncMediaUrl(c.url)&&!excludedCodec(c)).map(c=>({...c,name:canonicalCncName(c.name)}))};for(const [key,entry] of saved.searches||[])if(entry.expires>now())searches.set(key,entry);}catch{}}
  if(snapshot&&((!refresh&&now()-snapshot.savedAt<86400000)||now()-snapshot.savedAt<30*60000||now()<retryAt))return snapshot.channels;
  if(!pending)pending=(async()=>{
   const queries=['','sport','espn','ppv','event','tsn','dazn','nbc','cbs','fox'];
   const metas=[];
   for(let offset=0;offset<queries.length;offset+=1){
    const pages=await Promise.all(queries.slice(offset,offset+1).map(async query=>{
     const collected=[],seen=new Set();
     for(let skip=0;skip<10000;skip+=100){
      const path=query?'search='+encodeURIComponent(query)+'&skip='+skip:'skip=0';
      const r=await fetcher(base+'/catalog/tv/cnc_'+provider+'_tv/'+path+'.json',{signal:AbortSignal.timeout(25000),redirect:'error'});
      if(!r.ok)throw Error('CNC channel catalog unavailable');
      const data=await r.json();if(!Array.isArray(data.metas))throw Error('Invalid CNC channel catalog');
      const fresh=data.metas.filter(meta=>!seen.has(meta.id));for(const meta of fresh)seen.add(meta.id);collected.push(...fresh);
      if(!query||data.metas.length<100||!fresh.length)break;
     }
     return collected;
    }));metas.push(...pages.flat());
   }
   const imported=decodeChannels(metas);
   if(!imported.length)throw Error('CNC returned no compatible channels');
   const searchIds=new Set([...searches.values()].filter(entry=>entry.expires>now()).flatMap(entry=>entry.ids));
   const searchChannels=(snapshot?.channels||[]).filter(channel=>searchIds.has(channel.id));
   const channels=[...new Map([...searchChannels,...imported].map(channel=>[channel.id,channel])).values()];
   snapshot={savedAt:now(),channels};retryAt=0;
   await persist();
   return channels;
  })().catch(error=>{retryAt=now()+5*60000;throw error;}).finally(()=>pending=null);
  if(snapshot&&!refresh){void pending.catch(()=>{});return snapshot.channels;}
  return pending;
 }
 catalog.search=async (query,{priority=false}={})=>{
  query=String(query||'').trim().slice(0,100);if(query.length<3)return [];
  await catalog();
  const key='paged:'+query.toLowerCase(),hit=searches.get(key);
  if(hit?.expires>now()){
   const channels=snapshot.channels.filter(channel=>hit.ids.includes(channel.id));
   if(channels.length===hit.ids.length)return channels;
  }
  if(searchPending.has(key))return searchPending.get(key);
  const job=searchQueue.catch(()=>{}).then(async()=>{
   while(searchBudget.length&&searchBudget[0]<now()-3600000)searchBudget.shift();
   // Bound metadata searches across all games and admin searches on this server.
   if(searchBudget.length>=(priority?60:52))return [];
   searchBudget.push(now());
   try{
    const r=await fetcher(base+'/catalog/tv/cnc_'+provider+'_tv/search='+encodeURIComponent(query)+'&skip=0.json',{signal:AbortSignal.timeout(20000),redirect:'error'});
    if(!r.ok)throw Error('CNC channel search unavailable');const channels=decodeChannels((await r.json()).metas);
    if(channels.length)snapshot.channels=[...new Map([...snapshot.channels,...channels].map(channel=>[channel.id,channel])).values()];
    searches.set(key,{ids:channels.map(c=>c.id),expires:now()+(channels.length?86400000:30*60000)});
    while(searches.size>1000)searches.delete(searches.keys().next().value);
    await persist();return channels;
   }catch(error){searches.set(key,{ids:[],expires:now()+5*60000});await persist();throw error;}
  }).finally(()=>searchPending.delete(key));
  searchQueue=job;searchPending.set(key,job);return job;
 };

 catalog.revision=()=>snapshot?.channels.length||0;
 return catalog;
}

