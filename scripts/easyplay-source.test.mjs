import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createEasyplayResolver,easyplayMediaUrl} from './easyplay-source.mjs';
import {createCncCatalog} from './cnc-source.mjs';import {existsSync} from 'node:fs';
const relayModule=new URL('../deploy/pxxl-relay/relay.mjs',import.meta.url);
const {mediaTarget}=await import(existsSync(relayModule)?relayModule:new URL('../relay.mjs',import.meta.url));
const base='https://cncverse.dpdns.org/u/'+'a'.repeat(32);
const id='cnc:'+Buffer.from('EasyPlayLiveTV::'+JSON.stringify({streamId:'123',name:'UK| SKY SPORTS HD'})).toString('base64');
const source='http://85.137.55.250/live/test-user/test-pass/123.m3u8';
test('EasyPlay catalog imports metadata without resolving or probing streams',async()=>{
 const root=await mkdtemp(join(tmpdir(),'easyplay-'));const calls=[];
 try{const catalog=createCncCatalog({manifestUrl:base+'/manifest.json',dataRoot:root,provider:'EasyPlayLiveTV',fetcher:async url=>{calls.push(url);assert.match(url,/\/catalog\/tv\/cnc_EasyPlayLiveTV_tv\//);return Response.json({metas:[{id,name:'UK| SKY SPORTS HD'}]});}});
 const channels=await catalog();assert.equal(channels.length,1);assert.equal(channels[0].provider,'EasyPlay TV');assert.equal(channels[0].url,base+'/stream/tv/'+encodeURIComponent(id)+'.json');assert(calls.length>0);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('only selected EasyPlay metadata resolves; concurrent viewers and renewals reuse it',async()=>{
 let calls=0,time=Date.now();const resolve=createEasyplayResolver({now:()=>time,fetcher:async()=>{calls++;return Response.json({streams:[{url:source}]});}});
 const ref=base+'/stream/tv/'+encodeURIComponent(id)+'.json';assert.equal(calls,0);
 const urls=await Promise.all(Array.from({length:20},()=>resolve(ref)));assert(urls.every(u=>u===source));assert.equal(calls,1);
 await resolve(ref);assert.equal(calls,1);time+=11*60000;await resolve(ref);assert.equal(calls,2);
});
test('EasyPlay transport permits expected source and CDN but rejects unrelated roots',()=>{
 assert.equal(easyplayMediaUrl(source),source);assert.equal(mediaTarget(source,true).href,source);
 assert.equal(mediaTarget('http://10453828.c29s.cc/hlsr/token/a/b/123/key/123_1.ts').hostname,'10453828.c29s.cc');
 assert.equal(mediaTarget('http://10453823.j18m.cc/hlsr/token/a/b/123/key/123_1.ts').hostname,'10453823.j18m.cc');
 assert.equal(mediaTarget('https://stariptv.me/live/user/pass/123.m3u8').hostname,'stariptv.me');
 assert.throws(()=>mediaTarget('https://stariptv.me/admin'));
 for(const url of ['http://127.0.0.1/live/u/p/123.m3u8','http://85.137.55.250/admin','http://evil.test/live/u/p/123.m3u8']){assert.equal(easyplayMediaUrl(url),null);assert.throws(()=>mediaTarget(url,true));}
});
