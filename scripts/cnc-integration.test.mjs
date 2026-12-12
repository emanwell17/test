import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
test('site matches DaddyLive broadcasters while preserving manual additions and selected playback',async()=>{
 process.env.PLAYBACK_PROVIDER='cnc';
 const directory=await mkdtemp(join(tmpdir(),'scorezone-cnc-site-'));
 process.env.SCOREZONE_DATA_DIR=directory;process.env.SCOREZONE_MANAGED_BACKEND='true';process.env.SCOREZONE_VIDEO_MODE='edge';
 process.env.CNC_MANIFEST_URL='https://cncverse.dpdns.org/u/'+('a'.repeat(32))+'/manifest.json';
 process.env.IPTV_PLAYLIST_URL='https://live.flixnest.app/u/fixture.strong/live/playlist.m3u8';
 process.env.ADMIN_TOKEN='isolated-admin';process.env.SESSION_API_KEY='isolated-test-key';delete process.env.PLAYBACK_RELAY_ORIGIN;
 const original=globalThis.fetch,systemClock=Date.now,calls=[];
 const channel=(id,name)=>({id:'cnc:'+Buffer.from('ClownIPTV::'+JSON.stringify({name,url:`https://sxcce.dpdns.org/live/${id}.m3u8`})).toString('base64'),name});
 globalThis.fetch=async(url,options)=>{
  calls.push(String(url));
  if(String(url).endsWith('/manifest.json')&&String(url).startsWith('https://flixnest.app/'))return Response.json({catalogs:[{type:'tv',id:'essential-live-events'}]});
  if(String(url).includes('/catalog/tv/essential-live-events/'))return Response.json({metas:[{id:'essential:test',name:'Velez - Independiente'}]});
  if(String(url).includes('/stream/tv/essential%3Atest.json'))return Response.json({streams:Array.from({length:8},(_,i)=>({title:`HR: ARENA SPORT ${i+1} HD`,url:'https://must-not-open.test/play.m3u8'}))});
  if(String(url).includes('/catalog/tv/cnc_ClownIPTV_tv/'))return Response.json({metas:Array.from({length:9},(_,i)=>channel(i+1,`EXYU| ARENA SPORT ${i+1} HD HR`))});
  if(String(url).includes('prod-cdn-public-api.livescore.com')){
   const date=new Date().toISOString().slice(0,10).replaceAll('-','');
   return Response.json({Stages:[{Cnm:'Argentina',CompN:'Primera Division',Events:[{Eid:'test',Esd:date+'120000',Esid:6,T1:[{Nm:'Velez Sarsfield'}],T2:[{Nm:'Independiente'}]}]}]});
  }
  if(String(url)==='https://thedaddy.pk/'){
   const date=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',weekday:'long',day:'numeric',month:'short',year:'numeric'}).format(new Date());
   const time=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(new Date().setUTCHours(12,0,0,0)));
   return new Response(`<div class="schedule__dayTitle">${date}</div><div class="schedule__catHeader"><div class="card__meta">All Soccer Events ⚽</div></div><div class="schedule__event"><span data-time="${time}"></span><span class="schedule__eventTitle">⚽ Velez Sarsfield vs Independiente</span>${Array.from({length:8},(_,i)=>`<a href="/watch.php?id=${i+1}">Arena Sport ${i+1} Croatia</a>`).join('')}</div>`);
  }
  if(String(url).endsWith('/api/sessions')){assert.equal(JSON.parse(options.body).url,'https://sxcce.dpdns.org/live/1.m3u8');return Response.json({path:'/hls/cnc-ticket/index.m3u8',expiresAt:Date.now()+600000});}
  throw Error('Unexpected network request: '+new URL(url).hostname);
 };
 try{
  const {listDailyChannels,playDailyChannel,warmScheduledMatchFeeds,refreshMatchEndings}=await import('./daily-channels.mjs');
  const fixture={home:'Velez Sarsfield',away:'Independiente',sport:'football',start:new Date().setUTCHours(12,0,0,0)};
  Date.now=()=>fixture.start;
  const cold=await listDailyChannels(fixture,{includeUnreleased:true});assert.equal(cold.complete,false);
  let result=cold;
  for(let attempt=0;attempt<100&&!result.complete;attempt++){await new Promise(resolve=>setTimeout(resolve,5));result=await listDailyChannels(fixture,{includeUnreleased:true});}
  assert.equal(result.channels.length,8);assert.equal(result.channels[0].name,'HR: ARENA SPORT 1 HD');assert.equal(result.channels[0].url,undefined);
  const clock=Date.now;
  const opensAt=fixture.start-10*60000;
  const warmed=new Map(),warmCalls=[];
  const screen=(channels,options)=>{warmCalls.push({channels,options});return {channels:[],checking:false};};
  await warmScheduledMatchFeeds(screen,warmed,opensAt-1);
  assert.equal(warmCalls.length,1);
  assert.equal(warmCalls[0].options.daily,true);
  await warmScheduledMatchFeeds(screen,warmed,opensAt-1);
  assert.equal(warmCalls.length,1);
  await warmScheduledMatchFeeds(screen,warmed,opensAt);
  await warmScheduledMatchFeeds(screen,warmed,opensAt+1000);
  assert.equal(warmCalls.length,2);
  assert.equal(warmCalls[0].channels.length,8);
  assert.equal(warmCalls[0].options.startChecks,true);
  await warmScheduledMatchFeeds(screen,warmed,fixture.start-2*60000);
  assert.equal(warmCalls.length,3);
  try{
   Date.now=()=>opensAt-1;
   const waiting=await listDailyChannels(fixture);
   assert.equal(waiting.playbackAvailableAt,opensAt);
   assert.deepEqual(waiting.channels,[]);
   assert.equal((await listDailyChannels(fixture,{includeUnreleased:true})).channels.length,8);
   await assert.rejects(playDailyChannel(result.key,result.channels[0].id),
    error=>error.status===425&&error.playbackAvailableAt===opensAt);
   assert(!calls.some(url=>url.endsWith('/api/sessions')));
   Date.now=()=>opensAt;
   const lineup=(await listDailyChannels(fixture)).channels;
   assert.equal(lineup.length,3);
   assert.deepEqual(lineup.map(channel=>channel.locked),[false,false,true]);
  }finally{Date.now=clock;}
  const count=calls.length;
  const originalNow=Date.now;const later=originalNow()+11*60000;Date.now=()=>later;
  try{await Promise.all(Array.from({length:20},()=>listDailyChannels(fixture)));assert.equal(calls.length,count);}finally{Date.now=originalNow;}
  const {adminApi}=await import('./admin-api.mjs');
  const {adminPlaylist}=await import('./daily-channels.mjs');
  const ninth=(await adminPlaylist()).find(c=>c.name==='HR: ARENA SPORT 9 HD');
  const response=await adminApi(new Request('https://backend.test/api/admin/site/change',{method:'POST',headers:{Authorization:'Bearer isolated-admin','Content-Type':'application/json'},body:JSON.stringify({...fixture,action:'stream',channelId:ninth.id,enabled:true})}),{playlist:adminPlaylist,listChannels:listDailyChannels});
  assert.equal(response.status,200);
  const updated=await listDailyChannels(fixture,{includeUnreleased:true});assert.equal(updated.channels.length,9);assert(updated.channels.some(c=>c.id===ninth.id));
  const publicLineup=await listDailyChannels(fixture);
  assert.equal(publicLineup.channels.at(-1).id,ninth.id);
  await assert.rejects(playDailyChannel(result.key,result.channels[2].id),error=>error.status===403);
  const played=await playDailyChannel(result.key,result.channels[0].id);assert(played.url.includes('/hls/cnc-ticket/'));
  const screenFeeds=channels=>({checking:false,channels:channels.filter(channel=>channel.id!==ninth.id).map((channel,index)=>({...channel,bitrateMbps:index+1}))});
  const screenedLineup=await listDailyChannels(fixture,{screenFeeds});
  assert(!screenedLineup.channels.some(channel=>channel.id===ninth.id));
  await assert.rejects(playDailyChannel(result.key,ninth.id,null,{screenFeeds}),/Unknown channel/);
  try{
   Date.now=()=>opensAt-1;
   const removed=screenedLineup.channels[0].id;
   const change=await adminApi(new Request('https://backend.test/api/admin/site/change',{
    method:'POST',headers:{Authorization:'Bearer isolated-admin','Content-Type':'application/json'},
    body:JSON.stringify({...fixture,action:'stream',channelId:removed,enabled:false}),
   }),{playlist:adminPlaylist,listChannels:listDailyChannels});
   assert.equal(change.status,200);
   const preview=await listDailyChannels(fixture,{includeUnreleased:true,screenFeeds});
   assert(preview.preparedLineup.length>0);
   assert(!preview.preparedLineup.some(channel=>channel.id===removed));
   assert.deepEqual((await listDailyChannels(fixture,{screenFeeds})).channels,[]);
  }finally{Date.now=clock;}
  await refreshMatchEndings();
  const ended=await listDailyChannels(fixture);
  assert.equal(ended.eventEnded,true);
  assert.deepEqual(ended.channels,[]);
  await assert.rejects(playDailyChannel(result.key,result.channels[0].id),error=>error.status===410);
  assert(!calls.some(url=>url.startsWith('https://sxcce.dpdns.org')||url.startsWith('https://must-not-open.test')),'matching never opens a video feed');
 }finally{globalThis.fetch=original;Date.now=systemClock;await rm(directory,{recursive:true,force:true,maxRetries:3});}
});
