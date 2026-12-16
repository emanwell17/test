import {SITE_ORIGINS,siteRequestAllowed} from './scripts/site-access.mjs';
import http from 'node:http';
import {createHmac} from 'node:crypto';
import {loadMatchFeedScreen} from './scripts/match-feed-screen.mjs';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
process.env.SCOREZONE_MANAGED_BACKEND='true';
process.env.SCOREZONE_CNC_ONLY='true';
process.env.PLAYBACK_PROVIDER='cnc';
process.env.SCOREZONE_PUBLIC_ORIGIN=process.env.SCOREZONE_PUBLIC_ORIGIN||'https://testscore.pxxl.pro';
const {prepareDataDirectory}=await import('./scripts/data-directory.mjs');
const storage=await prepareDataDirectory({preferred:process.env.SCOREZONE_DATA_DIR});
process.env.SCOREZONE_DATA_DIR=storage.path;
if(storage.fallback)console.warn('Configured data directory unavailable; using writable temporary storage. Daily scans rebuild after restart.');
if(!process.env.FFMPEG_PATH){
 try{process.env.FFMPEG_PATH=(await import('ffmpeg-static')).default;}catch{process.env.FFMPEG_PATH='ffmpeg';}
}
const ffmpeg=spawnSync(process.env.FFMPEG_PATH,['-version'],{windowsHide:true,stdio:'ignore'}).status===0;
if(!ffmpeg)throw Error('FFmpeg is required for shared restreaming');
const {relayPort,restreamPort,publicOrigin,localFrontendOrigin,configuredCncManifest}=await import('./scripts/runtime-config.mjs');
if(!await configuredCncManifest())throw Error('Set CNC_MANIFEST_URL to run Scorezone');
const [{createRelay,createCncProxyAllocator,downloadCncProxyList,readCncProxyEntries,loadCncProxyPool,fetchMedia},{startRestreamServer},{startDailyPreparation,listDailyChannels,playDailyChannel,discoveryHealth,invalidateDailyPlayback,listCncTvChannels,playCncTvChannel},{localPremiumAccess},{catalogApi}]=await Promise.all([
 import('./relay.mjs'),import('./scripts/local-restream.mjs'),import('./scripts/daily-channels.mjs'),import('./scripts/local-premium-access.mjs'),import('./scripts/catalog-api.mjs'),
]);
let adminOrigin='';
if(process.env.ADMIN_ORIGIN){
 const configured=new URL(process.env.ADMIN_ORIGIN);
 if(configured.protocol!=='https:'||configured.username||configured.password||configured.pathname!=='/'||configured.search||configured.hash)throw Error('ADMIN_ORIGIN must be an HTTPS origin');
 adminOrigin=configured.origin;
}
const origins=new Set([...SITE_ORIGINS,...(adminOrigin?[adminOrigin]:[])]);
const proxyFile=process.env.SCOREZONE_CNC_PROXY_FILE;
const proxyDownloadUrl=process.env.SCOREZONE_CNC_PROXY_DOWNLOAD_URL;
const proxyList=proxyDownloadUrl?await downloadCncProxyList(proxyDownloadUrl):process.env.SCOREZONE_CNC_PROXY_LIST;
const proxyIps=readCncProxyEntries(proxyFile,proxyList).map(({host})=>host);
const cncProxies=loadCncProxyPool(proxyFile,proxyList);
const allocateCncProxy=cncProxies.length?createCncProxyAllocator(cncProxies.length):undefined;
const screenFeeds=await loadMatchFeedScreen({dataRoot:storage.path,fetchMedia,cncProxies,allocateCncProxy});
const relay=createRelay({prefetchSegments:false,secret:process.env.RELAY_SECRET,apiKey:process.env.SESSION_API_KEY,allowedOrigins:[...origins],ttlSeconds:600,cacheBytes:64*1024*1024,segmentGraceMs:30000,cncProxies,allocateCncProxy,localTestMedia:Boolean(allocateCncProxy),onMediaFailure:screenFeeds.markUnavailable});
const proxyRelay=proxyIps.length?createRelay({
 secret:createHmac('sha256',process.env.RELAY_SECRET).update('scorezone-admin-cnc-playback').digest('hex'),
 apiKey:process.env.SESSION_API_KEY,allowedOrigins:[...origins],ttlSeconds:3600,
 cacheBytes:0,prefetchSegments:false,localTestMedia:true,mediaPrefix:'/proxy-hls',cncProxies,allocateCncProxy,
}):null;
const cncProxyPicker={ips:proxyIps,async create(url){
 const {path,expiresAt}=await proxyRelay.createSession({url,validate:false});
 return {url:new URL(path,publicOrigin).href,expiresAt};
}};
const internal=http.createServer((req,res)=>{relay(req,res).catch(()=>{if(!res.headersSent)res.writeHead(502);res.end('Relay unavailable');});});
await new Promise((resolve,reject)=>{internal.once('error',reject);internal.listen(relayPort,'127.0.0.1',resolve);});
await startRestreamServer({onInputFailure:invalidateDailyPlayback});
const stopPreparation=startDailyPreparation({screenFeeds});
const {adminApi}=await import('./scripts/admin-api.mjs');
const {adminSettings,fixtureDisabled}=await import('./scripts/admin-store.mjs');
const {createPlayzEvents}=await import('./scripts/playz-events.mjs');
const playz=createPlayzEvents({manifest:()=>process.env.PLAYZ_MANIFEST_URL||process.env.CNC_MANIFEST_URL});
const {adminPlaylist,adminEventChannels}=await import('./scripts/daily-channels.mjs');
const send=(res,status,data,cors={})=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store',...cors});res.end(JSON.stringify(data));};
const publicServer=http.createServer(async(req,res)=>{
 const origin=req.headers.origin;const cors=origins.has(origin)?{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'Content-Type, Authorization, X-Device-ID, Range','Access-Control-Allow-Methods':'GET, HEAD, POST, OPTIONS',Vary:'Origin'}:{};
 const url=new URL(req.url,'http://backend.internal');
 if(proxyRelay&&url.pathname.startsWith('/proxy-hls/')&&['GET','HEAD'].includes(req.method)){
  await proxyRelay(req,res);return;
 }
 if(!siteRequestAllowed(req.method,url.pathname,req.headers,adminOrigin)){send(res,403,{error:'Site access required'});return;}
 if(req.method==='OPTIONS'){res.writeHead(204,cors);res.end();return;}
 try{
  if(localFrontendOrigin&&url.pathname==='/api/admin/site/cnc-proxy-activity'&&req.method==='GET'){
   const streams=allocateCncProxy?.activeStreams()||[];
   send(res,200,{streams:streams.map(({stream,index})=>({streamId:new URL(stream).pathname.split('/').at(-1)?.split('.')[0],ip:proxyIps[index]}))},cors);return;
  }
  if(url.pathname==='/api/site-settings'||url.pathname.startsWith('/api/admin/site/')){
   let body='';if(req.method==='POST')for await(const chunk of req){body+=chunk;if(body.length>16000)throw Error('Request too large');}
   const response=await adminApi(new Request(url,{method:req.method,headers:req.headers,...(req.method==='POST'?{body}:{})}),{playlist:adminPlaylist,listChannels:fixture=>listDailyChannels(fixture,{includeUnreleased:true,screenFeeds}),listPublicChannels:fixture=>listDailyChannels(fixture,{screenFeeds}),eventChannels:adminEventChannels,cncProxyPicker,feedMetrics:relay.feedMetrics});
   send(res,response.status,await response.json(),cors);return;
  }
  if(url.pathname==='/healthz'){
   let video;try{const health=await fetch(`http://127.0.0.1:${restreamPort}/healthz`,{signal:AbortSignal.timeout(1500)});video=await health.json();}catch{video={ok:false,reason:'restream-unreachable'};}
   let relayHealth;try{relayHealth=await(await fetch(`http://127.0.0.1:${relayPort}/healthz`,{signal:AbortSignal.timeout(1500)})).json();}catch{relayHealth={ok:false};}
   send(res,200,{ok:true,relay:relayHealth,version:'playback-v29-dlhd-bitrate',discovery:discoveryHealth(),memoryMB:Math.round(process.memoryUsage().rss/1048576),uptimeSeconds:Math.round(process.uptime()),video,videoMode:'pxxl-rolling-cache',playbackProvider:process.env.PLAYBACK_PROVIDER==='stremverse'&&process.env.STREMVERSE_MANIFEST_URL?'stremverse':process.env.PLAYBACK_PROVIDER==='pengu'&&process.env.PENGU_MANIFEST_URL?'pengu':['cnc','easyplay'].includes(process.env.PLAYBACK_PROVIDER)&&process.env.CNC_MANIFEST_URL?process.env.PLAYBACK_PROVIDER:'flixnest',adminConfigured:Boolean(process.env.ADMIN_TOKEN),ffmpeg:true,configured:Boolean(process.env.IPTV_PLAYLIST_URL),features:['livescore','addon-fallback','daily-channels','xmltv-guide','supplemental-playlist','shared-restream','rolling-segment-cache','feed-cache-metrics','feed-cache-hit-rate','admin-public-lineup','daily-prepared-lineups','prepared-lineup-edit-refresh','reset-match-lineup','named-feed-metrics','lowest-english-bitrate','language-lineup','admin-extra-streams','scorezone-only-origin','4k-premium','hevc-filter','site-admin']},cors);return;}
  if(url.pathname.startsWith('/restream/')){
   if(!['GET','HEAD'].includes(req.method)){send(res,405,{error:'Method not allowed'},cors);return;}
   const upstream=http.request({hostname:'127.0.0.1',port:restreamPort,path:req.url,method:req.method,headers:{...(origin?{Origin:origin}:{}),...(req.headers.range?{Range:req.headers.range}:{})}},response=>{res.writeHead(response.statusCode,response.headers);response.pipe(res);});
   upstream.on('error',()=>{if(!res.headersSent)send(res,502,{error:'Restream unavailable'},cors);else res.destroy();});res.on('close',()=>upstream.destroy());upstream.end();return;
  }
  if(url.pathname==='/api/matches/channels'&&req.method==='GET'){
   const fixture=Object.fromEntries(url.searchParams);
   const allowedSports=new Set(['football','basketball','american-football','hockey','baseball','motor-sports','fight','tennis','rugby','golf','billiards','afl','darts','cricket','other']);
   if(!fixture.home||fixture.home.length>200||typeof fixture.away!=='string'||fixture.away.length>200||!allowedSports.has(fixture.sport)||!/^\d{13}$/.test(fixture.start||'')||String(fixture.eventId||'').length>250){send(res,400,{error:'Invalid fixture'},cors);return;}
   if(fixtureDisabled(fixture,await adminSettings())){send(res,200,{channels:[],complete:true},cors);return;}
   let timer;
   const fallback=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),6000);});
   const lineup=await Promise.race([playz.lineup(fixture).catch(()=>null),fallback]).finally(()=>clearTimeout(timer));
   send(res,200,lineup??await listDailyChannels(fixture,{screenFeeds}),cors);return;
  }
  if(url.pathname==='/api/matches/playback'&&req.method==='POST'){
   let text='';for await(const chunk of req){text+=chunk;if(text.length>2048)throw Error('Request too large');}
   const {matchKey,channelId}=JSON.parse(text);
   if(!/^[a-f0-9]{24}$/.test(matchKey||'')||!/^[a-f0-9]{24}$/.test(channelId||'')){send(res,400,{error:'Invalid channel'},cors);return;}
   if(matchKey!==channelId){
   send(res,200,await playDailyChannel(matchKey,channelId,await localPremiumAccess(req.headers),{screenFeeds}),cors);return;
   }
   const settings=await adminSettings();
   const playback=await playz.play(matchKey,channelId,options=>relay.createSession(options),event=>!fixtureDisabled(event,settings));
   if(!playback){send(res,404,{error:'Stream is not available yet'},cors);return;}
   const {path,...session}=playback;
   send(res,200,{...session,url:new URL(path,publicOrigin).href},cors);return;
  }
  if(url.pathname==='/api/tv/channels'&&req.method==='GET'){
   send(res,200,{channels:await listCncTvChannels()},cors);return;
  }
  const tvPlayback=url.pathname.match(/^\/api\/tv\/channels\/([a-f0-9]{24})\/playback$/);
  if(tvPlayback&&req.method==='POST'){
   send(res,200,await playCncTvChannel(tvPlayback[1]),cors);return;
  }
  if(req.method==='GET'&&/^\/api\/(?:livescore|addon-catalog)\//.test(url.pathname)){
   const result=await catalogApi(url.pathname,url.searchParams);if(result){send(res,result.status,result.data,cors);return;}
  }
  if(url.pathname==='/api/sessions'||url.pathname.startsWith('/hls/')){await relay(req,res);return;}
  if(url.pathname==='/'&&req.method==='GET'){res.writeHead(200,{'Content-Type':'text/plain','Cache-Control':'no-store'});res.end('ScoreZone catalog and shared restream backend');return;}
  send(res,404,{error:'Not found'},cors);
 }catch(error){
  if(error.status===425){send(res,425,{error:error.message,playbackAvailableAt:error.playbackAvailableAt},cors);return;}
  if(error.status===410){send(res,410,{error:error.message,eventEnded:true},cors);return;}
  send(res,error.status===403?403:error.status===404?404:502,{error:error.status===403?'Premium required':error.status===404?'Channel unavailable':'Service temporarily unavailable'},cors);
 }
});
publicServer.requestTimeout=90000;publicServer.headersTimeout=15000;
publicServer.listen(Number(process.env.PORT||3000),localFrontendOrigin?'127.0.0.1':'0.0.0.0',()=>console.log('ScoreZone production backend ready'));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{stopPreparation();internal.close();publicServer.close();});











