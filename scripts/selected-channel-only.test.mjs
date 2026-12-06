import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('listing channels opens no streams and selecting one never warms other channels',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'scorezone-selected-only-'));
 process.env.SCOREZONE_DATA_DIR=directory;
 process.env.SCOREZONE_MANAGED_BACKEND='true';process.env.SCOREZONE_VIDEO_MODE='edge';
 process.env.SESSION_API_KEY='isolated-test-key';
 delete process.env.PLAYBACK_RELAY_ORIGIN;
 const {fixtureKey,channelKey}=await import('./daily-channel-core.mjs');
 const fixture={home:'Home',away:'Away',sport:'football',start:Date.now()};
 const channels=[1,2,3].map(n=>{const url=`https://live.flixnest.app/u/test.strong/live/stream/${n}.m3u8`;return {id:channelKey(url),name:`UK: SPORT ${n} HD`,url};});
 const key=fixtureKey(fixture),day=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Lagos'}).format(new Date());
 await mkdir(join(directory,'daily-channels'));
 await writeFile(join(directory,'daily-channels/current.json'),JSON.stringify({version:21,day,matches:{[key]:{fixture,channels,preparedDay:day}},completedSports:[]}));
 const originalFetch=globalThis.fetch,calls=[];
 globalThis.fetch=async(url,options)=>{
  if(channels.some(channel=>channel.url===String(url))||String(url).endsWith('/api/sessions'))calls.push(String(url));
  if(url===channels[0].url)return {ok:true,url:'https://vps-65a08dc7.vps.ovh.ca/svt/hls/1.m3u8?t=test',body:{cancel:async()=>{}}};
  if(String(url).endsWith('/api/sessions')){assert.equal(JSON.parse(options.body).validate,false);return Response.json({path:'/hls/test-ticket/index.m3u8',expiresAt:Date.now()+600000});}
  throw Error('Unexpected stream request');
 };
 try{
  const {listDailyChannels,playDailyChannel}=await import('./daily-channels.mjs');
  assert.equal((await listDailyChannels(fixture)).channels.length,3);
  assert.equal(calls.length,0);
  await playDailyChannel(key,channels[0].id);
  await new Promise(resolve=>setTimeout(resolve,25));
  assert.equal(calls.length,2);
  assert(!calls.includes(channels[1].url));assert(!calls.includes(channels[2].url));
  await playDailyChannel(key,channels[0].id);
  assert.equal(calls.length,2,'subsequent viewers share the selected channel session');
 }finally{globalThis.fetch=originalFetch;await rm(directory,{recursive:true,force:true});}
});
