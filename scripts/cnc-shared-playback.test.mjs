import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
test('retired shared mode stays on the Pxxl HLS proxy and never opens Worker or shared-video sessions',async()=>{
 process.env.PLAYBACK_PROVIDER='cnc';
 const directory=await mkdtemp(join(tmpdir(),'cnc-shared-'));
 Object.assign(process.env,{SCOREZONE_DATA_DIR:directory,SCOREZONE_MANAGED_BACKEND:'true',SCOREZONE_VIDEO_MODE:'shared',CNC_MANIFEST_URL:'https://cncverse.dpdns.org/u/'+('c'.repeat(32))+'/manifest.json',IPTV_PLAYLIST_URL:'https://live.flixnest.app/u/test.strong/live/playlist.m3u8',SESSION_API_KEY:'test-only',PLAYBACK_RELAY_ORIGIN:'https://scorezone-cache-relay-test.scorezone.workers.dev',PLAYBACK_RELAY_API_KEY:'not-used'});
 const original=globalThis.fetch,systemClock=Date.now;let internal=0,shared=0;
 globalThis.fetch=async(value,options)=>{
  const url=String(value);
  if(url.endsWith('/manifest.json')&&url.startsWith('https://flixnest.app/'))return Response.json({catalogs:[{type:'tv',id:'essential-live-events'}]});
  if(url.includes('/catalog/tv/essential-live-events/'))return Response.json({metas:[{id:'essential:test',name:'Test Home vs Test Away'}]});
  if(url.includes('/stream/tv/essential%3Atest.json'))return Response.json({streams:[{title:'UK: TEST CHANNEL HD',url:'https://must-not-open.test/play.m3u8'}]});
  if(url.includes('/catalog/tv/cnc_ClownIPTV_tv/'))return Response.json({metas:[{id:'cnc:'+Buffer.from('ClownIPTV::'+JSON.stringify({name:'UK| TEST CHANNEL HD',url:'https://sxcce.dpdns.org/live/123.m3u8'})).toString('base64')}]});
  if(url==='https://thedaddy.pk/'){
   const date=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',weekday:'long',day:'numeric',month:'short',year:'numeric'}).format(new Date());
   const time=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(new Date().setUTCHours(12,0,0,0)));
   return new Response(`<div class="schedule__dayTitle">${date}</div><div class="schedule__catHeader"><div class="card__meta">All Soccer Events ⚽</div></div><div class="schedule__event"><span data-time="${time}"></span><span class="schedule__eventTitle">⚽ Test Home vs Test Away</span><a href="/watch.php?id=1">UK: TEST CHANNEL HD</a></div>`);
  }
  if(url==='http://127.0.0.1:8791/api/sessions'){internal++;assert.equal(JSON.parse(options.body).url,'https://sxcce.dpdns.org/live/123.m3u8');return Response.json({path:'/hls/internal/index.m3u8',expiresAt:Date.now()+600000});}
  if(url==='http://127.0.0.1:8792/api/sessions'){shared++;assert.equal(JSON.parse(options.body).sourceUrl,'https://sxcce.dpdns.org/live/123.m3u8');return Response.json({path:'/restream/shared.ticket/index.m3u8',expiresAt:Date.now()+600000});}
  throw Error('Unexpected host '+new URL(url).hostname);
 };
 try{
  const {listDailyChannels,playDailyChannel}=await import('./daily-channels.mjs');
  const fixture={home:'Test Home',away:'Test Away',sport:'football',start:new Date().setUTCHours(12,0,0,0)};
  Date.now=()=>fixture.start;
  let result=await listDailyChannels(fixture);
  for(let i=0;i<100&&!result.complete;i++){await new Promise(resolve=>setTimeout(resolve,5));result=await listDailyChannels(fixture);}
  assert.equal(result.channels.length,1);
  const viewers=await Promise.all(Array.from({length:100},()=>playDailyChannel(result.key,result.channels[0].id)));
  assert(viewers.every(reply=>reply.url.startsWith('https://testscore.pxxl.pro/hls/')));
  assert.equal(internal,1);assert.equal(shared,0);
 }finally{globalThis.fetch=original;Date.now=systemClock;await rm(directory,{recursive:true,force:true,maxRetries:3});}
});
