import {rebelMediaUrl} from './rebel-source.mjs';
import {fetchMedia} from '../relay.mjs';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {cncMediaUrl} from './cnc-source.mjs';
import {easyplayMediaUrl} from './easyplay-source.mjs';
import {penguMediaUrl} from './pengu-source.mjs';
import {stremverseMediaUrl} from './stremverse-source.mjs';
import {dataRoot,managed,relayInternalOrigin,restreamInternalOrigin,restreamPort} from './runtime-config.mjs';
import {tmpdir} from 'node:os';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {createHmac,timingSafeEqual} from 'node:crypto';
import {mkdir,readFile,readdir,unlink,writeFile,stat} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join,resolve} from 'node:path';
const restreamSource=value=>{if(rebelMediaUrl(value)||stremverseMediaUrl(value,true)||penguMediaUrl(value)||easyplayMediaUrl(value)||cncMediaUrl(value))return value;try{const u=new URL(value);return u.origin==='https://vps-65a08dc7.vps.ovh.ca'&&!u.username&&!u.password&&!u.hash&&/^\/(svt|trtv|d4k|dino|cloud)\/hls\/\d+\.m3u8$/.test(u.pathname)?u.href:null;}catch{return null;}};
const ORIGINS=new Set(['https://scorezonetv.live','https://www.scorezonetv.live','https://scorezone.cv','https://scorezonetv.cv','http://192.168.0.164:5173','http://localhost:5173','http://127.0.0.1:5173','http://192.168.0.164:5174','http://localhost:5174','http://127.0.0.1:5174']);
export async function pruneCompletedSegments(dir,{now=Date.now(),maxAgeMs=120000,maxBytes=64*1024*1024,preservePlaylist=false}={}){
 const advertised=new Set();
 if(preservePlaylist){const playlist=await readFile(join(dir,'index.m3u8'),'utf8').catch(()=>'');for(const line of playlist.split(/\r?\n/))if(/^seg_\d+_\d+\.ts$/.test(line.trim()))advertised.add(line.trim());}
 const files=[];
 for(const name of await readdir(dir).catch(()=>[]))if(/^seg_\d+_\d+\.ts$/.test(name)){
  const details=await stat(join(dir,name)).catch(()=>null);if(details?.isFile())files.push({name,size:details.size,time:details.mtimeMs});
 }
 let bytes=0;for(const file of files.sort((a,b)=>Number(advertised.has(b.name))-Number(advertised.has(a.name))||b.time-a.time)){
  if(!advertised.has(file.name)&&(now-file.time>maxAgeMs||bytes+file.size>maxBytes))await unlink(join(dir,file.name)).catch(()=>{});else bytes+=file.size;
 }
}
export function createFeedManager({start,now=Date.now,idleMs=60000,maxFeeds=8}){
 const feeds=new Map();
 return {
  async get(id,config){
   let feed=feeds.get(id);
   if(feed?.stopped){feeds.delete(id);feed=null;}
   if(!feed){if(feeds.size>=maxFeeds)throw Error('Restream capacity reached');feed={id,lastSeen:now(),stopped:false};feeds.set(id,feed);feed.ready=Promise.resolve().then(()=>start(id,config,feed)).then(control=>{feed.control=control;if(feed.stopped)control.stop();return feed;}).catch(error=>{feeds.delete(id);throw error;});}
   feed.lastSeen=now();return feed.ready;
  },
  touch(id){const f=feeds.get(id);if(f)f.lastSeen=now();},
  sweep(){for(const [id,feed]of feeds)if(now()-feed.lastSeen>idleMs){feed.stopped=true;feed.control?.stop();feeds.delete(id);}},
  stop(){for(const feed of feeds.values())feed.control?.stop();feeds.clear();},
  count(){return feeds.size;},
  has(id){return Boolean(feeds.get(id)&&!feeds.get(id).stopped);},
 };
}
// A streaming response cannot be replaced with a JSON/text error after headers.
export function sendRestreamResponse(res,status,body,headers={}){
 if(res.destroyed||res.writableEnded)return;
 if(res.headersSent){res.destroy();return;}
 res.writeHead(status,{'Cache-Control':'no-store',...headers});res.end(body);
}
export async function streamRestreamInput(res,url,{fetcher=fetchMedia}={}){
 const controller=new AbortController();const close=()=>controller.abort();
 res.once('close',close);
 try{
  const upstream=await fetcher(url,0,{signal:controller.signal,stream:true});
  if(res.destroyed||controller.signal.aborted){await upstream.body?.cancel();return;}
  if(!upstream.ok){await upstream.body?.cancel();return sendRestreamResponse(res,502,'Channel unavailable');}
  res.writeHead(200,{'Content-Type':'video/mp2t','Cache-Control':'no-store'});
  await pipeline(Readable.fromWeb(upstream.body),res);
 }catch(error){
  if(!controller.signal.aborted&&!res.destroyed)throw error;
 }finally{controller.abort();res.removeListener('close',close);}
}
export async function startRestreamServer({onInputFailure=()=>{}}={}){
 const secret=process.env.RELAY_SECRET,apiKey=process.env.SESSION_API_KEY;
 if(!secret||!apiKey)throw Error('Restream credentials missing');
 const root=managed?join(tmpdir(),'scorezone-restream'):join(dataRoot,'restream');await mkdir(root,{recursive:true});
 const cooldowns=new Map();let providerCooldownUntil=0;
 const configs=new Map();let lastFeedFailure=null,lastProcessFailure=null,lastInputFailure=null;
 const failure=(reason,extra={})=>{lastFeedFailure={reason,at:new Date().toISOString(),...extra};};
 try{
  const stored=JSON.parse(await readFile(join(root,'inputs.json'),'utf8'));
  for(const [id,config]of Object.entries(stored)){
   if(rebelMediaUrl(config.sourceUrl)&&/^[a-f0-9]{24}$/.test(id)){configs.set(id,{sourceUrl:config.sourceUrl});continue;}
   const u=new URL(config.relayUrl);
   if(/^[a-f0-9]{24}$/.test(id)&&u.origin===relayInternalOrigin&&/^\/hls\/[\w-]+\/index\.m3u8$/.test(u.pathname)&&!u.search&&!u.hash&&!u.username&&!u.password)configs.set(id,{relayUrl:u.href,...(restreamSource(config.sourceUrl)?{sourceUrl:config.sourceUrl,relayExpiresAt:Number(config.relayExpiresAt)||0}:{})});
  }
 }catch{}
 let persist=Promise.resolve();
 const saveInputs=()=>{persist=persist.catch(()=>{}).then(()=>writeFile(join(root,'inputs.json'),JSON.stringify(Object.fromEntries(configs))));return persist;};
 const equal=(a,b)=>{const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
 const sign=value=>createHmac('sha256',secret).update('restream:'+value).digest('base64url');
 const issue=(id,expiresAt)=>{const body=Buffer.from(JSON.stringify({id,expiresAt})).toString('base64url');return body+'.'+sign(body);};
 const verify=token=>{try{const [body,sig]=token.split('.');if(!equal(sig||'',sign(body)))return null;const d=JSON.parse(Buffer.from(body,'base64url'));return /^[a-f0-9]{24}$/.test(d.id)&&d.expiresAt>Date.now()?d:null;}catch{return null;}};
 const send=sendRestreamResponse;
 const maxFeeds=Math.max(1,Math.min(64,Number(process.env.RESTREAM_MAX_FEEDS)||24));
 const manager=createFeedManager({maxFeeds,idleMs:30000,start:async(id,config,feed)=>{
  const dir=join(root,id);await mkdir(dir,{recursive:true});
  // Delete individual files only inside this channel's generated directory.
  if(!resolve(dir).startsWith(resolve(root)+ '\\')&&!resolve(dir).startsWith(resolve(root)+'/'))throw Error('Invalid output path');
  // A browser can still be fetching a completed segment advertised by the old
  // generation. Retain a bounded grace window rather than deleting it on restart.
  await pruneCompletedSegments(dir);
  for(const file of await readdir(dir))if(file==='index.m3u8'||/^(?:index\.m3u8|seg_\d+_\d+\.ts)\.tmp$/.test(file))await unlink(join(dir,file)).catch(()=>{});
  const generation=Date.now();
  const args=['-hide_banner','-loglevel','error','-nostdin','-protocol_whitelist','http,https,tcp,tls,crypto','-rw_timeout','65000000','-fflags','+genpts','-analyzeduration','1000000','-probesize','1000000','-i',`${restreamInternalOrigin}/input/${id}/index.m3u8`,'-map','0:v:0','-map','0:a:0?','-c:v','copy','-c:a','aac','-profile:a','aac_low','-b:a','128k','-ac','2','-ar','48000','-f','hls','-hls_time','4','-hls_start_number_source','epoch','-hls_list_size','6','-hls_flags','omit_endlist+temp_file+discont_start','-hls_segment_filename',join(dir,`seg_${generation}_%06d.ts`),join(dir,'index.m3u8')];
  const child=spawn(process.env.FFMPEG_PATH||'ffmpeg',args,{windowsHide:true,stdio:['ignore','ignore','pipe']});
  // Do not expose FFmpeg diagnostics: they can contain signed upstream URLs.
  let lastError='';child.stderr.on('data',chunk=>{lastError=(lastError+chunk).slice(-2048);void writeFile(join(dir,'status.log'),lastError.replace(/https?:\/\/\S+/g,'[url]').replace(/\/hls\/[\w-]+/g,'/hls/[redacted]')).catch(()=>{});});
  child.on('error',error=>{feed.stopped=true;failure('ffmpeg-start',{code:error.code||'unknown'});});
  child.on('exit',(code,signal)=>{
   const expected=feed.stopped;feed.stopped=true;
   if(!expected){const reason=/403|forbidden/i.test(lastError)?'upstream-forbidden':/404|not found/i.test(lastError)?'upstream-not-found':/timed? out|timeout/i.test(lastError)?'upstream-timeout':/invalid data|invalid input/i.test(lastError)?'invalid-input':/connection refused|connection reset|http error|server returned/i.test(lastError)?'upstream-connection':'ffmpeg-exit';lastProcessFailure={reason,code,signal:signal||null,at:new Date().toISOString(),tags:[['input-open',/Error opening input|Error when loading first segment/i],['no-video',/matches no streams|does not contain any stream/i],['memory',/Cannot allocate memory|out of memory/i],['disk-full',/No space left/i],['protocol',/not on whitelist|Protocol not found/i],['http-502',/502 Bad Gateway|HTTP error 502/i],['http-403',/403 Forbidden|HTTP error 403/i],['http-401',/401 Unauthorized|HTTP error 401/i],['codec',/unsupported codec|codec not currently supported/i],['invalid-input',/Invalid data/i]].filter(([,pattern])=>pattern.test(lastError)).map(([tag])=>tag)};failure(reason,{code,signal:signal||null});}
  });
  feed.dir=dir;feed.child=child;
  return {stop:()=>{child.kill();}};
 }});
 const server=http.createServer(async(req,res)=>{
  const origin=req.headers.origin;const cors=ORIGINS.has(origin)?{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'Content-Type, Authorization, Range','Access-Control-Allow-Methods':'GET, HEAD, POST, OPTIONS',Vary:'Origin'}:{};
  if(origin&&!ORIGINS.has(origin))return send(res,403,'Origin not allowed');
  if(req.method==='OPTIONS')return send(res,204,'',cors);
  const u=new URL(req.url,'http://restream.local');
  try{
   if(u.pathname==='/healthz')return send(res,200,JSON.stringify({ok:true,activeFeeds:manager.count(),feedCapacity:maxFeeds,lastFeedFailure,lastProcessFailure,lastInputFailure,providerCooldownSeconds:Math.max(0,Math.ceil((providerCooldownUntil-Date.now())/1000))}),{...cors,'Content-Type':'application/json'});
   if(u.pathname==='/api/sessions'&&req.method==='POST'){
    if(!equal(String(req.headers.authorization||'').replace(/^Bearer\s+/i,''),apiKey))return send(res,401,'Unauthorized',cors);
    let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>8192)throw Error('Request too large');}
    const data=JSON.parse(raw);
    if(!/^[a-f0-9]{24}$/.test(data.channelId||''))throw Error('Invalid channel');
    if(rebelMediaUrl(data.sourceUrl)){configs.set(data.channelId,{sourceUrl:data.sourceUrl});await saveInputs();}
    else if(data.relayUrl){
     const url=new URL(data.relayUrl);
     if(url.origin!==relayInternalOrigin||!/^\/hls\/[\w-]+\/index\.m3u8$/.test(url.pathname)||url.search||url.hash||url.username||url.password)throw Error('Invalid source');
     if(data.sourceUrl&&!restreamSource(data.sourceUrl))throw Error('Invalid source');
     configs.set(data.channelId,{relayUrl:url.href,...(data.sourceUrl?{sourceUrl:data.sourceUrl,relayExpiresAt:Number(data.relayExpiresAt)||0}:{})});await saveInputs();
    }else if(!configs.has(data.channelId))throw Error('Unknown channel');
    const expiresAt=Math.min(Date.now()+600000,Number(data.expiresAt)||Infinity);
    if(expiresAt<=Date.now())return send(res,403,'Access expired',cors);
    const token=issue(data.channelId,expiresAt);
    return send(res,200,JSON.stringify({path:`/restream/${token}/index.m3u8`,expiresAt}),{...cors,'Content-Type':'application/json'});
   }
   const input=u.pathname.match(/^\/input\/([a-f0-9]{24})\/index\.m3u8$/);
   if(input){
    if(origin||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress))return send(res,403,'Internal input only');
    const config=configs.get(input[1]);if(!config)return send(res,404,'Unavailable');
    if(rebelMediaUrl(config.sourceUrl)){
     await streamRestreamInput(res,config.sourceUrl);return;
    }
    if((cooldowns.get(input[1])||0)>Date.now())return send(res,503,'Provider cooling down',{'Retry-After':'60'});
    // Refresh internal authorization without opening a second video feed.
    if(config.sourceUrl&&!(config.relayExpiresAt>Date.now()+30000)){
     const response=await fetch(`${relayInternalOrigin}/api/sessions`,{method:'POST',headers:{Authorization:`Bearer ${apiKey}`,'Content-Type':'application/json'},body:JSON.stringify({url:config.sourceUrl,validate:false}),signal:AbortSignal.timeout(10000)});
     if(!response.ok)throw Error('Input authorization unavailable');const ticket=await response.json();
     if(!/^\/hls\/[\w-]+\/index\.m3u8$/.test(ticket.path||'')||!(ticket.expiresAt>Date.now()))throw Error('Invalid input authorization');
     config.relayUrl=relayInternalOrigin+ticket.path;config.relayExpiresAt=ticket.expiresAt;
    }
    const upstream=await fetch(config.relayUrl,{signal:AbortSignal.timeout(65000)});if(!upstream.ok){
     const detail=await upstream.text();
     const reason=/Relay is busy/i.test(detail)?'relay-busy':/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(detail)?'dns':/certificate|CERT_|SSL|TLS/i.test(detail)?'tls':/blocked/i.test(detail)?'blocked-target':/timed out|timeout/i.test(detail)?'timeout':/Upstream returned HTTP (\d+)/i.test(detail)?detail.match(/Upstream returned HTTP (\d+)/i)[0]:'relay-input-error';
     if(upstream.status===429){providerCooldownUntil=Date.now()+60000;cooldowns.set(input[1],providerCooldownUntil);}
     lastInputFailure={channelId:input[1],status:upstream.status,reason,at:new Date().toISOString()};if(reason.startsWith('Upstream returned HTTP'))onInputFailure(input[1],config.sourceUrl);throw Error('Input unavailable');
    }
    const body=await upstream.text();if(!body.startsWith('#EXTM3U'))throw Error('Invalid input playlist');
    const absolute=value=>{const url=new URL(value,config.relayUrl);if(url.origin!==relayInternalOrigin||!/^\/hls\/[\w-]+\/(?:index\.m3u8|media\.ts)$/.test(url.pathname))throw Error('Invalid input asset');return url.href;};
    const rewritten=body.split(/\r?\n/).map(line=>!line?line:line.startsWith('#')?line.replace(/URI="([^"]+)"/g,(_,v)=>`URI="${absolute(v)}"`):absolute(line)).join('\n');
    return send(res,200,rewritten,{'Content-Type':'application/vnd.apple.mpegurl'});
   }
   const media=u.pathname.match(/^\/restream\/([\w.-]+)\/(index\.m3u8|seg_\d+_\d+\.ts)$/);
   const access=media&&verify(media[1]);if(!access)return send(res,401,'Playback expired',cors);
   if(!['GET','HEAD'].includes(req.method))return send(res,405,'Method not allowed',cors);
   const config=configs.get(access.id);if(!config)return send(res,404,'Select channel again',cors);
   const waitUntil=cooldowns.get(access.id)||0;
   if(waitUntil>Date.now())return send(res,503,'Provider cooling down',{...cors,'Retry-After':String(Math.ceil((waitUntil-Date.now())/1000))});
   // Only playlist requests may start/restart an ingest. Old segment requests
   // must never replace a feed or destroy files needed by another viewer.
   const playlist=media[2]==='index.m3u8';
   const feed=playlist?await manager.get(access.id,config):{dir:join(root,access.id),stopped:false};
   let bytes;
   for(let attempt=0;attempt<(media[2]==='index.m3u8'?80:1);attempt++){
    try{bytes=await readFile(join(feed.dir,media[2]));if(bytes.length)break;}catch{}
    if(feed.stopped)throw Error('Input stopped');await new Promise(resolve=>setTimeout(resolve,500));
   }
   if(!bytes?.length) return send(res,playlist?503:410,playlist?'Feed preparing':'Segment expired; reload the live playlist',cors);
   manager.touch(access.id);
   const headers={...cors,'Content-Type':media[2]==='index.m3u8'?'application/vnd.apple.mpegurl':'video/mp2t'};
   if(media[2].endsWith('.ts')){
    const range=String(req.headers.range||'').match(/^bytes=(\d+)-(\d*)$/);
    if(range){const start=+range[1],end=Math.min(range[2]?+range[2]:bytes.length-1,bytes.length-1);if(start>end)return send(res,416,'',cors);headers['Content-Range']=`bytes ${start}-${end}/${bytes.length}`;headers['Content-Length']=end-start+1;return send(res,206,req.method==='HEAD'?'':bytes.subarray(start,end+1),headers);}
   }
   headers['Content-Length']=bytes.length;return send(res,200,req.method==='HEAD'?'':bytes,headers);
  }catch(error){failure(/capacity/.test(error.message)?'feed-capacity':/Input stopped/.test(error.message)?'input-stopped':/Input unavailable/.test(error.message)?'input-unavailable':'feed-request-failed');return send(res,/capacity/.test(error.message)?503:502,'Restream temporarily unavailable',{...cors,...(/capacity/.test(error.message)?{'Retry-After':'5'}:{})});}
 });
 const cleanup=setInterval(()=>manager.sweep(),10000);cleanup.unref();
 let pruning=false;
 const segmentCleanup=setInterval(async()=>{
  if(pruning)return;pruning=true;
  try{for(const id of await readdir(root).catch(()=>[]))if(/^[a-f0-9]{24}$/.test(id)&&manager.has(id))await pruneCompletedSegments(join(root,id),{preservePlaylist:true});}
  finally{pruning=false;}
 },10000);segmentCleanup.unref();
 const diskCleanup=setInterval(async()=>{
  for(const id of await readdir(root).catch(()=>[]))if(/^[a-f0-9]{24}$/.test(id)&&!manager.has(id)){
   const dir=join(root,id);await pruneCompletedSegments(dir);
   for(const file of await readdir(dir).catch(()=>[]))if(file==='index.m3u8'||/^(?:index\.m3u8|seg_\d+_\d+\.ts)\.tmp$/.test(file))await unlink(join(dir,file)).catch(()=>{});
  }
 },60000);diskCleanup.unref();
 server.listen(restreamPort,managed?'127.0.0.1':'0.0.0.0',()=>console.log('Local shared restream ready'));
 for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{manager.stop();server.close(()=>process.exit(0));setTimeout(()=>process.exit(0),2000).unref();});
 return server;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await startRestreamServer();


