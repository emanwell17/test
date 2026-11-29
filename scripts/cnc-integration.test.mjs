import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
test('site uses Flix Events for names but only CNC URLs for selected playback',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'scorezone-cnc-site-'));
 process.env.SCOREZONE_DATA_DIR=directory;process.env.SCOREZONE_MANAGED_BACKEND='true';
 process.env.CNC_MANIFEST_URL='https://cncverse.dpdns.org/u/'+('a'.repeat(32))+'/manifest.json';
 process.env.IPTV_PLAYLIST_URL='https://live.flixnest.app/u/fixture.strong/live/playlist.m3u8';
 process.env.SESSION_API_KEY='isolated-test-key';delete process.env.PLAYBACK_RELAY_ORIGIN;
 const original=globalThis.fetch,calls=[];
 const channel=(id,name)=>({id:'cnc:'+Buffer.from('ClownIPTV::'+JSON.stringify({name,url:`https://sxcce.dpdns.org/live/${id}.m3u8`})).toString('base64'),name});
 globalThis.fetch=async(url,options)=>{
  calls.push(String(url));
  if(String(url).includes('/catalog/tv/cnc_ClownIPTV_tv/'))return Response.json({metas:[channel(1,'EXYU| ARENA SPORT 1 HD HR'),channel(2,'EXYU| ARENA SPORT 1 HD SR'),channel(3,'UK| SKY SPORTS 4K')]});
  if(String(url).includes('/catalog/tv/essential-live-events/'))return Response.json({metas:[{id:'essential:v2:test',name:'Velez - Independiente'}]});
  if(String(url).includes('/stream/tv/essential'))return Response.json({streams:[{title:'HR: ARENA SPORT 1 HD · LIVE',url:'https://old-video.must-not-open.test/video.m3u8'}]});
  if(String(url).endsWith('/api/sessions')){assert.equal(JSON.parse(options.body).url,'https://sxcce.dpdns.org/live/1.m3u8');return Response.json({path:'/hls/cnc-ticket/index.m3u8',expiresAt:Date.now()+600000});}
  throw Error('Unexpected network request: '+new URL(url).hostname);
 };
 try{
  const {listDailyChannels,playDailyChannel,listTelevisionChannels,playTelevisionChannel}=await import('./daily-channels.mjs');
  const fixture={home:'Velez Sarsfield',away:'Independiente',sport:'football',start:Date.now()};
  const result=await listDailyChannels(fixture);
  assert.equal(result.channels.length,1);assert.equal(result.channels[0].name,'HR: ARENA SPORT 1 HD');assert.equal(result.channels[0].url,undefined);
  const count=calls.length;await listDailyChannels(fixture);assert.equal(calls.length,count);
  const played=await playDailyChannel(result.key,result.channels[0].id);assert(played.url.includes('/hls/cnc-ticket/'));
  const tv=await listTelevisionChannels();assert.equal(tv.channels.length,3);assert(tv.channels.every(c=>!c.url));
  const locked=tv.channels.find(c=>c.locked);assert(locked);await assert.rejects(playTelevisionChannel(locked.id,null),error=>error.status===403);
  const before=calls.length;await playTelevisionChannel(result.channels[0].id,null);assert.equal(calls.length,before,'TV reuses the selected channel session');
  assert(!calls.some(url=>url.includes('must-not-open')||url.startsWith('https://sxcce.dpdns.org')));
 }finally{globalThis.fetch=original;await rm(directory,{recursive:true,force:true});}
});
