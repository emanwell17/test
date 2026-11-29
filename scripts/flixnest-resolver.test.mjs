import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createPlaybackResolver} from './daily-channel-core.mjs';
import {createFlixnestResolver,flixTokenExpiry} from './flixnest-resolver.mjs';
const stable='https://live.flixnest.app/u/test.strong/live/stream/100.m3u8';
const source=(expiry,id='100')=>'https://vps-65a08dc7.vps.ovh.ca/svt/hls/100.m3u8?t='+Buffer.from(JSON.stringify({exp:Math.floor(expiry/1000),ext:'m3u8',sid:id})).toString('base64url')+'.test-signature';

test('disk and response cleanup failures preserve the resolved source in memory',async()=>{
 const root=await mkdtemp(join(tmpdir(),'flix-disk-'));let calls=0,warnings=0;
 try{
  const blocked=join(root,'file');await writeFile(blocked,'not a directory');
  const url=source(Date.now()+3600000);
  const resolve=createFlixnestResolver({dataRoot:blocked,onPersistError:()=>warnings++,fetcher:async()=>{calls++;return {ok:true,url,body:{cancel:async()=>{throw Error('closed');}}};}});
  assert.equal(await resolve(stable),url);assert.equal(await resolve(stable),url);
  assert.equal(calls,1);assert.equal(warnings,1);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('selected redirects coalesce, survive session renewals and restarts, and refresh near token expiry',async()=>{
 const root=await mkdtemp(join(tmpdir(),'flix-resolved-'));let time=1700000000000,calls=0,cancelled=0;
 const options={dataRoot:root,now:()=>time,fetcher:async url=>{assert.equal(url,stable);calls++;return {ok:true,url:source(time+8*3600000),body:{cancel:async()=>{cancelled++;}}};}};
 try{
  const resolve=createFlixnestResolver(options);assert.equal(calls,0);
  const results=await Promise.all(Array.from({length:100},()=>resolve(stable)));assert.equal(calls,1);assert.equal(cancelled,1);assert(results.every(url=>url===results[0]));
  time+=15*60000;assert.equal(await resolve(stable),results[0]);assert.equal(calls,1);
  assert.equal(await createFlixnestResolver(options)(stable),results[0]);assert.equal(calls,1);
  let tickets=0;const playback=createPlaybackResolver({now:()=>time,resolveSource:resolve,createSession:async()=>({url:'ticket-'+(++tickets),expiresAt:time+600000})});
  await playback({id:'selected',url:stable});time+=11*60000;await playback({id:'selected',url:stable});assert.equal(tickets,2);assert.equal(calls,1,'playback ticket renewal must not resolve the Flixnest redirect again');
  time=flixTokenExpiry(results[0])-30000;assert.notEqual(await resolve(stable),results[0]);assert.equal(calls,2);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('bad redirects, expired or mismatched tokens are rejected and failed lookups back off',async()=>{
 const root=await mkdtemp(join(tmpdir(),'flix-bad-'));let calls=0,time=1700000000000;
 try{
  const resolve=createFlixnestResolver({dataRoot:root,now:()=>time,fetcher:async()=>{calls++;return {ok:false,status:503,body:{cancel:async()=>{}}};}});
  await assert.rejects(resolve(stable),/503/);await assert.rejects(resolve(stable),/cooling down/);assert.equal(calls,1);
  time+=31000;await assert.rejects(resolve(stable),/503/);assert.equal(calls,2);
  const expired=createFlixnestResolver({dataRoot:root,now:()=>time,fetcher:async()=>({ok:true,url:source(time-1000)})});await assert.rejects(expired(stable),/expired/);
  assert.throws(()=>flixTokenExpiry(source(time+100000,'999')),/mismatch/);
  const bad=createFlixnestResolver({dataRoot:root,fetcher:async()=>({ok:true,url:'http://127.0.0.1/private'})});await assert.rejects(bad(stable),/Invalid playback/);
 }finally{await rm(root,{recursive:true,force:true});}
});
