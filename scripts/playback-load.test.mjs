import test from 'node:test';
import assert from 'node:assert/strict';
import {createResolutionLimiter} from './pengu-source.mjs';
import {createSettingsCache} from './admin-store.mjs';

test('hundreds of viewer settings reads share one volume read and see a saved admin change immediately',async()=>{
 let reads=0,time=0,finish;
 const cache=createSettingsCache(()=>{reads++;return new Promise(resolve=>{finish=resolve;});},{now:()=>time});
 const pending=Array.from({length:300},()=>cache.read());await Promise.resolve();assert.equal(reads,1);
 cache.set({revision:2});finish({revision:1});
 assert((await Promise.all(pending)).every(value=>value.revision===2));
 assert.equal((await cache.read()).revision,2);assert.equal(reads,1);
 time=2000;const next=cache.read();await Promise.resolve();assert.equal(reads,2);finish({revision:3});assert.equal((await next).revision,3);
});

test('different channel cold starts have bounded concurrency and overflow does not contact the provider',async()=>{
 const limit=createResolutionLimiter({concurrency:2,maxQueued:1,waitMs:1000});let active=0,peak=0;const release=[];
 const run=()=>{active++;peak=Math.max(peak,active);return new Promise(resolve=>release.push(()=>{active--;resolve();}));};
 const first=limit(run),second=limit(run),third=limit(run);await Promise.resolve();
 await assert.rejects(limit(()=>assert.fail('overflow reached provider')),{status:503,code:'RESOLUTION_BUSY'});
 assert.equal(active,2);release.shift()();await first;await new Promise(resolve=>setImmediate(resolve));assert.equal(active,2);
 release.shift()();release.shift()();await Promise.all([second,third]);assert.equal(peak,2);
});

test('queued playback work expires without opening another source and capacity recovers after failure',async()=>{
 const limit=createResolutionLimiter({concurrency:1,maxQueued:1,waitMs:10});let finish;
 const first=limit(()=>new Promise(resolve=>{finish=resolve;}));
 await assert.rejects(limit(()=>assert.fail('expired task ran')),{code:'RESOLUTION_BUSY'});
 finish();await first;await new Promise(resolve=>setImmediate(resolve));
 await assert.rejects(limit(()=>{throw Error('source failed');}),/source failed/);
 assert.equal(await limit(()=>42),42);
});
