import {createFlixnestResolver,flixTokenExpiry} from './flixnest-resolver.mjs';
import {setImmediate as yieldToRequests} from 'node:timers/promises';
import {createCncCatalog,cncMediaUrl,matchingCncChannels} from './cnc-source.mjs';
import {createEasyplayResolver} from './easyplay-source.mjs';
import {createPenguCatalog,createPenguResolver,penguExpiry} from './pengu-source.mjs';
import {createFlixEventLookup} from './flix-event-channels.mjs';
import {managed,dataRoot,publicOrigin,sessionApiKey,configuredPlaylistUrl,configuredCncManifest,relayInternalOrigin,restreamInternalOrigin,playbackRelay} from './runtime-config.mjs';
import {pathToFileURL} from 'node:url';
import {join,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {streamTier,excludedCodec} from '../shared/stream-tier.js';
import {addonFixture} from '../src/addon-fixture.js';
import {catalogApi} from './catalog-api.mjs';
import {adminSettings,fixtureDisabled} from './admin-store.mjs';
import {fixtureIdentity,orderChannels} from '../shared/admin-catalog.js';
import {addonCatalogUrl} from './addon-catalog-source.mjs';
import {ensureLocalRelay,ensureLocalRestream} from './local-relay-process.mjs';
import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {parseDaddySchedule,channelIdentity} from '../src/daddy-matching.js';
import {normalizeLiveScore,includeCatalogEvent} from '../src/livescore-catalog.js';
import {fixtureKey,parsePlaylist,providerPlaylistUrls,playlistIndex,prepareFixture,createPlaybackResolver,prioritizeChannels} from './daily-channel-core.mjs';
const root=pathToFileURL(join(dataRoot,'daily-channels')+sep);
const sports={football:'soccer',basketball:'basketball','american-football':'american-football',hockey:'hockey',baseball:'baseball','motor-sports':'motorsport',fight:'boxing',tennis:'tennis',rugby:'rugby-union',golf:'golf',billiards:'billiards',afl:'afl',darts:'darts',cricket:'cricket',other:'other'};
const day=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Lagos',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
let loaded, database, preparing, timer, resources, resourcePending;
const cacheVersion = 20;
let dailyPlaylist, playlistPending,cncCatalog,cncManifest,eventLookup;
let playlistDiskPending, playlistRetryAt=0;
export function discoveryHealth(){return {channelEntries:dailyPlaylist?.index?[...dailyPlaylist.index.values()].reduce((n,a)=>n+a.length,0):0,scheduleEvents:resources?.events?.length||0,scheduleAvailable:Boolean(resources?.scheduleAvailable),indexLoading:Boolean(playlistPending),dailyPreparing:Boolean(preparing),activeLookups:cncDiscoveries.size};}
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
  const provider=await configuredCncManifest()?(process.env.PLAYBACK_PROVIDER==='pengu'?'pengu-v2':process.env.PLAYBACK_PROVIDER==='easyplay'?'easyplay':'cnc'):'flixnest';
  if(database.sourceProvider!==provider){
   for(const record of Object.values(database.matches)){record.channels=(record.channels||[]).filter(channel=>provider!=='flixnest'?cncMediaUrl(channel.url):flixChannelUrl(channel.url));record.preparedDay='';}
   database.sourceProvider=provider;database.completedSports=[];
  }
  return database;
 })();
 return loaded;
}
let saving=Promise.resolve();
function save(){saving=saving.catch(()=>{}).then(async()=>{await mkdir(root,{recursive:true});await writeFile(new URL(`current-${process.pid}.tmp`,root),JSON.stringify(database));await rename(new URL(`current-${process.pid}.tmp`,root),new URL('current.json',root));});return saving;}
async function loadPlaylist({refresh=false,query=''}={}){
 const manifest=await configuredCncManifest();
 if(manifest){
  if(cncManifest!==manifest){cncManifest=manifest;cncCatalog=(process.env.PLAYBACK_PROVIDER==='pengu'?createPenguCatalog:createCncCatalog)({manifestUrl:manifest,dataRoot});}
  let entries=await cncCatalog({refresh});
  if(refresh&&query.length>=3&&!entries.some(channel=>channel.name.toLowerCase().includes(query.toLowerCase()))){await cncCatalog.search(query);entries=await cncCatalog();}
  dailyPlaylist={day:day(),index:playlistIndex(entries)};
  return dailyPlaylist.index;
 }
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
  const entries=[...new Map(results.flatMap((result,i)=>result.status==='fulfilled'?result.value:[...(dailyPlaylist?.index.values()||[])].flat().filter(entry=>entry.url.startsWith(sources[i].replace(/playlist\.m3u8$/,'stream/')))).map(entry=>[entry.id,entry])).values()];
  playlistRetryAt=results.some(result=>result.status==='rejected')?Date.now()+30000:0;
  if(results.some(result=>result.status==='rejected'))console.warn('Some IPTV provider playlists could not refresh; retained cached channels where available');
  if(!entries.length)throw Error('IPTV playlist empty');
  dailyPlaylist={day:results.every(result=>result.status==='fulfilled')?today:'',index:playlistIndex(entries)};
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
 const [html,index]=await Promise.all([get('https://thedaddy.pk/','text').catch(()=>null),loadPlaylist()]);
 const parsed=html===null?[]:parseDaddySchedule(html);
 const events=parsed.length?parsed:resources?.events||[];
 resources={day:day(),events,index,scheduleAvailable:parsed.length>0,scheduleExpires:Date.now()+300000};return resources;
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
async function storeFixture(fixture,source){
 if(cncManifest){await cncDailyChannels(fixture,{background:true});await yieldToRequests();return;}
 const key=fixtureKey(fixture);
 const prepared=prepareFixture(fixture,source.events,source.index);
 if(!prepared.channels.length&&!source.scheduleAvailable&&database.matches[key]?.channels.length&&(!cncManifest||database.matches[key].channels.every(c=>cncMediaUrl(c.url))))return;
 database.matches[key]={...prepared,preparedDay:day()};
 await yieldToRequests();
}
export async function prepareDailyChannels(){
 if(preparing)return preparing;
 preparing=(async()=>{
  await load(); const today=day();
  const source=await inputs();database.version=cacheVersion;
  if(database.day===today&&database.completedSports.length===Object.keys(sports).length){
   // Re-match stored fixtures against schedule updates; channel URLs and the
   // daily IPTV index remain reusable without resolving any playback links.
   for(const record of Object.values(database.matches))await storeFixture(record.fixture,source);
   await save();return;
  }
  if(database.day!==today){
   const carry=Object.fromEntries(Object.entries(database.matches).filter(([,m])=>includeCatalogEvent({timestamp:Number(m.fixture.start),status:''})));
   database={version:cacheVersion,sourceProvider:database.sourceProvider,day:today,matches:carry,completedSports:[]};
  }
  for(const record of Object.values(database.matches))await storeFixture(record.fixture,source);
  await save();
  // Bound catalog concurrency so one slow sport cannot block every later sport.
  const remaining=Object.entries(sports).filter(([sport])=>!database.completedSports.includes(sport));
  async function prepareSport([sport,slug]){
   try{
    const feed=await get(`https://prod-cdn-public-api.livescore.com/v1/api/app/date/${slug}/${today.replaceAll('-','')}/0.0?locale=en&MD=1`);
    if(!Array.isArray(feed.Stages))throw Error('Invalid catalog');
    const previous=new Date(`${today}T12:00:00Z`);previous.setUTCDate(previous.getUTCDate()-1);
    const previousFeed=await get(`https://prod-cdn-public-api.livescore.com/v1/api/app/date/${slug}/${previous.toISOString().slice(0,10).replaceAll('-','')}/0.0?locale=en&MD=1`).catch(()=>({Stages:[]}));
    const settings=await adminSettings();
    for(const event of [...normalizeLiveScore(previousFeed,sport,settings),...normalizeLiveScore(feed,sport,settings)].filter(e=>includeCatalogEvent(e))){
     const fixture={home:event.home_team_name,away:event.away_team_name,sport,start:event.timestamp,competition:event._league,country:event._country||''};
     await storeFixture(fixture,source);
    }
    database.completedSports.push(sport);await save();
   }catch(error){
    if([404,410].includes(error.status)){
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
 const index=await loadPlaylist(options);
 return [...index.values()].flat();
}
const flixChannelUrl=value=>{try{const u=new URL(value);return u.origin==='https://live.flixnest.app'&&!u.username&&!u.password&&/^\/u\/[A-Za-z0-9_.-]+\/live\/stream\/[^/]+\.m3u8$/.test(u.pathname);}catch{return false;}};
export async function adminEventChannels(fixture){
 const cnc=Boolean(await configuredCncManifest());
 if(!eventLookup){const u=new URL(await configuredPlaylistUrl());const account=u.pathname.split('/')[2].split('.')[0];eventLookup=createFlixEventLookup({base:'https://flixnest.app/flix-streams/u/'+account});}
 const names=await eventLookup(fixture);
 const index=await loadPlaylist();
 const queries=[...new Set(names.map(name=>channelIdentity(name).name.split(' ')[0]).filter(Boolean))].slice(0,8);
 if(cnc)for(const query of queries)await cncCatalog.search(query);
 const all=cnc?await cncCatalog():[...index.values()].flat();
 return {broadcasters:names.map(name=>({name,channels:matchingCncChannels([name],all).map(channel=>{const {url,...safe}=streamTier(channel);return safe;})}))};
}
export async function configuredChannels(fixture,channels,{playlist=adminPlaylist}={}){
 const settings=await adminSettings();
 if(fixtureDisabled(fixture,settings))return [];
 const rules=settings.streams[fixtureIdentity(fixture)]||{};
 const cnc=Boolean(await configuredCncManifest());
 const allowed=channel=>cnc?Boolean(cncMediaUrl(channel.url)):flixChannelUrl(channel.url);
 const entries=new Map(channels.filter(allowed).map(channel=>[channel.id,channel]));
 const additions=Object.entries(rules).filter(([id,rule])=>rule.enabled&&!entries.has(id));
 if(additions.length){
  const missing=[];
  for(const [id,rule]of additions){
   const saved=rule.channel;
   if(saved?.id===id&&saved.name&&saved.url&&allowed(saved))entries.set(id,saved);
   else missing.push(id);
  }
  if(missing.length){const index=new Map((await playlist()).map(entry=>[entry.id,entry]));for(const id of missing){const entry=index.get(id);if(entry&&allowed(entry))entries.set(id,entry);}}
 }
 const result=[...entries.values()].filter(channel=>rules[channel.id]?.enabled!==false&&!excludedCodec(channel)).map(channel=>streamTier({...channel,...(typeof rules[channel.id]?.locked==='boolean'?{adminLocked:rules[channel.id].locked}:{})}));
 return orderChannels(result,settings.streamOrder?.[fixtureIdentity(fixture)]||[]);
}
export async function listDailyChannels(fixture){
 const settings=await adminSettings();
 if(fixtureDisabled(fixture,settings))return {channels:[],match:null,complete:true};
 const result=await automaticDailyChannels(fixture);
 const record=database.matches[result.key];
 if(record)record.fixture={...record.fixture,...fixture};
 const channels=await configuredChannels(fixture,record?.channels||[]);
 if(!record&&channels.length)database.matches[result.key]={fixture,channels:[],match:null};
 return {...result,channels:channels.map(({url,...channel})=>channel),...(channels.length?{complete:true,waitingForEvent:false}:{})};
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
const cncDiscoveries=new Map();
async function cncDailyChannels(fixture,{background=false}={}){
 await load();const key=fixtureKey(fixture),saved=database.matches[key];
 const valid=saved?.playbackProvider==='cnc';
 const reply=record=>({key,channels:record.channels.map(({url,...c})=>c),match:record.match,complete:true,waitingForEvent:!record.channels.length&&fixture.start>Date.now()});
 // An empty result can predate a completed metadata import. Rematch the current
 // in-memory inputs before honoring its negative-cache timer; no upstream I/O.
 if(valid&&!saved.channels.length&&dailyPlaylist?.index&&resources?.events?.length){
  const prepared=prepareFixture(fixture,resources.events,dailyPlaylist.index);
  const channels=await configuredChannels(fixture,prepared.channels.filter(c=>cncMediaUrl(c.url)));
  if(channels.length){Object.assign(saved,{fixture,channels,match:prepared.match,checkedAt:Date.now(),preparedDay:day()});void save().catch(()=>{});return reply(saved);}
 }
 const fresh=valid&&(saved.channels.length?(saved.preparedDay===day()||saved.checkedAt>Date.now()-5*60000):saved.checkedAt>Date.now()-5*60000);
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
async function discoverCncChannels(fixture){
 const key=fixtureKey(fixture);
 let index=await loadPlaylist(),all=[...index.values()].flat();
 const eventQuery=String(fixture.home).normalize('NFKD').replace(/\p{M}/gu,'').split(/[^A-Za-z0-9]+/).find(word=>word.length>=4&&!/^(?:united|city|games|series)$/i.test(word));
 if(eventQuery&&!prepareFixture(fixture,resources?.events||[],index).channels.length){try{await cncCatalog.search(eventQuery);all=await cncCatalog();index=playlistIndex(all);}catch{}}
 const prepared=prepareFixture(fixture,resources?.events||[],index);
 const channels=new Map(prepared.channels.filter(c=>cncMediaUrl(c.url)).map(c=>[c.id,c]));
 try{
  if(!eventLookup){const u=new URL(await configuredPlaylistUrl());const account=u.pathname.split('/')[2].split('.')[0];eventLookup=createFlixEventLookup({base:'https://flixnest.app/flix-streams/u/'+account});}
  const names=await eventLookup(fixture);
  const missing=[...new Set(names.filter(name=>!matchingCncChannels([name],all).length).map(name=>channelIdentity(name).name.replace(/sportdigital/g,'sport digital')).filter(Boolean))].slice(0,12);
  for(let offset=0;offset<missing.length;offset+=3)await Promise.all(missing.slice(offset,offset+3).map(query=>cncCatalog.search(query).catch(()=>[])));
  all=await cncCatalog();
  for(const channel of matchingCncChannels(names,all))channels.set(channel.id,streamTier(channel));
 }catch{}
 if(!channels.size){
  try{
   const source=await inputs();
   const {matchDaddyEvent}=await import('../src/daddy-matching.js');const event=matchDaddyEvent(source.events,fixture);
   const queries=[...new Set((event?.channels||[]).map(wanted=>channelIdentity(wanted.name).name.replace(/sportdigital/g,'sport digital')).filter(Boolean))].slice(0,8);
   for(let offset=0;offset<queries.length;offset+=3)await Promise.all(queries.slice(offset,offset+3).map(query=>cncCatalog.search(query).catch(()=>[])));
   all=await cncCatalog();index=playlistIndex(all);
   for(const channel of matchingCncChannels((event?.channels||[]).map(c=>c.name),all))channels.set(channel.id,streamTier(channel));
   for(const channel of prepareFixture(fixture,source.events,index).channels)channels.set(channel.id,channel);
  }catch{}
 }
 const selected=prioritizeChannels([...channels.values()]);
 const chosen=selected.slice(0,8);for(const channel of selected)if(channel.locked&&!chosen.some(c=>c.id===channel.id))chosen.push(channel);
 const previous=database.matches[key];
 if(!chosen.length&&previous?.playbackProvider==='cnc'&&previous.channels.length){previous.checkedAt=Date.now();return {key,channels:previous.channels.map(({url,...c})=>c),match:previous.match,complete:true};}
 const record={fixture,channels:chosen,match:prepared.match,playbackProvider:'cnc',checkedAt:Date.now(),preparedDay:day()};
 database.matches[key]=record;void save().catch(()=>{});
 return {key,channels:chosen.map(({url,...channel})=>channel),match:record.match,complete:true,waitingForEvent:!chosen.length&&fixture.start>Date.now()};
}
const resolveSelectedFlixnest=createFlixnestResolver({dataRoot});
const resolveSelectedEasyplay=createEasyplayResolver();
const resolveSelectedPengu=createPenguResolver();
const sourceExpiry=url=>penguExpiry(url)||flixTokenExpiry(url);
async function resolveSource(stableUrl,reference){
 if(process.env.PLAYBACK_PROVIDER==='pengu')return resolveSelectedPengu(stableUrl,reference);
 if(process.env.PLAYBACK_PROVIDER==='easyplay')return resolveSelectedEasyplay(stableUrl);
 if(await configuredCncManifest()){if(cncMediaUrl(stableUrl))return stableUrl;throw Error('Channel source changed; refresh the match');}
 if(!flixChannelUrl(stableUrl))throw Error('Channel source changed; refresh the match');
 return resolveSelectedFlixnest(stableUrl);
}

const relaySources=new Map();
async function issueRelaySession(url,expiresAt){
 const expiry=sourceExpiry(url);if(expiry)expiresAt=Math.min(expiresAt||Infinity,expiry);
 const remote=playbackRelay();
 const key=remote?.apiKey||await sessionApiKey();
 const r=await fetch(`${remote?.origin||relayInternalOrigin}/api/sessions`,{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify({url,validate:false,...(expiresAt?{expiresAt}:{})}),signal:AbortSignal.timeout(15000),redirect:'error'});
 if(!r.ok)throw Error('Relay unavailable');const ticket=await r.json();
 if(!/^\/hls\/[\w-]+\/index\.m3u8$/.test(ticket.path||'')||!(ticket.expiresAt>Date.now()))throw Error('Invalid relay session');
 return ticket;
}
const sharedVideo=()=>!managed||process.env.SCOREZONE_VIDEO_MODE!=='edge';
const selectedReferences=new Map();
async function createSession(url,reference){
 if(process.env.PLAYBACK_PROVIDER==='pengu'){selectedReferences.set(reference.id,reference.url);while(selectedReferences.size>1000)selectedReferences.delete(selectedReferences.keys().next().value);}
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
 await ensureLocalRestream();
 const response=await fetch(`${restreamInternalOrigin}/api/sessions`,{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify({channelId:reference.id,relayUrl:`${relayInternalOrigin}${s.path}`,relayExpiresAt:s.expiresAt,expiresAt:s.expiresAt,sourceUrl:url}),signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw Error('Restream unavailable');const restream=await response.json();
 if(!/^\/restream\/[\w.-]+\/index\.m3u8$/.test(restream.path||''))throw Error('Invalid restream reply');
 return {url:`${publicOrigin}${restream.path}`,expiresAt:restream.expiresAt};
}
const resolvePlayback=createPlaybackResolver({resolveSource,createSession});
export function invalidateDailyPlayback(channelId,sourceUrl){
 if(process.env.PLAYBACK_PROVIDER!=='pengu')return;
 const reference=selectedReferences.get(channelId);if(reference)resolveSelectedPengu.invalidate(reference,sourceUrl);
 resolvePlayback.invalidate(channelId);
}
export async function playDailyChannel(matchKey,channelId,access=null){
 await load();const record=database.matches[matchKey];
 const reference=record&&(await configuredChannels(record.fixture,record.channels||[])).find(c=>c.id===channelId);
 if(!reference || excludedCodec(reference))throw Error('Unknown channel');
 if(streamTier(reference).locked && (!access?.premium || access.expiresAt<=Date.now())){const error=Error('Premium required');error.status=403;throw error;}
 let session=await resolvePlayback(reference);
 if(streamTier(reference).locked && managed&&!sharedVideo()){
  const source=relaySources.get(reference.id);if(!source)throw Error('Select channel again');
  const ticket=await issueRelaySession(source,access.expiresAt);
  session={url:`${playbackRelay()?.origin||publicOrigin}${ticket.path}`,expiresAt:ticket.expiresAt};
 }else if(streamTier(reference).locked){
  const key=await sessionApiKey();
  const r=await fetch(`${restreamInternalOrigin}/api/sessions`,{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify({channelId:reference.id,expiresAt:Math.min(access.expiresAt,session.expiresAt)}),signal:AbortSignal.timeout(10000)});
  if(!r.ok)throw Error('Restream unavailable');const ticket=await r.json();
  session={url:`${publicOrigin}${ticket.path}`,expiresAt:ticket.expiresAt};
 }
 return {...session,id:reference.id,name:reference.name,locked:streamTier(reference).locked};
}
export function startDailyPreparation(){
 void prepareDailyChannels().catch(()=>{});
 timer=setInterval(()=>{void prepareDailyChannels().catch(()=>{});},5*60000);timer.unref();
 return ()=>clearInterval(timer);
}


