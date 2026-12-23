import {createHash} from 'node:crypto';
import {channelIdentity,iptvEventSideCount,matchDaddyEvent,matchesIptvEvent,matchesSingleEvent,parseDaddySchedule} from '../src/daddy-matching.js';
import {streamTier,excludedCodec} from '../shared/stream-tier.js';
import {guideChannels,parseRebelGuide} from './rebel-source.mjs';

// The proxy is an operator-managed service. Never accept its origin from a client.
export function iptvProxyOrigin(value=process.env.SCOREZONE_IPTV_PROXY_ORIGIN){
 if(!value)return null;
 const u=new URL(value);
 if(u.username||u.password||u.pathname!=='/'||u.search||u.hash||
  !(u.protocol==='https:'||(u.protocol==='http:'&&(/^(?:[a-z0-9-]+\.)+pxxl\.internal$/.test(u.hostname)||['localhost','127.0.0.1','[::1]'].includes(u.hostname)))))throw Error('Invalid IPTV proxy origin');
 return u.origin;
}
export function iptvProxyUrl(value,origin=iptvProxyOrigin()){
 if(!origin||typeof value!=='string')return null;
 try{
  const u=new URL(value,origin);
  if(u.origin!==origin||u.username||u.password||u.search||u.hash||
   !/^\/(?:p|ss|hu)\/[A-Za-z0-9_%./-]+\.m3u8$/.test(u.pathname)||u.pathname.includes('..'))return null;
  return u.href;
 }catch{return null;}
}
export const sportOf=value=>{
 const s=String(value||'').toLowerCase();
 if(/soccer/.test(s))return 'football';
 if(s.trim()==='football')return 'unknown';
 if(/basketball|nba|nbl/.test(s))return 'basketball';
 if(/hockey|nhl/.test(s))return 'hockey';
 if(/baseball|mlb/.test(s))return 'baseball';
 if(/american football|nfl|ncaaf/.test(s))return 'american-football';
 if(/boxing|mma|ufc|wrestling/.test(s))return 'fight';
 if(/motor|formula|motogp/.test(s))return 'motor-sports';
 for(const sport of ['tennis','rugby','golf','cricket','darts','billiards','afl'])if(s.includes(sport))return sport;
 return 'other';
};
export function matchIptvProxyEvents(events,fixture,origin){
 const normalized=(Array.isArray(events)?events:[]).filter(e=>e&&e.state!=='ended'&&e.name&&Number(e.start)>0&&
  Math.abs(Number(e.start)*1000-Number(fixture.start))<=30*60000&&(!fixture.away||matchesIptvEvent(e.name,fixture)))
  .map(e=>({name:e.name,sport:sportOf(e.category),timestamp:Number(e.start)*1000,channels:[]}));
 const match=matchDaddyEvent(normalized,fixture);
 if(!match)return [];
 const result=new Map();
 for(const event of events){
  if(Number(event.start)*1000!==match.timestamp||sportOf(event.category)!==fixture.sport||event.state==='ended')continue;
  if(fixture.away?!matchesIptvEvent(event.name,fixture):event.name!==match.name)continue;
  for(const source of event.sources||[]){
   const url=iptvProxyUrl(source.url,origin),name=String(source.label||event.name).trim();
   if(!url||!name||excludedCodec({name}))continue;
   const id=createHash('sha256').update(url).digest('hex').slice(0,24);
   result.set(id,streamTier({id,name,url,provider:'IPTV HLS Proxy'}));
  }
 }
 return [...result.values()];
}
let cached,pending;
const huhuCatalog=new Map();
const huhuGuides=new Map();
const daddySchedules=new WeakMap();

async function daddySchedule(fetcher,now){
 const current=daddySchedules.get(fetcher);
 if(current?.pending||current?.until>now())return current.pending||current.events;
 const pending=(async()=>{
  let events=current?.events||[],until=now()+300000;
  try{
   const response=await fetcher('https://thedaddy.pk/',{signal:AbortSignal.timeout(8000)});
   if(response.ok){
    const parsed=parseDaddySchedule(await response.text());
    if(parsed.length)events=parsed;
   }else{
    const retryAfter=response.headers.get('retry-after');
    const retry=retryAfter&&(/^\d+$/.test(retryAfter)?now()+Number(retryAfter)*1000:Date.parse(retryAfter));
    if(Number.isFinite(retry))until=Math.max(until,retry);
    await response.body?.cancel();
   }
  }catch{}
  daddySchedules.set(fetcher,{events,until});
  return events;
 })();
 daddySchedules.set(fetcher,{...current,pending});
 return pending;
}

export async function hasDaddyEventsOn(day,{fetcher=fetch,now=Date.now}={}){
 const start=Date.parse(day+'T00:00:00+01:00');
 const events=await daddySchedule(fetcher,now);
 return events.some(event=>event.timestamp>=start&&event.timestamp<start+86400000);
}

async function huhuGuide(origin,fetcher,now){
 const current=huhuGuides.get(origin);
 if(current?.pending||current?.until>now())return current.pending||current.programmes;
 const pending=(async()=>{
  const response=await fetcher(origin+'/epg.xml',{signal:AbortSignal.timeout(15000),redirect:'error'});
  if(!response.ok)throw Error('IPTV proxy guide unavailable');
  const programmes=parseRebelGuide(await response.text()).filter(programme=>programme.channel.startsWith('huhu-'));
  huhuGuides.set(origin,{programmes,until:now()+300000});
  return programmes;
 })().catch(()=>{
  huhuGuides.set(origin,{programmes:[],until:now()+30000});
  return [];
 });
 huhuGuides.set(origin,{pending});
 return pending;
}
async function huhuChannels(origin,fetcher,now){
 let entry=huhuCatalog.get(origin);
 if(entry?.pending||entry?.until>now())return entry.pending||entry.channels;
 entry={pending:null};
 entry.pending=(async()=>{
  const response=await fetcher(origin+'/api/channels.json',{signal:AbortSignal.timeout(15000),redirect:'error'});
  if(!response.ok)throw Error('IPTV proxy TV catalog unavailable');
  const data=await response.json();
  if(!Array.isArray(data.channels))throw Error('Invalid IPTV proxy TV catalog');
  const channels=data.channels.filter(channel=>channel?.src==='huhu'&&channel.name);
  huhuCatalog.set(origin,{channels,until:now()+300000});
  return channels;
 })().catch(error=>{huhuCatalog.delete(origin);throw error;});
 huhuCatalog.set(origin,entry);
 return entry.pending;
}

const identity=name=>channelIdentity(name.replace(/^\s*(?:HD|FHD|UHD|SD|4K)\s*\|\s*/i,''));
function collectHuhuChannels(candidates,origin,result){
 for(const channel of candidates){
  const identityName=identity(channel.name).name;
  if(!identityName)continue;
  for(const source of channel.sources||[]){
   const url=iptvProxyUrl(source.url,origin);
   if(!url||!new URL(url).pathname.startsWith('/hu/')||excludedCodec({name:source.label||channel.name}))continue;
   const id=createHash('sha256').update(JSON.stringify(['huhu',identityName,channel.group])).digest('hex').slice(0,24);
   const name=streamTier({name:source.label||channel.name}).locked&&!streamTier({name:channel.name}).locked
    ? channel.name+' 4K' : channel.name;
   const poster=typeof channel.logo==='string'&&/^https:\/\//i.test(channel.logo)?channel.logo:'';
   const candidate=streamTier({id,name,url,group:channel.group,poster,provider:'IPTV HLS Proxy'});
   const existing=result.get(id);
   if(!existing||(existing.locked&&!candidate.locked)){
    result.set(id,{...candidate,variantUrls:[url]});
   }else if(existing.locked===candidate.locked&&!existing.variantUrls.includes(url)){
    existing.variantUrls.push(url);
   }
  }
 }
}

export function matchHuhuChannels(eventChannels,tvChannels,origin){
 const result=new Map();
 for(const event of eventChannels){
  const wanted=identity(event.name);
  if(!wanted.name)continue;
  const candidates=tvChannels.filter(channel=>{
   const actual=identity(channel.name);
   const country=String(channel.group||'').trim().replace(/^United Kingdom$/i,'UK').replace(/^United States(?: of America)?$/i,'USA');
   const region=actual.region||identity(country).region;
   return actual.name===wanted.name&&(!wanted.region||region===wanted.region);
  });
  const groups=new Set(candidates.map(channel=>channel.group));
  if(!wanted.region&&groups.size>1)continue;
  collectHuhuChannels(candidates,origin,result);
 }
 return [...result.values()];
}

export async function selectHuhuPlayback(urls,origin,fetcher=fetch){
 const deadline=AbortSignal.timeout(25000);
 for(const value of urls){
  if(deadline.aborted)break;
  const url=iptvProxyUrl(value,origin);
  if(!url||!new URL(url).pathname.startsWith('/hu/'))continue;
  try{
   const response=await fetcher(url,{redirect:'error',signal:AbortSignal.any([deadline,AbortSignal.timeout(6500)])});
   if(response.status!==200){await response.body?.cancel();continue;}
   const reader=response.body?.getReader();
   if(!reader)continue;
   try{
    let prefix='';
    while(prefix.length<16){
     const {done,value}=await reader.read();
     if(done)break;
     prefix+=new TextDecoder().decode(value.subarray(0,16));
     if(prefix.trimStart().startsWith('#EXTM3U'))return url;
    }
   }finally{await reader.cancel().catch(()=>{});}
  }catch{}
 }
 throw Object.assign(Error('No HUHU source returned an HLS playlist'),{status:502});
}
async function proxyEvents({origin=iptvProxyOrigin(),fetcher=fetch,now=Date.now}={}){
 if(!origin)return [];
 if(!cached||cached.origin!==origin||cached.until<now()){
  if(!pending)pending=(async()=>{
   const r=await fetcher(origin+'/api/events.json',{signal:AbortSignal.timeout(15000),redirect:'error'});
   if(!r.ok)throw Error('IPTV proxy catalog unavailable');
   const data=await r.json();if(!Array.isArray(data.events))throw Error('Invalid IPTV proxy catalog');
   cached={origin,events:data.events,until:now()+60000};
  })().finally(()=>{pending=null;});
  await pending;
 }
 return cached.events;
}
// A DLHD event is used when both teams match, or when the kickoff is within 30 minutes and exactly one team name matches (unambiguous title).
export function matchingDaddyEvents(daddyEvents,fixture){
 const near=daddyEvents.filter(event=>event.sport===fixture.sport&&Math.abs(event.timestamp-Number(fixture.start))<=30*60000);
 if(!fixture.away)return near.filter(event=>matchesSingleEvent(event.name,fixture));
 const strong=near.filter(event=>iptvEventSideCount(event.name,fixture)>=2);
 if(strong.length)return strong;
 const weak=near.filter(event=>iptvEventSideCount(event.name,fixture)===1);
 return new Set(weak.map(event=>event.name)).size===1?weak:[];
}

export async function iptvProxyChannels(fixture,options={}){
 const origin=options.origin||iptvProxyOrigin();
 if(!origin)return [];
 const fetcher=options.fetcher||fetch,now=options.now||Date.now;
 const [events,channels,programmes,daddyEvents]=await Promise.all([
  proxyEvents({...options,origin}).catch(()=>[]),
  huhuChannels(origin,fetcher,now),
  huhuGuide(origin,fetcher,now),
  daddySchedule(fetcher,now),
 ]);
 const daddyChannels=matchingDaddyEvents(daddyEvents,fixture).flatMap(event=>event.channels);
 const matches=matchHuhuChannels([...daddyChannels,...matchIptvProxyEvents(events,fixture,origin)],channels,origin);
 if(!programmes.length)return matches;
 const entries=channels.map(channel=>({...channel,epgId:channel.tvgId}));
 let guideMatches;
 if(fixture.away){
  guideMatches=guideChannels(fixture,{entries,programmes});
 }else{
  const ids=new Set(programmes.filter(programme=>
   Math.abs(programme.start-Number(fixture.start))<=30*60000&&
   !/\b(?:highlights|replay|encore|classic)\b/i.test(programme.title)&&
   matchesSingleEvent(programme.title,fixture)
  ).map(programme=>programme.channel));
  guideMatches=entries.filter(channel=>ids.has(channel.epgId));
 }
 const result=new Map(matches.map(channel=>[channel.id,channel]));
 collectHuhuChannels(guideMatches,origin,result);
 return [...result.values()];
}

export async function iptvProxyPlaylist(options={}){
 const origin=options.origin||iptvProxyOrigin();
 const events=await proxyEvents({...options,origin}),entries=new Map();
 for(const event of events)for(const source of event.sources||[]){
  const url=iptvProxyUrl(source.url,origin),name=String(source.label||event.name||'').trim();
  if(!url||!name||excludedCodec({name}))continue;
  const id=createHash('sha256').update(url).digest('hex').slice(0,24);
  entries.set(id,streamTier({id,name,url,provider:'IPTV HLS Proxy'}));
 }
 return [...entries.values()];
}

export async function iptvHuhuTvChannels(options={}){
 const origin=options.origin||iptvProxyOrigin();
 if(!origin)return [];
 const channels=await huhuChannels(origin,options.fetcher||fetch,options.now||Date.now);
 const result=new Map();
 collectHuhuChannels(channels,origin,result);
 return [...result.values()].filter(channel=>!channel.locked);
}
export async function iptvProxyFixtures(sport,options={}){
 const events=await proxyEvents(options),now=Date.now();
 return events.filter(e=>e&&e.state!=='ended'&&sportOf(e.category)===sport&&Number(e.start)>0&&
  Number(e.start)*1000>=now-12*3600000&&Number(e.start)*1000<=now+7*86400000&&e.sources?.length)
  .map(e=>{
   const [home,away='']=String(e.name).split(/\s+(?:vs?\.?|versus|@)\s+/i);
   const start=Number(e.start)*1000;
   const key='iptvhls:'+createHash('sha256').update(JSON.stringify([sport,e.name,start])).digest('hex').slice(0,24);
   return {key,sport,home,away,start,league:e.category||sport,live:e.state==='live',homeLogo:'',awayLogo:''};
  });
}
