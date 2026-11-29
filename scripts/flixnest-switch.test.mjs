import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join} from 'node:path';
test('Flixnest switch ignores configured CNC and removes stale CNC game entries without opening video',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'flix-switch-'));
 Object.assign(process.env,{SCOREZONE_MANAGED_BACKEND:'true',SCOREZONE_DATA_DIR:directory,CNC_MANIFEST_URL:'https://cncverse.dpdns.org/u/'+('a'.repeat(32))+'/manifest.json',IPTV_PLAYLIST_URL:'https://live.flixnest.app/u/test.strong/live/playlist.m3u8'});delete process.env.PLAYBACK_PROVIDER;
 const {fixtureKey,channelKey}=await import('./daily-channel-core.mjs');
 const fixture={home:'Home',away:'Away',sport:'football',start:Date.now()};
 const flix='https://live.flixnest.app/u/test.strong/live/stream/1.m3u8',cnc='https://sxcce.dpdns.org/live/1.m3u8';
 await mkdir(join(directory,'daily-channels'));await writeFile(join(directory,'daily-channels/current.json'),JSON.stringify({version:20,sourceProvider:'cnc',day:'',completedSports:[],matches:{[fixtureKey(fixture)]:{fixture,channels:[{id:channelKey(cnc),name:'CNC old',url:cnc},{id:channelKey(flix),name:'UK: Flix HD',url:flix}]}}}));
 const original=globalThis.fetch;globalThis.fetch=()=>{throw Error('No media or catalog requests should be needed for a cached game');};
 try{
  const {configuredCncManifest}=await import('./runtime-config.mjs');assert.equal(await configuredCncManifest(),null);
  const {listDailyChannels}=await import('./daily-channels.mjs');const result=await listDailyChannels(fixture);
  assert.equal(result.channels.length,1);assert.equal(result.channels[0].name,'UK: Flix HD');assert.equal(result.channels[0].url,undefined);
 }finally{globalThis.fetch=original;await rm(directory,{recursive:true,force:true});}
});
