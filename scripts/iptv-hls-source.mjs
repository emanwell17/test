import {createHash} from 'node:crypto';
import {matchDaddyEvent,matchesIptvEvent} from '../src/daddy-matching.js';
import {streamTier,excludedCodec} from '../shared/stream-tier.js';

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
export async function iptvProxyChannels(fixture,options={}){
 const origin=options.origin||iptvProxyOrigin();
 return matchIptvProxyEvents(await proxyEvents({...options,origin}),fixture,origin);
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
