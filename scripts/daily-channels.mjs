import {createRebelSource,guideChannels,rebelMediaUrl,rebelSportsChannels,rebelSportsEntry,usesRebelSports} from './rebel-source.mjs';
import {createFlixnestResolver,flixTokenExpiry} from './flixnest-resolver.mjs';
import {setImmediate as yieldToRequests} from 'node:timers/promises';
import {createCncCatalog,cncMediaUrl,matchingCncChannels} from './cnc-source.mjs';
import {createEasyplayResolver} from './easyplay-source.mjs';
import {createPenguCatalog,createPenguResolver,penguExpiry} from './pengu-source.mjs';
import {createStremverseCatalog,createStremverseResolver} from './stremverse-source.mjs';
import {managed,cncProxyConfigured,dataRoot,publicOrigin,localFrontendOrigin,sessionApiKey,configuredPlaylistUrl,configuredCncManifest,relayInternalOrigin,restreamInternalOrigin,playbackRelay} from './runtime-config.mjs';
import {pathToFileURL} from 'node:url';
import {join,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {hasDaddyEventsOn,iptvHuhuTvChannels,iptvProxyChannels,iptvProxyFixtures,iptvProxyOrigin,iptvProxyUrl,iptvProxyPlaylist,selectHuhuPlayback} from './iptv-hls-source.mjs';
import {streamTier,excludedCodec,isFourK} from '../shared/stream-tier.js';
import {addonFixture} from '../src/addon-fixture.js';
import {catalogApi} from './catalog-api.mjs';
import {adminSettings,fixtureDisabled} from './admin-store.mjs';
import {fixtureIdentity,orderChannels} from '../shared/admin-catalog.js';
import {addonCatalogUrl} from './addon-catalog-source.mjs';
import {ensureLocalRelay,ensureLocalRestream} from './local-relay-process.mjs';
import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {channelIdentity,parseDaddySchedule,matchDaddyEvent} from '../src/daddy-matching.js';
import {normalizeLiveScore,includeCatalogEvent} from '../src/livescore-catalog.js';
import {fixtureKey,parsePlaylist,providerPlaylistUrls,playlistIndex,prepareFixture,createPlaybackResolver,prioritizeChannels,matchChannelLineup,rankIptvLineup} from './daily-channel-core.mjs';
const root=pathToFileURL(join(dataRoot,'daily-channels')+sep);
const sports={football:'soccer',basketball:'basketball','american-football':'american-football',hockey:'hockey',baseball:'baseball','motor-sports':'motorsport',fight:'boxing',tennis:'tennis',rugby:'rugby-union',golf:'golf',billiards:'billiards',afl:'afl',darts:'darts',cricket:'cricket',other:'other'};
const day=(time=Date.now())=>new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Lagos',year:'numeric',month:'2-digit',day:'2-digit'}).format(time);
let loaded, database, preparing, timer, resources, resourcePending;
const cacheVersion = 21;
const proxyOnly=process.env.PLAYBACK_PROVIDER==='iptv-proxy';
const dailyIptv=proxyOnly;
const cncOnly=process.env.SCOREZONE_CNC_ONLY==='true';
const cncDirectRelay=managed&&cncOnly&&Boolean(localFrontendOrigin||cncProxyConfigured);
const directCnc=value=>typeof value==='string'&&/^https:\/\/sxcce\.dpdns\.org\/live\/\d+\.m3u8$/.test(value);
const loadRebelGuide=createRebelSource({dataRoot,maxAgeMs:cncOnly?5*60000:86400000});
const loadRebel=cncOnly?async()=>({entries:[],programmes:[]}):loadRebelGuide;
const rebelSport=sport=>cncOnly&&usesRebelSports(sport);
const cncMatchingSource='daddylive-huhu-worker-v6';
const recordMatchesSource=record=>record?.playbackProvider!=='cnc'||(record.matchingSource||'daddylive')===cncMatchingSource;
let dailyPlaylist, playlistPending,cncCatalog,cncManifest;
let playlistDiskPending, playlistRetryAt=0;
export function discoveryHealth(){return {playlist:{configured:cncManifest?'cnc':process.env.IPTV_PLAYLIST_URL?'set':'(unset)',items:dailyPlaylist?.index?.size||0,loading:Boolean(playlistPending||playlistDiskPending),retryInMs:Math.max(0,playlistRetryAt-Date.now())},matchingSource:cncMatchingSource,channelEntries:dailyPlaylist?.index?[...dailyPlaylist.index.values()].reduce((n,a)=>n+a.length,0):0,scheduleEvents:resources?.events?.length||0,scheduleAvailable:Boolean(resources?.scheduleAvailable),indexLoading:Boolean(playlistPending),dailyPreparing:Boolean(preparing),activeLookups:cncDiscoveries.size};}
async function get(url,type='json') { const r=await fetch(url,{signal:AbortSignal.timeout(25000)});if(!r.ok){const error=Error(`Upstream HTTP ${r.status}`);error.status=r.status;throw error;}return type==='text'?r.text():r.json(); }
async function load(){
 if(!loaded)loaded=(async()=>{
  try{
   database=JSON.parse(await readFile(new URL('current.json',root),'utf8'));
   if(database.version!==cacheVersion){
    database.completedSports=[];
    database.matches=Object.fromEntries(Object.entries(database.matches).filter(([,record])=>record.fixture?.sport!=='fight'&&(!record.fixture?.eventId||record.fixture.away)));
    database.version=cacheVersion;
   }
  }catch{database={version:cacheVersion,day:'',matches:{},completedSports:[]};}
  const provider=proxyOnly?'iptv-proxy':await configuredCncManifest()?(process.env.PLAYBACK_PROVIDER==='stremverse'?'stremverse-v1':process.env.PLAYBACK_PROVIDER==='pengu'?'pengu-v2':process.env.PLAYBACK_PROVIDER==='easyplay'?'easyplay':'cnc'):'flixnest';
  if(database.sourceProvider!==provider){
   database.lineups={};
   for(const record of Object.values(database.matches)){record.channels=(record.channels||[]).filter(channel=>proxyOnly?channel.provider==='IPTV HLS Proxy'&&Boolean(iptvProxyUrl(channel.url)):provider!=='flixnest'?cncMediaUrl(channel.url):flixChannelUrl(channel.url));record.preparedDay='';}
   database.sourceProvider=provider;database.completedSports=[];
  }
  if(provider!=='flixnest'&&database.matchingPolicy!==cncMatchingSource){
   database.lineups={};
   for(const record of Object.values(database.matches)){record.channels=[];record.match=null;record.preparedDay='';record.checkedAt=0;}
   database.completedSports=[];database.matchingPolicy=cncMatchingSource;
  }
  return database;
 })();
 return loaded;
}
let saving,saveRequested=false;
function save(){
 saveRequested=true;
 if(!saving)saving=(async()=>{
  await mkdir(root,{recursive:true});
  while(saveRequested){
   saveRequested=false;await yieldToRequests();
   await writeFile(new URL(`current-${process.pid}.tmp`,root),JSON.stringify(database));
   await rename(new URL(`current-${process.pid}.tmp`,root),new URL('current.json',root));
  }
 })().finally(()=>{saving=null;});
 return saving;
}
async function loadPlaylist({refresh=false,query=''}={}){
 const manifest=await configuredCncManifest();
 if(manifest){
  if(cncManifest!==manifest){cncManifest=manifest;cncCatalog=(process.env.PLAYBACK_PROVIDER==='stremverse'?createStremverseCatalog:process.env.PLAYBACK_PROVIDER==='pengu'?createPenguCatalog:createCncCatalog)({manifestUrl:manifest,dataRoot});}
  let entries=await cncCatalog({refresh});
  if(refresh&&query.length>=3&&!entries.some(channel=>channel.name.toLowerCase().includes(query.toLowerCase()))){await cncCatalog.search(query);entries=await cncCatalog();}
  if(cncOnly)entries=entries.filter(channel=>directCnc(channel.url));
  const extra=await loadRebel();
  dailyPlaylist={day:day(),index:playlistIndex([...entries,...extra.entries])};
  return dailyPlaylist.index;
 }
 if(cncOnly)throw Error('CNCverse manifest is required in CNC-only mode');
 const today=day();
 const url=await configuredPlaylistUrl();
 const fingerprint=createHash('sha256').update(url).digest('hex');
 if(!playlistDiskPending)playlistDiskPending=(async()=>{
  try{
   const stored=JSON.parse(await readFile(new URL('playlist-index.json',root),'utf8'));
   if(stored.version===cacheVersion&&stored.fingerprint===fingerprint&&Array.isArray(stored.entries)&&Date.now()-stored.savedAt<7*86400000){
    const prefix=url.replace(/playlist\.m3u8$/,'stream/');
    const selected=process.env.FLIXNEST_ALL_PROVIDERS==='true'?stored.entries:stored.entries.filter(entry=>entry.url.startsWith(prefix));
    const text=selected.map(entry=>`#EXTINF:-1,${entry.provider?entry.provider+' · ':''}${entry.name}\n${entry.url}`).join('\n');
    const entries=parsePlaylist(text,url);
    if(entries.length)dailyPlaylist={day:stored.day,index:playlistIndex(entries)};
   }
  }catch{}
 })();
 await playlistDiskPending;
 if(!refresh&&dailyPlaylist?.day===today)return dailyPlaylist.index;
 if(!refresh&&Date.now()<playlistRetryAt){
  if(dailyPlaylist)return dailyPlaylist.index;
  throw Error('Playlist refresh unavailable');
 }
 if(!playlistPending)playlistPending=(async()=>{
  const sources=process.env.FLIXNEST_ALL_PROVIDERS==='true'?providerPlaylistUrls(url):[url];
  const results=await Promise.allSettled(sources.map(async source=>parsePlaylist(await get(source,'text'),source)));
  const extra=await loadRebel();
  const entries=[...new Map(results.flatMap((result,i)=>result.status==='fulfilled'?result.value:[...(dailyPlaylist?.index.values()||[])].flat().filter(entry=>entry.url.startsWith(sources[i].replace(/playlist\.m3u8$/,'stream/')))).map(entry=>[entry.id,entry])).values()];
  playlistRetryAt=results.some(result=>result.status==='rejected')?Date.now()+30000:0;
  if(results.some(result=>result.status==='rejected'))console.warn('Some IPTV provider playlists could not refresh; retained cached channels where available');
  if(!entries.length)throw Error('IPTV playlist empty');
  dailyPlaylist={day:results.every(result=>result.status==='fulfilled')?today:'',index:playlistIndex([...entries,...extra.entries])};
  try{
   await mkdir(root,{recursive:true});
   const temporary=new URL(`playlist-index-${process.pid}.tmp`,root);
   await writeFile(temporary,JSON.stringify({version:cacheVersion,day:dailyPlaylist.day,fingerprint,savedAt:Date.now(),entries}));
   await rename(temporary,new URL('playlist-index.json',root));
  }catch{}
  return dailyPlaylist.index;
 })().catch(error=>{playlistRetryAt=Date.now()+30000;throw error;}).finally(()=>playlistPending=null);
 if(dailyPlaylist&&!refresh){
  void playlistPending.catch(()=>{});
  return dailyPlaylist.index;
 }
 return playlistPending;
}
async function inputs(){
 if(resources?.day===day() && resources.scheduleExpires>Date.now())return resources;
 if(resourcePending)return resourcePending;
 resourcePending=(async()=>{
 const html=await get('https://thedaddy.pk/','text').catch(()=>null);
 const index=await loadPlaylist().catch(()=>null)||(resources?.day===day()?resources.index:dailyPlaylist?.day===day()?dailyPlaylist.index:null);
 const parsed=html===null?[]:parseDaddySchedule(html);
 const events=parsed.length?parsed:resources?.day===day()?resources.events:[];
 resources={day:day(),events,index,scheduleAvailable:parsed.length>0,scheduleExpires:Date.now()+(parsed.length?300000:60000)};return resources;
 })().finally(()=>resourcePending=null);return resourcePending;
}
async function prepareAddonSport(sport, source){
 const catalog=`sports_${sport.replaceAll('-','_')}`;
 const seen=new Set();
 for(let skip=0;skip<2000;skip+=20){
  const {data}=await catalogApi(`/api/addon-catalog/${catalog}`,new URLSearchParams({skip:String(skip)}));
  if(!Array.isArray(data.metas))throw Error('Invalid addon catalog');
  for(const meta of data.metas){
   if(seen.has(meta.id))continue;seen.add(meta.id);
   const fixture=addonFixture(meta,sport);
   if(Number.isFinite(fixture.start)&&includeCatalogEvent({timestamp:fixture.start,status:''}))await storeFixture(fixture,source);
  }
  if(data.metas.length<20)break;
 }
}
const iptvLineupPending=new Map();
const iptvScanInterval=5*60000;
const iptvLineupKey=fixture=>createHash('sha256').update(fixtureIdentity(fixture)).digest('hex').slice(0,24);
function prepareIptvLineup(fixture){
 const key=iptvLineupKey(fixture),today=day(),saved=database.matches[key];
 if(saved?.playbackProvider==='iptv-proxy'&&saved.preparedDay===today&&
  (saved.channels?.length || saved.checkedAt>Date.now()-iptvScanInterval))return Promise.resolve(saved);
 const pending=iptvLineupPending.get(key);
 if(pending)return pending;
 const job=(async()=>{
  const channels=await iptvProxyChannels(fixture);
  const record={fixture,channels,match:null,playbackProvider:'iptv-proxy',preparedDay:today,checkedAt:Date.now()};
  database.matches[key]=record;
  void save().catch(()=>{});
  return record;
 })().finally(()=>iptvLineupPending.delete(key));
 iptvLineupPending.set(key,job);
 return job;
}
async function cachedIptvLineup(fixture){
 const saved=database.matches[iptvLineupKey(fixture)];
 if(saved?.playbackProvider==='iptv-proxy'&&saved.channels?.length){
  if(saved.preparedDay!==day())void prepareIptvLineup(fixture).catch(()=>{});
  return saved;
 }
 return prepareIptvLineup(fixture);
}
async function storeFixture(fixture,source){
 if(dailyIptv){
  if(!matchHasEnded(fixture))await prepareIptvLineup(fixture);
  await yieldToRequests();
  return;
 }
 if(isTerminalMatchStatus(fixture.status))rememberFinishedMatch(fixture);
 if(cncManifest){await cncDailyChannels(fixture,{background:true});await yieldToRequests();return;}
 const key=fixtureKey(fixture);
 const prepared=prepareFixture(fixture,source.events,source.index);
 prepared.channels=[...new Map([...prepared.channels,...guideChannels(fixture,await loadRebel())].map(c=>[c.id,c])).values()];
 if(!prepared.channels.length&&!source.scheduleAvailable&&database.matches[key]?.channels.length&&(!cncManifest||database.matches[key].channels.every(c=>cncMediaUrl(c.url))))return;
 database.matches[key]={...prepared,preparedDay:day()};
 await yieldToRequests();
}
export async function prepareDailyChannels(){
 if(preparing)return preparing;
 preparing=(async()=>{
  await load(); const today=day();
  if(dailyIptv&&database.iptvScheduleDay!==today&&!await hasDaddyEventsOn(today))return;
  const source=dailyIptv?null:await inputs();database.version=cacheVersion;
  const indexReady=dailyIptv||Boolean(source?.index?.size);
  if(database.day===today&&(!dailyIptv||database.iptvScheduleDay===today)&&database.completedSports.length===Object.keys(sports).length&&!indexReady)database.completedSports=[];
  if(database.day===today&&(!dailyIptv||database.iptvScheduleDay===today)&&database.completedSports.length===Object.keys(sports).length){
   if(dailyIptv){
    for(const record of Object.values(database.matches)){
     if(record.playbackProvider!=='iptv-proxy'||record.channels?.length||record.streamEnded||
      record.checkedAt>Date.now()-iptvScanInterval)continue;
     await storeFixture(record.fixture,source).catch(()=>{});
    }
    return;
   }
   // Re-match stored fixtures against schedule updates; channel URLs and the
   // daily IPTV index remain reusable without resolving any playback links.
   for(const record of Object.values(database.matches))await storeFixture(record.fixture,source);
   await save();return;
  }
  if(database.day!==today){
   const carry=Object.fromEntries(Object.entries(database.matches).filter(([,m])=>includeCatalogEvent({timestamp:Number(m.fixture.start),status:''})));
   const lineups=Object.fromEntries(Object.entries(database.lineups||{}).filter(([key])=>Object.hasOwn(carry,key)));
   database={version:cacheVersion,sourceProvider:database.sourceProvider,matchingPolicy:database.matchingPolicy,day:today,matches:carry,lineups,completedSports:[]};
  }
  if(dailyIptv&&database.iptvScheduleDay!==today){
   database.iptvScheduleDay=today;
   database.completedSports=[];
  }
  for(const record of Object.values(database.matches))await storeFixture(record.fixture,source);
  await save();
  // Bound catalog concurrency so one slow sport cannot block every later sport.
  const remaining=Object.entries(sports).filter(([sport])=>!database.completedSports.includes(sport));
  async function prepareSport([sport,slug]){
   try{
    if(dailyIptv){
     for(const event of await iptvProxyFixtures(sport)){
      await storeFixture({...event,eventId:event.key},source);
     }
    }
    const feed=await get(`https://prod-cdn-public-api.livescore.com/v1/api/app/date/${slug}/${today.replaceAll('-','')}/0.0?locale=en&MD=1`);
    if(!Array.isArray(feed.Stages))throw Error('Invalid catalog');
    const previous=new Date(`${today}T12:00:00Z`);previous.setUTCDate(previous.getUTCDate()-1);
    const previousFeed=await get(`https://prod-cdn-public-api.livescore.com/v1/api/app/date/${slug}/${previous.toISOString().slice(0,10).replaceAll('-','')}/0.0?locale=en&MD=1`).catch(()=>({Stages:[]}));
    const settings=await adminSettings();
    for(const event of [...normalizeLiveScore(previousFeed,sport,settings),...normalizeLiveScore(feed,sport,settings)].filter(e=>includeCatalogEvent(e))){
     const fixture={home:event.home_team_name,away:event.away_team_name,sport,start:event.timestamp,competition:event._league,country:event._country||'',status:event.status,...(dailyIptv?{eventId:event.id}:{})};
     await storeFixture(fixture,source);
    }
    if(indexReady)database.completedSports.push(sport);await save();
   }catch(error){
    if(dailyIptv&&[404,410].includes(error.status)){database.completedSports.push(sport);await save();}
    else if([404,410].includes(error.status)){
     try{await prepareAddonSport(sport,source);database.completedSports.push(sport);await save();}catch{}
    }
    // Retry temporary failures on the next scheduler tick. Unsupported sports
    // are recorded for today instead of being requested every five minutes.
   }
  }
  for(let offset=0;offset<remaining.length;offset+=3){
   await Promise.all(remaining.slice(offset,offset+3).map(prepareSport));
  }
 })().finally(()=>{preparing=null;});
 return preparing;
}
const addonChannelChecks=new Map();
async function addonChannelFallback(fixture){
 if(!fixture.eventId || !Number.isFinite(Number(fixture.start)) || Number(fixture.start)>Date.now()+10*60000)return [];
 const key=fixtureKey(fixture),hit=addonChannelChecks.get(key);
 if(hit&&hit.expires>Date.now())return hit.job;
 const job=(async()=>{
  const url=new URL(await addonCatalogUrl('sports_fight',0));
  url.pathname=url.pathname.replace(/\/catalog\/sport\/[^/]+$/,`/stream/sport/${encodeURIComponent(fixture.eventId)}.json`);url.search='';
  const response=await fetch(url,{signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw Error('Addon channel names unavailable');
  const data=await response.json();if(!Array.isArray(data.streams))throw Error('Invalid addon streams');
  const index=await loadPlaylist(),channels=new Map();
  for(const source of data.streams){
   const name=String(source.channelName||source.name||source.title||'').normalize('NFKC').replace(/^\s*🔒\s*/u,'').replace(/^Leaf\s*\([^)]*\)\s*[·:-]\s*/i,'').replace(/^\((?:FHD|HD|UHD|4K)\)\s*:\s*/i,'').split(/\s+·\s+|\n/)[0].trim();
   const identity=channelIdentity(name);
   const candidates=identity.region?index.get(JSON.stringify(identity))||[]:(index.byName.get(identity.name)||[]).map(item=>item.entry);
   for(const entry of candidates)if(!excludedCodec(entry))channels.set(entry.id,entry);
  }
  return prioritizeChannels([...channels.values()]).slice(0,8).map(streamTier);
 })().catch(()=>[]);
 addonChannelChecks.set(key,{expires:Date.now()+5*60000,job});
 while(addonChannelChecks.size>256)addonChannelChecks.delete(addonChannelChecks.keys().next().value);
 return job;
}
export async function adminPlaylist(options){
 if(proxyOnly)return iptvProxyPlaylist(options);
 const index=await loadPlaylist(options);
 return [...index.values()].flat();
}
const flixChannelUrl=value=>{try{const u=new URL(value);return u.origin==='https://live.flixnest.app'&&!u.username&&!u.password&&/^\/u\/[A-Za-z0-9_.-]+\/live\/stream\/[^/]+\.m3u8$/.test(u.pathname);}catch{return false;}};
export async function adminEventChannels(fixture){
 if(proxyOnly){
  await load();
  const {channels}=await cachedIptvLineup(fixture);
  return {broadcasters:channels.map(({name,url,variantUrls,...channel})=>({name,channels:[{...channel,name}]}))};
 }

 const cnc=Boolean(await configuredCncManifest());
 const source=await inputs(),event=matchDaddyEvent(source.events,fixture);
 const names=(event?.channels||[]).map(channel=>channel.name);
 const queries=[...new Set(names.map(broadcasterQuery).filter(Boolean))].slice(0,12);
 if(cnc)for(const query of queries)await cncCatalog.search(query).catch(()=>[]);
 const all=cnc?await cncCatalog():[...source.index.values()].flat();
 const safe=channel=>{const {url,...value}=streamTier(channel);return value;};
 return {broadcasters:names.map(name=>({name,channels:matchingCncChannels([name],all,{fixture}).map(safe)}))};
}
export async function configuredChannels(fixture,channels,{playlist=adminPlaylist}={}){
 const settings=await adminSettings();
 if(fixtureDisabled(fixture,settings))return [];
 const rules={...(settings.streams[fixtureIdentity(fixture)]||{})};
 const useSportsGuide=rebelSport(fixture.sport);
 const cnc=Boolean(await configuredCncManifest());
 const allowed=channel=>proxyOnly?channel.provider==='IPTV HLS Proxy'&&Boolean(iptvProxyUrl(channel.url)):(useSportsGuide&&rebelSportsEntry(fixture.sport,channel))||(cncOnly?directCnc(channel.url):Boolean(rebelMediaUrl(channel.url))||(cnc?Boolean(cncMediaUrl(channel.url)):flixChannelUrl(channel.url)));
 const entries=new Map(channels.filter(allowed).map(channel=>[channel.id,channel]));
 const aliases=new Map();let replacements;
 const additions=Object.entries(rules).filter(([id,rule])=>rule.enabled&&!entries.has(id));
 if(additions.length){
  const missing=[];
  for(const [id,rule]of additions){
   const saved=rule.channel;
   if(saved?.id===id&&saved.name&&saved.url&&allowed(saved))entries.set(id,saved);
   else if(process.env.PLAYBACK_PROVIDER==='stremverse'&&saved?.name){
    replacements??=await playlist();
    const replacement=matchingCncChannels([saved.name],replacements).find(channel=>isFourK(channel)===isFourK(saved));
    if(replacement){entries.set(replacement.id,replacement);aliases.set(id,replacement.id);rules[replacement.id]??=rule;}
   }
   else missing.push(id);
  }
  if(missing.length){const entries=useSportsGuide?(await loadRebelGuide()).entries:await playlist();const index=new Map(entries.map(entry=>[entry.id,entry]));for(const id of missing){const entry=index.get(id);if(entry&&allowed(entry))entries.set(id,entry);}}
 }
 const result=[...entries.values()].filter(channel=>rules[channel.id]?.enabled!==false&&!excludedCodec(channel)).map(channel=>streamTier({...channel,...(typeof rules[channel.id]?.locked==='boolean'?{adminLocked:rules[channel.id].locked}:{})}));
 return orderChannels(result.map(channel=>({...channel,adminAdded:rules[channel.id]?.enabled===true})),(settings.streamOrder?.[fixtureIdentity(fixture)]||[]).map(id=>aliases.get(id)||id));
}
function scheduledKickoff(fixture){
 const start=Number(fixture.start);
 if(!Number.isFinite(start)||start<=0||fixture.unknownStart===true||fixture.unknownStart==='true'||
   String(fixture.eventId||'').startsWith('leaf:'))return null;
 return start;
}
const streamLeadTime=5*60000;
function playbackAvailableAt(fixture){
 const start=scheduledKickoff(fixture);
 const opensAt=start===null?null:start-streamLeadTime;
 return opensAt>Date.now()?opensAt:null;
}
const finishedFixtures=new Set();
const terminalMatchStatuses=new Set(['ft','aet','ap','finished','ended','full time','canceled','cancelled','abandoned','postponed','ppd','abd','can']);
const isTerminalMatchStatus=status=>terminalMatchStatuses.has(String(status||'').trim().toLowerCase());
const matchHasEnded=fixture=>isTerminalMatchStatus(fixture.status)||finishedFixtures.has(fixtureIdentity(fixture));
function rememberFinishedMatch(fixture){
 finishedFixtures.add(fixtureIdentity(fixture));
 while(finishedFixtures.size>4096)finishedFixtures.delete(finishedFixtures.values().next().value);
}
function lineupSettings(fixture,settings){
 const id=fixtureIdentity(fixture);
 return JSON.stringify([fixture.sport==='fight'?'fight-manual-v1':'language-lineup-v2',settings.streams?.[id]||{},settings.streamOrder?.[id]||[]]);
}
function savedLineup(key,fixture,settings){
 const entry=database.lineups?.[key];
 return entry?.settings===lineupSettings(fixture,settings)?entry.channels:null;
}
function withAdminChannels(lineup,candidates,fixture,settings){
 const enabled=settings.streams?.[fixtureIdentity(fixture)]||{};
 const ids=new Set(lineup.map(channel=>channel.id));
 const added=candidates.filter(channel=>enabled[channel.id]?.enabled&&!ids.has(channel.id));
 return [...lineup,...added];
}
function proxyLineup(channels){
 const proxy=channels.filter(c=>c.provider==='IPTV HLS Proxy'&&iptvProxyUrl(c.url));
 if(!proxy.length)return null;
 if(proxyOnly)return proxy;
 const open=proxy.filter(c=>!c.locked).slice(0,2),locked=proxy.find(c=>c.locked);
 return [...open,...(locked?[locked]:[]),...channels.filter(c=>c.adminAdded&&!proxy.includes(c))];
}
function savedRankedIptvLineup(key,fixture,settings){
 const entry=database.lineups?.[key];
 return entry?.day===day()&&entry.mode==='measured-bitrate-v2'?savedLineup(key,fixture,settings):null;
}
function prepareRankedIptvLineup(key,record,channels,settings,screenFeeds){
 const pinned=savedRankedIptvLineup(key,record.fixture,settings);
 if(pinned?.length)return {checking:false,lineup:pinned};
 const {checking,lineup}=screenIptvLineup(channels,record.fixture,screenFeeds);
 if(checking)return {checking:true,lineup:[]};
 if(lineup.length&&lineup.every(channel=>channel.bitrateMbps>0)){
  database.lineups??={};
  database.lineups[key]={day:day(),mode:'measured-bitrate-v2',settings:lineupSettings(record.fixture,settings),channels:lineup};
  void save().catch(()=>{});
 }
 return {checking:false,lineup};
}
function screenIptvLineup(channels,fixture,screenFeeds){
 const variants=channels.flatMap(channel=>[...new Set([channel.url,...(channel.variantUrls||[])])].slice(0,3)
  .filter(url=>iptvProxyUrl(url)&&new URL(url).pathname.startsWith('/hu/'))
  .map(url=>({...channel,url,variantUrls:[url]})));
 const screened=screenFeeds(variants,{startChecks:true,waitForChecks:true,metadataOnly:false});
 const rates=new Map(screened.channels.map(channel=>[channel.url,channel.bitrateMbps]));
 const candidates=variants.map(channel=>({...channel,bitrateMbps:rates.get(channel.url)}));
 return {...screened,lineup:rankIptvLineup(candidates,fixture)};
}
export async function listDailyChannels(fixture,{includeUnreleased=false,screenFeeds}={}){
 const settings=await adminSettings();
 if(fixtureDisabled(fixture,settings))return {channels:[],match:null,complete:true};
 await load();
 const keyForFixture=dailyIptv?iptvLineupKey(fixture):fixtureKey(fixture);
 const saved=database.matches[keyForFixture];
 if(!includeUnreleased&&(matchHasEnded(fixture)||saved?.streamEnded||saved&&matchHasEnded(saved.fixture))){
  return {key:keyForFixture,channels:[],match:saved?.match||null,complete:true,eventEnded:true};
 }
 if(proxyOnly){
  const key=keyForFixture;
  const record=await cachedIptvLineup(fixture);
  const availability={playbackAvailableAt:playbackAvailableAt(record.fixture)};
  const pinned=!includeUnreleased&&screenFeeds&&savedRankedIptvLineup(key,record.fixture,settings);
  if(pinned?.length)return {...availability,key,channels:pinned.map(({url,variantUrls,...channel})=>channel),match:null,complete:true,waitingForEvent:false};
  const configured=await configuredChannels(fixture,record.channels);
  const screened=!includeUnreleased&&screenFeeds?prepareRankedIptvLineup(key,record,configured,settings,screenFeeds):null;
  const lineup=includeUnreleased||!screened?configured:screened.lineup;
  const complete=includeUnreleased||!screened?.checking;
  return {...availability,key,channels:lineup.map(({url,variantUrls,...channel})=>channel),match:null,complete,
   waitingForEvent:complete&&!lineup.length&&Number(fixture.start)>Date.now()};
 }
 const key=fixtureKey(fixture);
 const pinned=!includeUnreleased&&savedLineup(key,fixture,settings);
 if(saved&&pinned?.length&&!playbackAvailableAt({...saved.fixture,...fixture})){
  saved.fixture={...saved.fixture,...fixture};
  return {key,match:saved.match,channels:pinned.map(({url,...channel})=>channel),complete:true,waitingForEvent:false};
 }
 const result=await automaticDailyChannels(fixture);
 const record=database.matches[result.key];
 const opensAt=playbackAvailableAt(record?.fixture||fixture);
 if(!includeUnreleased&&opensAt){
  return {...result,channels:[],complete:true,waitingForEvent:true,playbackAvailableAt:opensAt};
 }
 if(record)record.fixture={...record.fixture,...fixture};
 const guide=[];
 const cachedChannels=recordMatchesSource(record)?record?.channels||[]:[];
 const combined=[...new Map([...cachedChannels,...guide].map(c=>[c.id,c])).values()];
 const channels=await configuredChannels(fixture,rebelSport(fixture.sport)?combined:prioritizeChannels(combined));
 if(record&&guide.length){record.channels=combined;void save().catch(()=>{});}
 if(!record&&channels.length){database.matches[result.key]={fixture,channels:combined,match:null};void save().catch(()=>{});}
 const prepared=!includeUnreleased&&savedLineup(result.key,fixture,settings);
 if(prepared?.length)return {...result,channels:prepared.map(({url,...channel})=>channel),complete:true,waitingForEvent:false};
 const screened=!includeUnreleased&&screenFeeds?screenFeeds(channels,{startChecks:true}):{channels,checking:false};
 const previous=savedLineup(result.key,fixture,settings);
 const adminVerification=includeUnreleased&&screenFeeds?screenFeeds(channels,{
  startChecks:Boolean(opensAt&&!previous&&day(opensAt+streamLeadTime)===day()),
 }):null;
 const measured=adminVerification?new Map(adminVerification.channels.map(channel=>[channel.id,channel.bitrateMbps])):null;
 const manualFightChannels=fixture.sport==='fight'&&!includeUnreleased?channels.filter(channel=>settings.streams?.[fixtureIdentity(fixture)]?.[channel.id]?.enabled===true):[];
 const lineup=includeUnreleased?channels.map(channel=>({...channel,bitrateMbps:measured?.get(channel.id)??null})):withAdminChannels(matchChannelLineup(screened.channels,previous||[],screenFeeds?fixture:undefined,channels),screened.channels,fixture,settings);
 for(const channel of manualFightChannels)if(!lineup.some(entry=>entry.id===channel.id))lineup.push(channel);
 if(screened.checking)return {...result,channels:manualFightChannels.map(({url,...channel})=>channel),complete:false,waitingForEvent:false,checkingFeeds:manualFightChannels.length===0};
 if(!includeUnreleased&&screenFeeds&&lineup.length){
  database.lineups??={};
  database.lineups[result.key]={settings:lineupSettings(fixture,settings),channels:lineup};
  await save();
 }
 let preparedLineup=includeUnreleased?previous:null;
 if(includeUnreleased&&opensAt&&adminVerification&&!preparedLineup){
  const oldLineup=database.lineups?.[result.key]?.channels||[];
  const verified=adminVerification.channels;
  preparedLineup=withAdminChannels(
   matchChannelLineup(verified,[],fixture,channels),
   fixture.sport==='fight'?channels:verified,fixture,settings);
  if(preparedLineup.length&&!adminVerification.checking&&day(opensAt+streamLeadTime)===day()){
   database.lineups??={};
   database.lineups[result.key]={settings:lineupSettings(fixture,settings),channels:preparedLineup};
   await save();
  }else if(!preparedLineup.length){
   const available=new Set(channels.map(channel=>channel.id));
   preparedLineup=oldLineup.filter(channel=>available.has(channel.id));
  }
 }
 return {...result,channels:lineup.map(({url,variantUrls,...channel})=>channel),
  ...(preparedLineup?{preparedLineup:preparedLineup.map(({url,...channel})=>channel)}:{}),
  ...(lineup.length?{complete:true,waitingForEvent:false}:{})};
}
async function automaticDailyChannels(fixture){
 if(await configuredCncManifest())return cncDailyChannels(fixture);
 await load();const key=fixtureKey(fixture);const saved=database.matches[key];
 const savedChannels=saved?.channels.filter(c=>!excludedCodec(c));
 if(savedChannels?.length)return {key,channels:prioritizeChannels(savedChannels).map(streamTier).map(({url,...c})=>c),match:saved.match,complete:true};
 // An unprepared fixture can still use the index already built by the daily scan.
 const index=dailyPlaylist?.index||resources?.index;
 if(index){
  const prepared=prepareFixture(fixture,resources?.events||[],index);
  if(prepared.channels.length){
   database.matches[key]={...prepared,preparedDay:day()};
   void save().catch(()=>{});
   return {key,channels:prepared.channels.map(({url,...channel})=>channel),match:prepared.match,complete:true};
  }
 }
 const channels=await addonChannelFallback(fixture);
 if(channels.length){database.matches[key]={fixture,channels,match:null,preparedDay:day()};void save().catch(()=>{});return {key,channels:channels.map(({url,...channel})=>channel),match:null,complete:true};}
 if(fixture.eventId && Number(fixture.start)>Date.now())return {key,channels:[],match:saved?.match||null,complete:true,waitingForEvent:true};
 if(saved?.preparedDay===day())return {key,channels:[],match:saved.match,complete:true};
 if(!saved)database.matches[key]={fixture,match:null,channels:[]};
 void prepareDailyChannels().catch(()=>{});
 return {key,channels:[],match:null,complete:false};
}
async function rebelDailyChannels(fixture){
 await load();
 const key=fixtureKey(fixture);
 const guide=await loadRebelGuide();
 let record=database.matches[key];
 if(record?.playbackProvider!=='rebel-sports'||record.guideSavedAt!==guide.savedAt||Number(record.fixture.start)!==Number(fixture.start)){
  record={fixture,channels:rebelSportsChannels(fixture,guide),match:null,playbackProvider:'rebel-sports',guideSavedAt:guide.savedAt};
  database.matches[key]=record;
  void save().catch(()=>{});
 }
 return {key,channels:record.channels.map(({url,...channel})=>channel),match:null,complete:true,
  waitingForEvent:!record.channels.length&&Number(fixture.start)>Date.now()};
}
const cncDiscoveries=new Map();
const cncEventSports=new Set(['motor-sports','fight','tennis','rugby','golf','billiards','afl','darts','cricket','other']);
const cncEventMatchingVersion=5;
function confirmedCncBroadcasters(fixture){
 if(fixture.sport==='football'&&/^premier league$/i.test(fixture.competition||'')&&/^(?:england|uk)?$/i.test(fixture.country||'')){
  const home=String(fixture.home).toLowerCase(),away=String(fixture.away).toLowerCase(),start=Number(fixture.start);
  if(start===Date.UTC(2026,11,6,14)){
   if(home==='everton'&&away==='fulham')return ['Sky Sports Premier League UK','NBCSN US'];
   if(/^newcastle(?: united)?$/.test(home)&&away==='sunderland')return ['Sky Sports Main Event UK','Universo US'];
  }
  if(start===Date.UTC(2026,11,6,16,30)&&/^tottenham(?: hotspur)?$/.test(home)&&away==='arsenal'){
   return ['Sky Sports Football UK','Sky Sports Main Event UK','USA Network US'];
  }
 }
 if(fixture.sport!=='motor-sports'||!/^Abu Dhabi Grand Prix(?: Practice [123]| Qualifying)?$/i.test(fixture.home)||
   Number(fixture.start)<Date.UTC(2026,11,4)||Number(fixture.start)>=Date.UTC(2026,11,7))return [];
 return ['Sky Sports F1 UK','FOX Sports 506 AU'];
}
async function cncDailyChannels(fixture,{background=false}={}){
 await load();const key=fixtureKey(fixture),saved=database.matches[key];
 const valid=saved?.playbackProvider==='cnc'&&recordMatchesSource(saved);
 const reply=record=>({key,channels:record.channels.map(({url,...c})=>c),match:record.match,complete:true,waitingForEvent:!record.channels.length&&fixture.start>Date.now()});
 const indexGrew=valid&&saved.missingBroadcasters&&cncCatalog?.revision?.()>(saved.catalogSize||0);
 const fresh=valid&&typeof saved.missingBroadcasters==='boolean'&&!indexGrew&&
  saved.eventMatchingVersion===cncEventMatchingVersion&&
  (saved.checkedAt>Date.now()-5*60000||saved.channels.length&&!saved.missingBroadcasters&&saved.preparedDay===day());
 if(fresh)return reply(saved);
 if(!cncDiscoveries.has(key)){
  const job=discoverCncChannels(fixture).finally(()=>cncDiscoveries.delete(key));
  cncDiscoveries.set(key,job);void job.catch(()=>{});
 }
 if(background)return cncDiscoveries.get(key);
 // Serve yesterday's saved channel references during refresh. Never open video here.
 if(valid&&saved.channels.length)return reply(saved);
 void cncDiscoveries.get(key).catch(()=>{});
 return {key,channels:[],match:null,complete:false};
}
function broadcasterQuery(name){
 if(/\busa network\b/i.test(name))return 'usa network';
 if(/\bsky sports? main events?\b/i.test(name))return 'main event';
 return channelIdentity(name).name.replace(/sportdigital/g,'sport digital');
}
async function discoverCncChannels(fixture){
 const key=fixtureKey(fixture),source=await inputs();
 let all=[...source.index.values()].flat();
 const event=matchDaddyEvent(source.events,fixture);
 const names=prioritizeChannels((event?.channels||[]).map(channel=>({name:channel.name}))).map(channel=>channel.name);
 const missing=names.filter(name=>!matchingCncChannels([name],all,{fixture}).length);
 const queries=[...new Map(missing.map(name=>[broadcasterQuery(name),{text:broadcasterQuery(name),priority:/^(?:us|uk|nz|au|ie|ca)$/.test(channelIdentity(name).region)}])).values()].filter(query=>query.text).slice(0,12);
 for(let offset=0;offset<queries.length;offset+=3)await Promise.all(queries.slice(offset,offset+3).map(query=>cncCatalog.search(query.text,{priority:query.priority}).catch(()=>[])));
 const catalog=await cncCatalog();
 all=cncOnly?catalog.filter(channel=>directCnc(channel.url)):catalog;
 // Only channels named by the matched DaddyLive event may enter the lineup.
 // The Clown catalog supplies playback addresses, never independent event guesses.
 const channels=new Map(matchingCncChannels(names,all,{fixture}).map(channel=>[channel.id,streamTier(channel)]));
 const chosen=prioritizeChannels([...channels.values()]);
 const previous=database.matches[key];
 if(!chosen.length&&!source.scheduleAvailable&&previous?.playbackProvider==='cnc'&&recordMatchesSource(previous)&&previous.channels.length){previous.checkedAt=Date.now();return {key,channels:previous.channels.map(({url,...c})=>c),match:previous.match,complete:true};}
 const missingBroadcasters=(!event||!names.length)||names.some(name=>!matchingCncChannels([name],all,{fixture}).length);
 const record={fixture,channels:chosen,match:event?{name:event.name,timestamp:event.timestamp}:null,playbackProvider:'cnc',matchingSource:cncMatchingSource,checkedAt:Date.now(),preparedDay:day(),missingBroadcasters,catalogSize:catalog.length,eventMatchingVersion:cncEventMatchingVersion};
 database.matches[key]=record;void save().catch(()=>{});
 return {key,channels:chosen.map(({url,...channel})=>channel),match:record.match,complete:true,waitingForEvent:!chosen.length&&fixture.start>Date.now()};
}
const resolveSelectedFlixnest=createFlixnestResolver({dataRoot});
const resolveSelectedEasyplay=createEasyplayResolver();
const resolveSelectedPengu=createPenguResolver();
const resolveSelectedStremverse=createStremverseResolver();
const sourceExpiry=url=>penguExpiry(url)||flixTokenExpiry(url);
async function resolveSource(stableUrl,reference){
 if(reference.provider==='IPTV HLS Proxy'&&reference.variantUrls?.length){
  if(iptvProxyOrigin()==='https://scorezone-huhu-direct-test.scorezone.workers.dev')return reference.url;
  return selectHuhuPlayback(reference.variantUrls,iptvProxyOrigin());
 }
 if(reference.provider==='IPTV HLS Proxy'&&iptvProxyUrl(stableUrl))return stableUrl;
 if(rebelMediaUrl(stableUrl))return stableUrl;
 if(cncOnly){if(directCnc(stableUrl))return stableUrl;throw Error('A direct CNCverse stream is required');}
 if(process.env.PLAYBACK_PROVIDER==='stremverse')return resolveSelectedStremverse(stableUrl,reference);
 if(process.env.PLAYBACK_PROVIDER==='pengu')return resolveSelectedPengu(stableUrl,reference);
 if(process.env.PLAYBACK_PROVIDER==='easyplay')return resolveSelectedEasyplay(stableUrl);
 if(await configuredCncManifest()){if(cncMediaUrl(stableUrl))return stableUrl;throw Error('Channel source changed; refresh the match');}
 if(!flixChannelUrl(stableUrl))throw Error('Channel source changed; refresh the match');
 return resolveSelectedFlixnest(stableUrl);
}

const relaySources=new Map();
async function issueRelaySession(url,expiresAt,{local=false,feed}={}){
 if(new URL(url).origin==='https://scorezone-huhu-direct-test.scorezone.workers.dev'){
  const response=await fetch('https://scorezone-huhu-direct-test.scorezone.workers.dev/api/sessions',{method:'POST',
   headers:{Authorization:'Bearer '+await sessionApiKey(),'Content-Type':'application/json'},
   body:JSON.stringify({url,...(expiresAt?{expiresAt}:{})}),signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw Error('Cloudflare playback session unavailable');
  const ticket=await response.json();
  if(!/^\/media\/[\w-]+\.m3u8$/.test(ticket.path)||!(ticket.expiresAt>Date.now()))throw Error('Invalid Cloudflare playback session');
  return {...ticket,url:'https://scorezone-huhu-direct-test.scorezone.workers.dev'+ticket.path};
 }
 const expiry=sourceExpiry(url);if(expiry)expiresAt=Math.min(expiresAt||Infinity,expiry);
 const remote=local?null:playbackRelay();
 const key=remote?.apiKey||await sessionApiKey();
 const r=await fetch(`${remote?.origin||relayInternalOrigin}/api/sessions`,{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify({url,validate:false,...(feed?{feedId:feed.id,feedName:feed.name}:{}),...(expiresAt?{expiresAt}:{})}),signal:AbortSignal.timeout(15000),redirect:'error'});
 if(!r.ok)throw Error('Relay unavailable');const ticket=await r.json();
 if(!/^\/hls\/[\w-]+\/index\.m3u8$/.test(ticket.path||'')||!(ticket.expiresAt>Date.now()))throw Error('Invalid relay session');
 return ticket;
}
const sharedVideo=()=>false;
const selectedReferences=new Map();
async function createSession(url,reference){
 if(reference.provider==='IPTV HLS Proxy'&&iptvProxyUrl(url)){
  await ensureLocalRelay();
  const ticket=await issueRelaySession(url,undefined,{local:true});
  relaySources.set(reference.id,url);
  return {url:ticket.url||publicOrigin+ticket.path,expiresAt:ticket.expiresAt};
 }

 if(rebelMediaUrl(url)){
  await ensureLocalRestream();
  const r=await fetch(`${restreamInternalOrigin}/api/sessions`,{method:'POST',headers:{Authorization:`Bearer ${await sessionApiKey()}`,'Content-Type':'application/json'},body:JSON.stringify({channelId:reference.id,sourceUrl:url}),signal:AbortSignal.timeout(10000)});
  if(!r.ok)throw Error('Restream unavailable');const ticket=await r.json();
  if(!/^\/restream\/[\w.-]+\/index\.m3u8$/.test(ticket.path||''))throw Error('Invalid restream reply');
  return {url:ticket.url||publicOrigin+ticket.path,expiresAt:ticket.expiresAt};
 }

 if(['pengu','stremverse'].includes(process.env.PLAYBACK_PROVIDER)){selectedReferences.set(reference.id,reference.url);while(selectedReferences.size>1000)selectedReferences.delete(selectedReferences.keys().next().value);}
 if(managed&&!sharedVideo()){
  const ticket=await issueRelaySession(url);
  relaySources.set(reference.id,url);
  return {url:`${playbackRelay()?.origin||publicOrigin}${ticket.path}`,expiresAt:ticket.expiresAt};
 }

 await ensureLocalRelay();
 const key=await sessionApiKey();
 const r=await fetch(`${relayInternalOrigin}/api/sessions`,{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify({url,validate:false,...(sourceExpiry(url)?{expiresAt:sourceExpiry(url)}:{})}),signal:AbortSignal.timeout(15000),redirect:'error'});
 if(!r.ok)throw Error('Relay unavailable');const s=await r.json();
 if(!/^\/hls\/[\w-]+\/index\.m3u8$/.test(s.path||'')||!(s.expiresAt>Date.now()))throw Error('Invalid relay session');
 if(cncDirectRelay||process.env.PLAYBACK_PROVIDER==='stremverse'){
  relaySources.set(reference.id,url);
  return {url:`${publicOrigin}${s.path}`,expiresAt:s.expiresAt};
 }
 await ensureLocalRestream();
 const response=await fetch(`${restreamInternalOrigin}/api/sessions`,{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify({channelId:reference.id,relayUrl:`${relayInternalOrigin}${s.path}`,relayExpiresAt:s.expiresAt,expiresAt:s.expiresAt,sourceUrl:url}),signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw Error('Restream unavailable');const restream=await response.json();
 if(!/^\/restream\/[\w.-]+\/index\.m3u8$/.test(restream.path||''))throw Error('Invalid restream reply');
 return {url:`${publicOrigin}${restream.path}`,expiresAt:restream.expiresAt};
}
const resolvePlayback=createPlaybackResolver({resolveSource,createSession});
async function cncTvEntries(){
 const entries=await adminPlaylist();
 return entries.filter(entry=>directCnc(entry.url)&&!excludedCodec(entry)&&!streamTier(entry).locked);
}
export async function listCncTvChannels(){
if(proxyOnly)return (await iptvHuhuTvChannels()).map(({id,name,group,poster})=>({id,name,group,poster,provider:'HUHU Live TV',genres:group?[group]:['Live TV']}));

 return (await cncTvEntries()).map(({id,name})=>({id,name,provider:'CNCverse'}));
}
export async function playCncTvChannel(channelId){
 if(proxyOnly){
  const channel=(await iptvHuhuTvChannels()).find(entry=>entry.id===channelId);
  if(!channel)throw Object.assign(Error('Channel unavailable'),{status:404});
  return resolvePlayback(channel);
 }

 const channel=(await cncTvEntries()).find(entry=>entry.id===channelId);
 if(!channel){const error=Error('CNCverse channel unavailable');error.status=404;throw error;}
 return resolvePlayback(channel);
}
export function invalidateDailyPlayback(channelId,sourceUrl){
 if(!['pengu','stremverse'].includes(process.env.PLAYBACK_PROVIDER))return;
 const reference=selectedReferences.get(channelId);if(reference)(process.env.PLAYBACK_PROVIDER==='stremverse'?resolveSelectedStremverse:resolveSelectedPengu).invalidate(reference,sourceUrl);
 resolvePlayback.invalidate(channelId);
}
export async function playDailyChannel(matchKey,channelId,access=null,{screenFeeds}={}){
 await load();const record=database.matches[matchKey];
 if(proxyOnly&&record?.playbackProvider!=='iptv-proxy')throw Object.assign(Error('Channel unavailable'),{status:404});
 if(record&&(record.streamEnded||matchHasEnded(record.fixture)))throw Object.assign(Error('This event has ended.'),{status:410});
 const opensAt=record&&playbackAvailableAt(record.fixture);
 if(opensAt)throw Object.assign(Error('Stream will be available 5mins to the game'),{status:425,playbackAvailableAt:opensAt});
 const cached=recordMatchesSource(record)?record?.channels||[]:[];
 const channels=record&&(rebelSport(record.fixture.sport)?cached:prioritizeChannels(cached));
 const settings=await adminSettings();
 if(record&&fixtureDisabled(record.fixture,settings))throw Error('Unknown channel');
 const pinned=record&&(proxyOnly?(screenFeeds?savedRankedIptvLineup(matchKey,record.fixture,settings):null):savedLineup(matchKey,record.fixture,settings));
 let reference=pinned?.find(c=>c.id===channelId);
 if(!pinned){
  const configured=record?await configuredChannels(record.fixture,channels):[];
  const screened=proxyOnly?{checking:false,channels:configured}:screenFeeds?screenFeeds(configured):{checking:false,channels:configured};
  const manualFightChannel=record?.fixture.sport==='fight'&&settings.streams?.[fixtureIdentity(record.fixture)]?.[channelId]?.enabled===true;
  reference=proxyOnly?(screenFeeds?prepareRankedIptvLineup(matchKey,record,configured,settings,screenFeeds).lineup:configured).find(c=>c.id===channelId):(manualFightChannel&&configured.find(channel=>channel.id===channelId))||!screened.checking&&withAdminChannels(matchChannelLineup(screened.channels,[],screenFeeds?record?.fixture:undefined,configured),screened.channels,record?.fixture||{},settings).find(c=>c.id===channelId);
 }
 if(!reference || excludedCodec(reference))throw Error('Unknown channel');
 if(streamTier(reference).locked && (!access?.premium || access.expiresAt<=Date.now())){const error=Error('Premium required');error.status=403;throw error;}
 if(proxyOnly&&screenFeeds){
  const ticket=await issueRelaySession(reference.url,reference.locked?access.expiresAt:undefined,{local:true,feed:reference});
  return {url:ticket.url||publicOrigin+ticket.path,expiresAt:ticket.expiresAt,id:reference.id,name:reference.name,locked:reference.locked};
 }
 let session=await resolvePlayback(reference);
 if(streamTier(reference).locked&&reference.provider==='IPTV HLS Proxy'){
  const ticket=await issueRelaySession(relaySources.get(reference.id)||reference.url,access.expiresAt,{local:true});
  session={url:ticket.url||publicOrigin+ticket.path,expiresAt:ticket.expiresAt};
 }else if(streamTier(reference).locked && !rebelMediaUrl(reference.url) && (cncDirectRelay||process.env.PLAYBACK_PROVIDER==='stremverse'||managed&&!sharedVideo())){
  const source=relaySources.get(reference.id);if(!source)throw Error('Select channel again');
  const local=cncDirectRelay||process.env.PLAYBACK_PROVIDER==='stremverse';
  const ticket=await issueRelaySession(source,access.expiresAt,{local});
  session={url:`${local?publicOrigin:playbackRelay()?.origin||publicOrigin}${ticket.path}`,expiresAt:ticket.expiresAt};
 }else if(streamTier(reference).locked){
  const key=await sessionApiKey();
  const r=await fetch(`${restreamInternalOrigin}/api/sessions`,{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify({channelId:reference.id,expiresAt:Math.min(access.expiresAt,session.expiresAt)}),signal:AbortSignal.timeout(10000)});
  if(!r.ok)throw Error('Restream unavailable');const ticket=await r.json();
  session={url:`${publicOrigin}${ticket.path}`,expiresAt:ticket.expiresAt};
 }
 return {...session,id:reference.id,name:reference.name,locked:streamTier(reference).locked};
}
export async function warmScheduledMatchFeeds(screenFeeds,warmed,now=Date.now()){
 await load();
 const settings=await adminSettings();
 const ready=[],today=day(now);
 for(const [key,record] of Object.entries(database.matches)){
  const start=scheduledKickoff(record.fixture);
  if(!start||now-start>2*60000||record.streamEnded||matchHasEnded(record.fixture)||!record.channels?.length||!recordMatchesSource(record)||savedLineup(key,record.fixture,settings)?.length)continue;
  if(start-now>streamLeadTime&&day(start)!==today)continue;
  const phase=start-now>streamLeadTime?'daily':start-now>2*60000?'opening':'kickoff';
  const attempt=warmed.get(key);
  if(attempt?.phase!==`${start}:${phase}`||attempt.retryAt<=now)
   ready.push({key,record,start,phase,lastAttempt:attempt?.at||0});
 }
 ready.sort((a,b)=>a.lastAttempt-b.lastAttempt||a.start-b.start);
 for(const {key,record,start,phase} of ready.slice(0,4)){
  const ordered=rebelSport(record.fixture.sport)?record.channels:prioritizeChannels(record.channels);
  const candidates=await configuredChannels(record.fixture,ordered);
  const verification=candidates.length?screenFeeds(candidates,{startChecks:true,daily:phase==='daily'}):null;
  if(verification&&!verification.checking){
   const previous=savedLineup(key,record.fixture,settings);
   const channels=withAdminChannels(matchChannelLineup(verification.channels,previous||[],record.fixture,candidates),record.fixture.sport==='fight'?candidates:verification.channels,record.fixture,settings);
   if(channels.length){
    database.lineups??={};
    database.lineups[key]={settings:lineupSettings(record.fixture,settings),channels};
    await save();
   }
  }
  warmed.set(key,{phase:`${start}:${phase}`,at:now,retryAt:now+(verification?.checking?15000:60000)});
 }
 for(const [key] of warmed){
  if(Number(database.matches[key]?.fixture?.start||0)<now-2*60000)warmed.delete(key);
 }
}
export async function refreshMatchEndings(){
 await load();
 const now=Date.now(),groups=new Map();
 for(const record of Object.values(database.matches)){
  const fixture=record.fixture,start=scheduledKickoff(fixture),slug=sports[fixture.sport];
  if(!slug||!start||start>now||now-start>86400000||record.streamEnded||!record.channels?.length)continue;
  const date=new Date(start).toISOString().slice(0,10).replaceAll('-','');
  const key=`${slug}/${date}`;
  if(!groups.has(key))groups.set(key,{sport:fixture.sport,records:[]});
  groups.get(key).records.push(record);
 }
 let changed=false;
 const settings=await adminSettings();
 const locations=[...groups.entries()];
 for(let offset=0;offset<locations.length;offset+=3){
  await Promise.all(locations.slice(offset,offset+3).map(async([key,{sport,records}])=>{
   const feed=await get(`https://prod-cdn-public-api.livescore.com/v1/api/app/date/${key}/0.0?locale=en&MD=1`).catch(()=>null);
   if(!feed)return;
   const ended=new Set(normalizeLiveScore(feed,sport,settings).filter(event=>isTerminalMatchStatus(event.status)).map(event=>fixtureIdentity(event)));
   for(const record of records){
    if(!ended.has(fixtureIdentity(record.fixture)))continue;
    rememberFinishedMatch(record.fixture);record.streamEnded=true;changed=true;
   }
  }));
 }
 if(changed)await save();
}
async function warmIptvLineups(screenFeeds,attempts){
 await load();
 const settings=await adminSettings(),now=Date.now();
 const candidates=Object.entries(database.matches).filter(([key,record])=>{
  const start=Number(record.fixture.start);
  return record.playbackProvider==='iptv-proxy'&&record.channels?.length&&
   start>=now-2*3600000&&start<=now+15*60000&&!record.streamEnded&&!matchHasEnded(record.fixture)&&
   !fixtureDisabled(record.fixture,settings)&&!savedRankedIptvLineup(key,record.fixture,settings)?.length&&
   (attempts.get(key)||0)<=now;
 }).sort(([,a],[,b])=>a.fixture.start-b.fixture.start);
 for(const [key,record] of candidates.slice(0,2)){
  if(screenFeeds.pendingCount?.()>=12)break;
  const channels=await configuredChannels(record.fixture,record.channels);
  const {checking}=prepareRankedIptvLineup(key,record,channels,settings,screenFeeds);
  attempts.set(key,now+(checking?15000:60000));
 }
 for(const [key,expires] of attempts)if(expires<=now)attempts.delete(key);
}
export function startDailyPreparation({screenFeeds}={}){
 if(proxyOnly&&!dailyIptv)return ()=>{};
 void prepareDailyChannels().catch(()=>{});
 const dailyTimerMs=()=>!dailyIptv&&dailyPlaylist?.day===day()&&dailyPlaylist?.index?.size?iptvScanInterval:30000;
 timer=setInterval(()=>{void prepareDailyChannels().catch(()=>{});},dailyTimerMs());timer.unref();
 const warmed=new Map();
 let warming=false;
 const warm=async()=>{
  if(!screenFeeds||warming)return;
  warming=true;
  try{if(dailyIptv)await warmIptvLineups(screenFeeds,warmed);else await warmScheduledMatchFeeds(screenFeeds,warmed);}catch{}finally{warming=false;}
 };
 const warmTimer=screenFeeds?setInterval(warm,15000):null;
 warmTimer?.unref();
 void warm();
 if(dailyIptv)return ()=>{clearInterval(timer);clearInterval(warmTimer);};
 let refreshingEndings=false;
 const endings=async()=>{
  if(refreshingEndings)return;
  refreshingEndings=true;
  try{await refreshMatchEndings();}catch{}finally{refreshingEndings=false;}
 };
 const endingsTimer=setInterval(endings,60000);
 endingsTimer.unref();
 void endings();
 return ()=>{clearInterval(timer);clearInterval(warmTimer);clearInterval(endingsTimer);};
}


