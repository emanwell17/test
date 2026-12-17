import { createHash } from 'node:crypto';
import { mediaTarget } from '../relay.mjs';

const sports = new Map([
  ['football', 'football'], ['basketball', 'basketball'], ['hockey', 'hockey'],
  ['snooker', 'billiards'], ['darts', 'darts'], ['sailing', 'other'], ['cricket', 'cricket'], ['tennis', 'tennis'], ['boxing', 'fight'],
  ['mixed martial arts', 'fight'], ['wwe', 'fight'], ['motorsport', 'motor-sports'],
]);
const catalog = '/catalog/tv/cnc_PlayZTVLiveEvents_tv';
const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 24);
const team = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/\b(?:fc|cf|afc)\b/g, '').replace(/[^a-z0-9]/g, '');
const time = value => Date.parse(String(value || '').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
export function playzEvent(meta) {
  const id = String(meta.id || '');
  if (!/^cnc:[\w+/=-]+$/.test(id) || id.length > 32768) return null;
  try {
    const decoded = Buffer.from(id.slice(4), 'base64').toString();
    const separator = decoded.indexOf('::');
    if (separator < 0) return null;
    const {eventId,eventInfo:info} = JSON.parse(decoded.slice(separator + 2));
    const sport = sports.get(String(info?.eventCat || '').toLowerCase());
    const start = time(info?.startTime), end = time(info?.endTime);
    if (eventId == null || !sport || !team(info?.teamA) || !Number.isFinite(start)) return null;
    return {id, key:hash(JSON.stringify([sport,eventId,start])), home:info.teamA, away:team(info.teamA)===team(info.teamB)?"":(info.teamB || ""), sport, start, end,
      league:info.eventName || info.eventCat, homeLogo:info.teamAFlag || "", awayLogo:info.teamBFlag || "",
      live:String(meta.name || '').startsWith('🔴')};
  } catch { return null; }
}

export function matchesPlayzFixture(event, fixture) {
  return event.sport === fixture.sport && event.start === Number(fixture.start) &&
    team(event.home) === team(fixture.home) && team(event.away) === team(fixture.away);
}

export function streamChannelName(stream) {
  const title=String(stream.title || stream.description || '');
  const tagged=title.split(/\r?\n/).map(line=>line.match(/^\s*🏷️?\s*(.+)$/)?.[1]?.trim()).find(Boolean);
  if(tagged)return tagged;
  const name=String(stream.name || '').trim();
  if(name && !/CNCVerse|PlayZTVProvider|PlayZTV Live Events/i.test(name))return name;
  return 'Stream';
}
export function createPlayzEvents({manifest, request=fetch, now=Date.now}) {
  let snapshot, pending, retryAt=0;
  const sources=new Map();
  async function get(url) {
    if(now()<retryAt)throw Error('PlayZTV request cooldown');
    const response=await request(url,{signal:AbortSignal.timeout(5000),redirect:'error'});
    if(response.status===429)retryAt=now()+Math.max(60,Number(response.headers?.get('retry-after'))||60)*1000;
    if(!response.ok)throw Object.assign(Error('PlayZTV is temporarily unavailable'),{status:502});
    return response.json();
  }
  async function base() {
    const url=new URL(await manifest());
    if(url.origin!=='https://cncverse.dpdns.org'||!/^\/u\/(?:[a-f0-9]{32}|p_[a-z0-9]{1,64})\/manifest\.json$/.test(url.pathname)||url.search||url.hash||url.username||url.password)throw Error('Invalid PlayZTV manifest configuration');
    return url.origin+url.pathname.slice(0,-14);
  }
  async function events() {
    if(snapshot && snapshot.expires>now())return snapshot.events;
    if(!pending)pending=(async()=>{
      const origin=await base(), result=[];
      for(let skip=0;skip<400;skip+=80){
        const page=await get(origin+catalog+(skip?`/skip=${skip}`:'')+'.json');
        if(!Array.isArray(page.metas))throw Error('Invalid PlayZTV catalog');
        const oldCount=result.length;
        for(const meta of page.metas){const event=playzEvent(meta);if(event&&!result.some(item=>item.key===event.key))result.push(event);}
        if(page.metas.length<80||oldCount===result.length)break;
      }
      snapshot={events:result,expires:now()+60000};
      return result;
    })().catch(error=>{
      if(snapshot&&snapshot.expires+300000>now())return snapshot.events;
      throw error;
    }).finally(()=>{pending=null;});
    return pending;
  }
  function channel(feed) {
    return {id:feed.id,name:feed.name,provider:'PlayZTV',locked:false};
  }
  const ended=event=>Number.isFinite(event.end)&&event.end<=now();
  async function feeds(event) {
    const cached=sources.get(event.key);
    if(cached?.expires>now())return cached.pending;
    const pending=(async()=>{
      const response=await get((await base())+'/stream/tv/'+encodeURIComponent(event.id)+'.json');
      const urls=[];
      for(const stream of Array.isArray(response.streams)?response.streams:[]){
        if(typeof stream.url!=='string'||!stream.url.startsWith('http://13.140.224.57:8095/')||stream.behaviorHints?.proxyHeaders)continue;
        try{
          const url=mediaTarget(stream.url,true).href;
          const name=streamChannelName(stream);
          // Use the channel label, not an expiring URL, for the public identity.
          const ordinal=urls.filter(feed=>feed.name===name).length;
          if(urls.some(feed=>feed.url===url))continue;
          urls.push({id:hash(JSON.stringify([event.key,name,ordinal])),name,url});
        }catch{}
      }
      return urls;
    })();
    sources.set(event.key,{expires:now()+15000,pending});
    if(sources.size>400)sources.delete(sources.keys().next().value);
    return pending.catch(error=>{if(sources.get(event.key)?.pending===pending)sources.delete(event.key);throw error;});
  }
  return {
    async catalog(){return (await events()).filter(event=>!ended(event)).map(({id,...event})=>event);},
    async lineup(fixture) {
      const event=(await events()).find(item=>matchesPlayzFixture(item,fixture));
      if(!event)return null;
      if(ended(event))return {key:event.key,channels:[],complete:true,eventEnded:true};
      const ready=await feeds(event);
      return {key:event.key,channels:ready.map(channel),complete:true};
    },
    async play(matchKey,channelId,createSession,canPlay=()=>true) {
      const event=(await events()).find(item=>item.key===matchKey);
      if(!event||ended(event)||!await canPlay(event))return null;
      const selected=(await feeds(event)).find(feed=>feed.id===channelId);
      if(!selected)return null;
      const session=await createSession({url:selected.url,validate:true});
      return {...session,...channel(selected)};
    },
  };
}
