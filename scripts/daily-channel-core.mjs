import {streamTier,isFourK,excludedCodec} from '../shared/stream-tier.js';
import { createHash } from 'node:crypto';
import { channelIdentity, matchDaddyEvent, matchesIptvEvent } from '../src/daddy-matching.js';
export const fixtureKey = f => createHash('sha256').update(JSON.stringify(f.eventId ? [f.sport,f.eventId] : [f.sport, Number(f.start), f.home, f.away])).digest('hex').slice(0,24);
export const channelKey = url => createHash('sha256').update(url).digest('hex').slice(0,24);
const identity = name => JSON.stringify(channelIdentity(name));
const teamFeedSports = {
  EPL:'football', EFL:'football', CHAMP:'football', CHAMPIONSHIP:'football', L1:'football', L2:'football', SPFL:'football', SPL:'football', MLS:'football',
  NFL:'american-football', NHL:'hockey', MLB:'baseball', NBA:'basketball', WNBA:'basketball', NRL:'rugby', RUGBY:'rugby', AFL:'afl',
  TENNIS:'tennis', CRICKET:'cricket', F1:'motor-sports', MOTOGP:'motor-sports', UFC:'fight', WWE:'fight', BOXING:'fight', GOLF:'golf', DARTS:'darts', BILLIARDS:'billiards',
};
export function prioritizeChannels(channels) {
  const priority = channel => {const region=channelIdentity(channel.name).region;return /^(?:us|uk)$/.test(region)?0:/^(?:nz|au|ie|ca)$/.test(region)?1:2;};
  return [...channels].sort((a,b) => priority(a)-priority(b));
}
export function premierEnglishChannels(fixture,channels){
 if(fixture.sport!=='football'||!/^premier league$/i.test(fixture.competition||'')||!/^(?:england|uk)?$/i.test(fixture.country||''))return channels;
 return channels.filter(channel=>{
  const name=String(channel.name).normalize('NFKC');
  if(/\b(?:universo|telemundo|univision|tudn|rds|tva|espanol|español|spanish|francais|français|french)\b/i.test(name))return false;
  const region=channelIdentity(name).region;
  return /^(?:uk|us|ca|au|nz|ie)$/.test(region)||/\bhub premier\b/i.test(name)||/^en(?:g|glish)?$/i.test(channel.language||'');
 });
}
const languageByRegion = {
 uk:'en',us:'en',au:'en',nz:'en',ie:'en',ca:'en',za:'en',
 es:'es',mx:'es',ar:'es',cl:'es',co:'es',fr:'fr',it:'it',de:'de',
 at:'de',pt:'pt',br:'pt',nl:'nl',be:'nl',tr:'tr',pl:'pl',
 rs:'sr',hr:'hr',ba:'bs',si:'sl',gr:'el',ru:'ru',sa:'ar',
 dk:'da',no:'no',se:'sv',fi:'fi',cz:'cs',sk:'sk',ro:'ro',bg:'bg',
};
const regionNames = new Intl.DisplayNames(['en'],{type:'region'});
const countryRegions = new Map(Object.keys(languageByRegion).map(region=>[
 regionNames.of(region==='uk'?'GB':region.toUpperCase()).toLowerCase(),region,
]));
for(const country of ['england','scotland','wales','northern ireland','uk'])countryRegions.set(country,'uk');
countryRegions.set('turkiye','tr');
countryRegions.set('türkiye','tr');

function feedRegion(channel){
 const group=String(channel.group||'').trim().toLowerCase();
 return channelIdentity(channel.name).region||countryRegions.get(group)||group;
}

function feedLanguage(channel){
 const name=String(channel.name).normalize('NFKC');
 if(/\b(?:universo|telemundo|univision|tudn|espa[nñ]ol|spanish)\b/i.test(name))return 'es';
 if(/\b(?:rds|tva|fran[cç]ais|french)\b/i.test(name))return 'fr';
 const language=String(channel.language||'').trim().toLowerCase();
 if(/^(?:eng|english)$/.test(language)||/\b(?:english|hub premier)\b/i.test(name))return 'en';
 if(/^[a-z]{2}(?:[-_][a-z]{2})?$/.test(language))return language.slice(0,2);
 return languageByRegion[feedRegion(channel)];
}

export function rankIptvLineup(channels,fixture){
 const country=String(fixture.country||'').trim().toLowerCase();
 const competition=String(fixture.competition||'');
 const premierLeague=fixture.sport==='football'&&/^premier league$/i.test(competition.trim())&&(!country||countryRegions.get(country)==='uk'||country==='gb');
 const local=premierLeague?'uk':countryRegions.get(country)||(country||(/\bserie a\b/i.test(competition)?'it':''));
 const isLocal=c=>Boolean(local)&&feedRegion(c)===local;
 const isEnglish=c=>feedLanguage(c)==='en';
 const preferred=channels.filter(c=>isLocal(c)||isEnglish(c));
 const candidates=premierLeague?preferred:(preferred.length?preferred:channels);
 const lowRate=c=>c.bitrateMbps>0?c.bitrateMbps:Infinity;
 const highRate=c=>c.bitrateMbps>0?c.bitrateMbps:-Infinity;
 const high=[...candidates].sort((a,b)=>highRate(b)-highRate(a)).filter(c=>c.adminLocked!==false);
 const premium=high.find(isLocal)||high.find(isEnglish)||high[0]||(!premierLeague?channels.find(c=>c.locked&&c.adminLocked!==false):null);
 const free=candidates.filter(c=>!c.locked&&c.id!==premium?.id).sort((a,b)=>lowRate(a)-lowRate(b));
 const english=free.find(isEnglish);
 const localFeed=free.find(c=>c.id!==english?.id&&isLocal(c));
 const ordered=[english,localFeed,...free].filter(Boolean);
 const open=ordered.filter((c,i)=>ordered.findIndex(other=>other.id===c.id)===i)
  .slice(0,2).sort((a,b)=>lowRate(a)-lowRate(b));
 return [...open,...(premium?[{...premium,adminLocked:true,locked:true}]:[])];
}

export function matchChannelLineup(channels,previous=[],fixture,configured=channels) {
if(fixture){
  const premium=channels.reduce((highest,channel)=>{
   if(channel.adminLocked===false||!Number.isFinite(channel.bitrateMbps)||channel.bitrateMbps<=0)return highest;
   return !highest||channel.bitrateMbps>highest.bitrateMbps?channel:highest;
  },null);
  const verified=new Map(channels.map(channel=>[channel.id,channel]));
  const open=configured.map(channel=>verified.get(channel.id))
   .filter(channel=>channel&&channel!==premium&&!channel.locked);
  const local=languageByRegion[countryRegions.get(String(fixture.country||'').trim().toLowerCase())];
  const english=open.filter(channel=>feedLanguage(channel)==='en')
   .sort((a,b)=>(a.bitrateMbps??Infinity)-(b.bitrateMbps??Infinity))[0];
  const localFeed=open.find(channel=>local&&local!=='en'&&feedLanguage(channel)===local)
   ||open.find(channel=>feedLanguage(channel)&&feedLanguage(channel)!=='en');
  return [english,localFeed,premium&&{...premium,adminLocked:true,locked:true}].filter(Boolean);
 }
 const byBitrate=(a,b)=>(a.bitrateMbps??Infinity)-(b.bitrateMbps??Infinity);
 const ordered=[...channels].sort(byBitrate);
 const highest=ordered.filter(channel=>channel.bitrateMbps>0).at(-1);
 const fallbackPremium=ordered.find(channel=>channel.locked)||ordered.filter(channel=>!channel.locked)[2];
 const premiumSource=highest||fallbackPremium;
 const premium=premiumSource&&{...premiumSource,adminLocked:true,locked:true};
 const open=ordered.filter(channel=>!channel.locked&&channel.id!==premium?.id);
 const previousFree=new Set(previous.filter(channel=>!channel.locked).map(channel=>channel.id));
 const retained=open.filter(channel=>previousFree.has(channel.id));
 const replacements=open.filter(channel=>!previousFree.has(channel.id));
 return [...retained,...replacements].slice(0,2).concat(premium?[premium]:[]).sort(byBitrate);
}
export function parsePlaylist(text, playlistUrl) {
  const prefix=playlistUrl?new URL(playlistUrl).pathname.replace(/playlist\.m3u8$/, 'stream/'):null;
  const entries = [], lines = text.split(/\r?\n/); let name = '', provider = '';
  const owner=prefix?.split('/')[2].split('.')[0];
  for (const line of lines) {
    if (line.startsWith('#EXTINF:')) {
      const label=line.slice(line.indexOf(',')+1).trim();
      const group=line.match(/group-title="([^"]*)"/)?.[1]||'';
      provider=(label.match(/^(Strong8K|DINO(?:\s+IPTV)?|Trex|Dream\s*4K|Neo\s*4K\s*Pro)\s*[·:-]/i)||group.match(/^(Strong8K|DINO(?:\s+IPTV)?|Trex|Dream\s*4K|Neo\s*4K\s*Pro)\s*[:·-]/i))?.[1]||'';
      name=label.replace(/^(?:Strong8K|DINO(?:\s+IPTV)?|Trex|Dream\s*4K|Neo\s*4K\s*Pro)\s*[·:-]\s*/i,'').trim();
    }
    else if (/^https?:/.test(line) && name) {
      try {
        const u = new URL(line.trim());
        if (u.origin === 'https://live.flixnest.app' && /^\/u\/[A-Za-z0-9_.-]+\/live\/stream\/[^/]+\.m3u8$/.test(u.pathname) && (!prefix || u.pathname.startsWith(prefix) || u.pathname.split('/')[2].split('.')[0]===owner) && !u.username && !u.password && !/dstv/i.test(name) && !excludedCodec({name})) entries.push({ id:channelKey(u.href), name, provider:(/^DINO/i.test(provider)?'DINO':provider)||({strong:'Strong8K',dino:'DINO',trex:'Trex',dream:'Dream 4K',dream4k:'Dream 4K',cloud:'Neo 4K Pro'}[u.pathname.split('/')[2].split('.')[1]]||'Other'), url:u.href });
      } catch {}
      name='';
    }
  }
  return entries;
}
export function playlistIndex(entries) {
  const index = new Map();
  index.byName = new Map();
  for (const entry of entries.filter(entry=>!excludedCodec(entry))) {
    const channel = channelIdentity(entry.name);
    const k = JSON.stringify(channel);
    if (!index.has(k)) index.set(k, []);
    index.get(k).push(entry);
    if (!index.byName.has(channel.name)) index.byName.set(channel.name, []);
    index.byName.get(channel.name).push({ entry, region: channel.region });
  }
  index.eventChannels=entries.filter(entry=>!excludedCodec(entry)).filter(entry=>(entry.provider==='Clown IPTV'&&/\[[^\]]+\]/.test(entry.name))||/\s+(?:vs?\.?|versus|at)\s+|^(?:live|next)\s*\||^(?:UFC\s+\d|WWE\s+(?:Monday Night Raw|Friday Night SmackDown|NXT)|AEW\s+(?:Dynamite|Collision)|Oktagon\s+\d)/i.test(entry.name));
  index.teamChannels=entries.filter(entry=>!excludedCodec(entry)).flatMap(entry=>{
    const label=entry.name.match(/^([A-Z0-9 ]+):\s*(.+)$/i);
    const sport=label&&teamFeedSports[label[1].toUpperCase()];
    return sport && !/[|@]|\s+(?:vs?\.?|versus)\s+/i.test(label[2]) ? [{entry,sport,team:label[2]}] : [];
  });
  return index;
}
export function prepareFixture(fixture, events, index, {eventFallback=true,eventFeeds=eventFallback}={}) {
  if (fixture.eventId && !fixture.away) {
    const {name, region} = channelIdentity(fixture.home);
    const wantsFourK = isFourK({name: fixture.home});
    const candidates = (name ? index.byName?.get(name) || [] : []).filter(item =>
      (!region || item.region === region) && (!wantsFourK || isFourK(item.entry)));
    const exactRegion = candidates.filter(item => item.region === region);
    const selected = exactRegion.length ? exactRegion : new Set(candidates.map(item => item.region)).size === 1 ? candidates : [];
    if (selected.length) {
      const channels = [...new Map(selected.map(({entry}) => [entry.id, entry])).values()];
      return { fixture, match: null, channels: prioritizeChannels(channels).slice(0, 8).map(entry => streamTier({...entry, addonChannelListing: true})) };
    }
  }
  const match = fixture.sport === 'fight' && eventFallback ? null : matchDaddyEvent(events, fixture);
  const byChannel = (match?.channels || []).filter(c=>channelIdentity(c.name).name)
    .map(c => (index.get(identity(c.name)) || []).map(entry => ({...entry,daddyChannel:c.name})));
  // Round robin keeps different channels represented before adding variants.
  const refs=[]; const seen=new Set();
  for(let i=0;byChannel.some(group=>group[i]);i++) for(const group of byChannel) {
    const entry=group[i]; if(entry&&!seen.has(entry.id)){seen.add(entry.id);refs.push(entry);}
  }
  {
    for(const entry of eventFeeds?index.eventChannels || []:[])if(matchesIptvEvent(entry.name,fixture)&&!seen.has(entry.id)){
      seen.add(entry.id);refs.push({...entry,...(match?{daddyChannel:match.name}:{}),eventFallback:true});
    }
  }
  if(eventFallback&&!refs.length){
    for(const {entry,sport,team:club} of index.teamChannels||[]){
      if(sport!==fixture.sport)continue;
      const matches=fixture.away
        ? matchesIptvEvent(`${club} vs ${fixture.away}`,fixture)||matchesIptvEvent(`${fixture.home} vs ${club}`,fixture)
        : matchesIptvEvent(club,fixture);
      if(matches){
        if(!seen.has(entry.id)){seen.add(entry.id);refs.push({...entry,eventFallback:true});}
      }
    }
  }
  let preferredCanalRaw;
  if(fixture.sport==='football' && [fixture.home,fixture.away].some(name=>/^arsenal(?: fc)?$/i.test(String(name).trim()))){
    const canalFoot=/^FR:\s*CANAL\+\s*FOOT\b/i;
    const raw=(index.get(identity('FR: CANAL+ FOOT'))||[]).find(entry=>/\bRAW\b/i.test(entry.name.normalize('NFKC')));
    if(raw && refs.some(entry=>canalFoot.test(entry.name)&&isFourK(entry))){
      preferredCanalRaw=raw;
      for(let i=refs.length-1;i>=0;i--)if(canalFoot.test(refs[i].name)&&isFourK(refs[i]))refs.splice(i,1);
      if(!refs.some(entry=>entry.id===raw.id))refs.unshift(raw);
    }
  }
  const fourK=refs.filter(isFourK);
  const chosen=prioritizeChannels(refs).slice(0,8);
  if(preferredCanalRaw&&!chosen.some(entry=>entry.id===preferredCanalRaw.id)){
    chosen.unshift(preferredCanalRaw);
    if(chosen.length>8)chosen.pop();
  }
  for(const r of fourK) if(!chosen.some(c=>c.id===r.id)) chosen.push(r);
  return { fixture, match:match?{name:match.name,timestamp:match.timestamp}:null, channels:prioritizeChannels(chosen).map(streamTier) };
}
// Cache and coalesce sessions by stable channel identity, independently of games.
export function createPlaybackResolver({ resolveSource, createSession, now=Date.now }) {
  const cache=new Map(), pending=new Map();
  const resolve=async reference => {
    const hit=cache.get(reference.id);
    if(hit?.expiresAt>now()+60000)return hit;
    if(pending.has(reference.id))return pending.get(reference.id);
    const job=(async()=>{const source=await resolveSource(reference.url,reference); const session=await createSession(source, reference); cache.set(reference.id,session); return session;})().finally(()=>pending.delete(reference.id));
    pending.set(reference.id,job);return job;
  };
  resolve.invalidate=id=>cache.delete(id);
  return resolve;
}


export function providerPlaylistUrls(value){
 const url=new URL(value);
 if(!/\.strong\/live\/playlist\.m3u8$/.test(url.pathname))return [url.href];
 return ['strong','trex','dream','dino','cloud'].map(provider=>{const next=new URL(url);next.pathname=next.pathname.replace(/\.strong\/live\//,'.'+provider+'/live/');return next.href;});
}
