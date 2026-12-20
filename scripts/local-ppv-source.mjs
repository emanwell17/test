import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {matchesIptvEvent,matchesSingleEvent} from '../src/daddy-matching.js';

function ppvOrigin(){
 const value=process.env.SCOREZONE_PPV_ORIGIN;
 if(value){
  const url=new URL(value);
  if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)
   throw Error('SCOREZONE_PPV_ORIGIN must be a public HTTPS origin');
  return url.origin;
 }
 if(process.env.SCOREZONE_LOCAL_PPV==='true'&&
    /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.SCOREZONE_LOCAL_FRONTEND_ORIGIN||''))return 'http://localhost:3000';
 return null;
}
const ppvUrl=value=>{
 try{
  const origin=ppvOrigin();
  if(!origin)return null;
  const url=new URL(value,origin);
  const configured=new URL(origin);
  if(configured.protocol==='https:'&&url.protocol==='http:'&&url.host===configured.host)url.protocol='https:';
  return url.origin===origin&&!url.username&&!url.password&&!url.search&&!url.hash&&
   /^\/live\/(?:[\w-]+\/)*[\w-]+\.m3u8$/.test(url.pathname)?url.href:null;
 }catch{return null;}
};

const sportGroups={
 football:/^(?:soccer|football|association football)$/i,
 'american-football':/american football|nfl|college football/i,
 basketball:/basketball|nba/i,hockey:/hockey|nhl/i,baseball:/baseball|mlb/i,
 'motor-sports':/motor|formula|nascar/i,fight:/boxing|mma|wrestling|ufc|fight/i,
 tennis:/tennis/i,rugby:/rugby/i,golf:/golf/i,cricket:/cricket/i,darts:/darts/i,
 billiards:/billiards|snooker|pool/i,afl:/australian football|aussie rules|^afl$/i,other:/^other$/i
};
const eventTitle=name=>name.split(' — ',1)[0].trim();
function eventTeams(title){
 const match=title.match(/^(.+?)\s+(v(?:s)?\.?|versus|at|@)\s+(.+)$/i);
 if(!match)return [title,''];
 const [,first,separator,second]=match;
 return /^(?:at|@)$/i.test(separator)?[second.trim(),first.trim()]:[first.trim(),second.trim()];
}
const eventDate=url=>new URL(url).pathname.match(/\/(\d{4}-\d{2}-\d{2})\//)?.[1]||'';
const eventKey=(sport,entry)=>'ppv:'+createHash('sha256')
 .update(JSON.stringify([sport,entry.group.toLowerCase(),eventTitle(entry.name).toLowerCase()]))
 .digest('hex').slice(0,24);
const observedStarts=new Map();
let cached,pending,retryAt=0;
let upcoming,pendingUpcoming;
const DAY_MS=86400000;
const FAILURE_RETRY_MS=30*60000;
const COLD_RETRY_MS=60000;
let schedule,schedulePending,scheduleRetryAt=0,scheduleUnsupportedUntil=0;
async function publishedSchedule(){
 const origin=ppvOrigin();
 if(!origin)return null;
 const now=Date.now();
 if(schedule?.expires>now)return schedule.events;
 const stale=schedule?.staleUntil>now?schedule.events:[];
 if(scheduleUnsupportedUntil>now)return null;
 if(scheduleRetryAt>now)return stale;
 if(!schedulePending)schedulePending=(async()=>{
  const response=await fetch(origin+'/api/events.json',{signal:AbortSignal.timeout(7500),redirect:'error'});
  if(!response.ok){
   await response.body?.cancel();
   if(response.status===404&&!schedule){
    scheduleUnsupportedUntil=Date.now()+FAILURE_RETRY_MS;
    return null;
   }
   const retryAfter=response.headers.get('retry-after');
   if(response.status===429&&retryAfter){
    const retry=/^\d+$/.test(retryAfter)?Date.now()+Number(retryAfter)*1000:Date.parse(retryAfter);
    if(Number.isFinite(retry))scheduleRetryAt=Math.max(scheduleRetryAt,retry);
   }
   throw Error('PPV schedule unavailable');
  }
  const {events}=await response.json();
  if(!Array.isArray(events))throw Error('Invalid PPV schedule');
  if(!events.length){
   scheduleRetryAt=Date.now()+COLD_RETRY_MS;
   return stale;
  }
  const fetchedAt=Date.now();
  schedule={events,expires:(Math.floor(fetchedAt/DAY_MS)+1)*DAY_MS,staleUntil:fetchedAt+2*DAY_MS};
  return events;
 })().catch(()=>{
  scheduleRetryAt=Math.max(scheduleRetryAt,Date.now()+(stale.length?FAILURE_RETRY_MS:COLD_RETRY_MS));
  return stale;
 }).finally(()=>{schedulePending=null;});
 return schedulePending;
}

const usableEvent=(event,now)=>typeof event?.name==='string'&&typeof event.group==='string'&&
 Number.isFinite(event.start)&&event.start>0&&event.start<=now+7*86400000&&
 Number.isFinite(event.end)&&event.end>now&&Array.isArray(event.sources);

function publishedEntries(events){
 const now=Date.now();
 return events.filter(event=>usableEvent(event,now)).flatMap(event=>event.sources.flatMap(source=>{
  const url=ppvUrl(source?.url);
  if(!url)return [];
  const label=typeof source.label==='string'&&source.label.trim() ? ' — '+source.label.trim() : '';
  return [{name:event.name+label,group:event.group,url,start:event.start,live:event.start<=now}];
 }));
}
function parsePlaylist(text){
 const lines=text.split(/\r?\n/);
 const entries=[];
 for(let i=0;i<lines.length-1;i++){
  if(!lines[i].startsWith('#EXTINF:'))continue;
  const name=lines[i].match(/\btvg-name="([^"]+)"/)?.[1];
  const group=lines[i].match(/\bgroup-title="([^"]+)"/)?.[1];
  const url=ppvUrl(lines[i+1].trim());
  if(name&&group&&url)entries.push({name,group,url});
 }
 return entries;
}
async function catalog(){
 const origin=ppvOrigin();
 if(!origin)return [];
 if(cached?.expires>Date.now()||retryAt>Date.now())return cached?.entries||[];
 if(!pending)pending=(async()=>{
  const response=await fetch(origin+'/playlist.m3u8',{signal:AbortSignal.timeout(8000),redirect:'error'});
  if(!response.ok){
   const retryAfter=response.headers.get('retry-after');
   if(response.status===429&&retryAfter){
    const retry= /^\d+$/.test(retryAfter)?Date.now()+Number(retryAfter)*1000:Date.parse(retryAfter);
    if(Number.isFinite(retry))retryAt=Math.max(retryAt,retry);
   }
   await response.body?.cancel();
   throw Error('PPV playlist unavailable');
  }
  const entries=parsePlaylist(await response.text());
  cached={entries,expires:Date.now()+30000};
  return entries;
 })().catch(()=>{retryAt=Math.max(retryAt,Date.now()+30000);return [];}).finally(()=>{pending=null;});
 return pending;
}

async function upcomingFightCatalog(){
 const modulePath=process.env.SCOREZONE_LOCAL_PPV_CATALOG_MODULE;
 const origin=ppvOrigin();
 if(!modulePath||origin!=='http://localhost:3000')return [];
 if(upcoming?.expires>Date.now())return upcoming.entries;
 if(!pendingUpcoming)pendingUpcoming=(async()=>{
  const {generatePlaylist}=await import(pathToFileURL(modulePath).href);
  const entries=parsePlaylist(await generatePlaylist(origin,undefined,{liveOnly:false}));
  upcoming={entries,expires:Date.now()+60000};
  return entries;
 })().catch(()=>{
  upcoming={entries:[],expires:Date.now()+30000};
  return [];
 }).finally(()=>{pendingUpcoming=null;});
 return pendingUpcoming;
}

export async function ppvFixtures(sport){
 const group=Object.hasOwn(sportGroups,sport)?sportGroups[sport]:null;
 if(!group)return [];
 const events=new Map();
 const now=Date.now();
 const published=await publishedSchedule();
 for(const [key,start] of observedStarts)if(now-start>86400000)observedStarts.delete(key);
 for(const entry of published===null?await catalog():publishedEntries(published)){
  if(!group.test(entry.group))continue;
  const title=eventTitle(entry.name);
  const [home,away]=eventTeams(title);
  const singleEvent=/^(?:fight|motor-sports|golf|darts|billiards)$/.test(sport);
  if(!home||(!entry.start&&!away&&!eventDate(entry.url)&&!singleEvent))continue;
  if(/\b(?:highlights|replay|24\s*\/\s*7|network)\b/i.test(title))continue;
  const key=eventKey(sport,entry);
  if(!observedStarts.has(key))observedStarts.set(key,now);
  events.set(key,{key,sport,home,away,start:entry.start||observedStarts.get(key),league:entry.group,live:entry.live??true});
 }
 return [...events.values()];
}

export async function localPpvChannels(fixture){
 const start=Number(fixture.start),now=Date.now(),group=sportGroups[fixture.sport];
 const fromCatalog=/^ppv:[a-f0-9]{24}$/.test(fixture.eventId||'');
 const beforeKickoff=!fromCatalog&&start>now;
 if(!group||!ppvOrigin()||!Number.isFinite(start)||(!fromCatalog&&now-start>12*3600000))return [];
 if(beforeKickoff&&start-now>7*86400000)return [];
 const date=new Date(start);
 const days=new Set([date.toISOString().slice(0,10),new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(date)]);
 const choices=new Map();
 const published=await publishedSchedule();
 const entries=published!==null?publishedEntries(published):beforeKickoff
  ? fixture.sport==='fight'&&start-now<=6*3600000?await upcomingFightCatalog():[]
  : await catalog();
 for(const entry of entries){
  if(!group.test(entry.group))continue;
  const [rawTitle,label='']=entry.name.split(' — ',2);
  const title=rawTitle.trim();
  const date=new URL(entry.url).pathname.match(/\/(\d{4}-\d{2}-\d{2})\//)?.[1];
  if(!fromCatalog&&entry.start&&Math.abs(entry.start-start)>60*60000)continue;
  if(!fromCatalog&&!entry.start&&date&&!days.has(date))continue;
  const [home,away]=eventTeams(title);
  const match=fromCatalog?eventKey(fixture.sport,entry)===fixture.eventId:fixture.away
   ? Boolean(away&&matchesIptvEvent(`${home} vs ${away}`,fixture))
   : beforeKickoff? title.toLowerCase()===fixture.home.trim().toLowerCase() : matchesSingleEvent(title,fixture);
  if(!match)continue;
  const [,quality='Auto',broadcaster]=/^\s*(HD|SD|FHD|UHD|4K|\d+p)(?:\s*\|\s*(.+))?\s*$/i.exec(label)||[];
  const name=`${quality} · ${broadcaster?.trim()||fixture.home}`;
  const existing=choices.get(name);
  if(existing){
   if(!existing.variantUrls.includes(entry.url))existing.variantUrls.push(entry.url);
   continue;
  }
  const id=createHash('sha256').update(JSON.stringify(['local-ppv',fixture.sport,fixture.home,fixture.away,start,`PPV ${name}`])).digest('hex').slice(0,24);
  choices.set(name,{id,name,provider:'Local PPV',locked:false,variantUrls:[entry.url]});
 }
 return [...choices.values()];
}

export async function playLocalPpv(channel){
 if(!ppvOrigin())throw Object.assign(Error('PPV disabled'),{status:404});
 const deadline=AbortSignal.timeout(22000);
 for(const value of channel.variantUrls){
  const url=ppvUrl(value);
  if(!url||deadline.aborted)continue;
  try{
   const response=await fetch(url,{redirect:'error',signal:AbortSignal.any([deadline,AbortSignal.timeout(9500)])});
   if(!response.ok){await response.body?.cancel();continue;}
   const content=await response.text();
   if(content.trimStart().startsWith('#EXTM3U'))return {id:channel.id,name:channel.name,url,locked:false,expiresAt:Date.now()+5*60000};
  }catch{}
 }
 throw Object.assign(Error('No playable local PPV feed'),{status:502});
}
