import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {penguManifest,penguReference,penguMediaUrl,penguExpiry,createPenguCatalog,createPenguResolver,penguChannelStreams} from './pengu-source.mjs';
import {existsSync} from 'node:fs';
const relayModule=new URL('../deploy/pxxl-relay/relay.mjs',import.meta.url);
const {mediaTarget}=await import(existsSync(relayModule)?relayModule:new URL('../relay.mjs',import.meta.url));
const base='https://pengu.uk/'+encodeURIComponent(JSON.stringify({auth_token:'test-not-a-real-token'}));
const manifestUrl=base+'/manifest.json';const ref=base+'/stream/tv/pp-live%3Apengutv~a1_123.json';
const source=expires=>'https://pengu.uk/hls/pengutv/abc/index.m3u8?psig='+Math.floor(expires/1000)+'.test';
test('Pengu reference, configuration and media validation reject unrelated endpoints',()=>{
 assert.equal(penguManifest(manifestUrl),manifestUrl);assert.equal(penguReference(ref),ref);
 assert.equal(penguMediaUrl(source(Date.now()+3600000)),source(Date.now()+3600000));
 assert.equal(mediaTarget(source(Date.now()+3600000),true).hostname,'pengu.uk');
 assert.equal(mediaTarget('https://pengu.uk/hls/pengutv/resource/abc/123_456.ts?psig=test').hostname,'pengu.uk');
 for(const value of ['https://evil.test/hls/pengutv/abc/index.m3u8?psig=x','https://pengu.uk/admin?psig=x','http://127.0.0.1/a']){assert.equal(penguMediaUrl(value),null);assert.equal(penguReference(value),null);assert.throws(()=>mediaTarget(value,true));}
 assert.throws(()=>penguManifest('https://pengu.uk/no-token/manifest.json'));
});
test('Pengu daily channel imports stay metadata-only, deduplicate and survive restarts',async()=>{
 const root=await mkdtemp(join(tmpdir(),'pengu-catalog-'));let calls=0;
 try{const options={manifestUrl,dataRoot:root,fetcher:async url=>{calls++;assert(url.includes('/catalog/tv/pp-live-channels/'));return Response.json({metas:[{id:'pp-live:pengutv~a1_123',name:'📺 [UK] SKY SPORTS',description:'UK| SKY SPORTS HD\nNow playing'}]});}};
 const catalog=createPenguCatalog(options);const channels=await catalog();assert.equal(channels.length,1);assert.equal(channels[0].provider,'PenguPlay');assert.equal(channels[0].name,'UK: SKY SPORTS');assert.equal(channels[0].url,ref);
 const count=calls;assert.equal((await createPenguCatalog(options)()).length,1);assert.equal(calls,count);
 await Promise.all([catalog.search('Sky Sport 8'),catalog.search('Sky Sport 8')]);assert.equal(calls,count+1);await catalog.search('Sky Sport 8');assert.equal(calls,count+1);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('Pengu selected playback coalesces metadata requests and refreshes before signed URL expiry',async()=>{
 let time=1700000000000,calls=0;const resolve=createPenguResolver({probe:async()=>true,now:()=>time,fetcher:async url=>{assert.equal(url,ref);calls++;return Response.json({streams:[{externalUrl:'https://pengu.uk/donate'},{url:source(time+120000)}]});}});
 const values=await Promise.all(Array.from({length:50},()=>resolve(ref)));assert.equal(calls,1);assert(values.every(u=>u===values[0]));assert.equal(penguExpiry(values[0]),time+120000);
 time+=30000;await resolve(ref);assert.equal(calls,1);time+=40000;await resolve(ref);assert.equal(calls,2);
 const bad=createPenguResolver({fetcher:async()=>Response.json({streams:[{url:'http://127.0.0.1/a'}]})});await assert.rejects(bad(ref),/No compatible/);
});

test('stale dedicated-channel references repair to one exact named channel without probing media',async()=>{
 const fresh=base+'/stream/tv/pp-live%3Apengutv~a2_999.json';const calls=[];
 const resolve=createPenguResolver({probe:async()=>true,fetcher:async url=>{calls.push(url);
  if(url===ref)return Response.json({streams:[]});
  if(url.includes('/catalog/'))return Response.json({metas:[{id:'pp-live:pengutv~a2_999',name:'📺 UK┃ L2 | ACCRINGTON STANLEY'}]});
  assert.equal(url,fresh);return Response.json({streams:[{description:'🍿 UK: L2 | ACCRINGTON STANLEY',url:source(Date.now()+3600000)}]});
 }});
 assert(penguMediaUrl(await resolve(ref,{name:'L2: ACCRINGTON STANLEY'})));assert.equal(calls.length,3);
 await resolve(ref,{name:'L2: ACCRINGTON STANLEY'});assert.equal(calls.length,3);
});

test('stale reference recovery rejects a different region and backs off failures',async()=>{
 let calls=0;
 const resolve=createPenguResolver({fetcher:async url=>{calls++;return url===ref?Response.json({streams:[]}):Response.json({metas:[{id:'pp-live:pengutv~a2_999',name:'📺 FR: SKY SPORTS'}]});}});
 await assert.rejects(resolve(ref,{name:'UK: SKY SPORTS'}),/No compatible/);
 assert.equal(calls,2);await assert.rejects(resolve(ref,{name:'UK: SKY SPORTS'}),/cooling down/);assert.equal(calls,2);
});

test('daily metadata seeds US and UK broadcasters before the per-match search budget is used',async()=>{
 const root=await mkdtemp(join(tmpdir(),'pengu-uk-us-'));let time=1700000000000;const queries=[];
 try{
 const catalog=createPenguCatalog({manifestUrl,dataRoot:root,now:()=>time,fetcher:async url=>{
  const query=decodeURIComponent(url.split('/search=')[1].split('&')[0]);queries.push(query);
  const metas=query==='usa network'?[{id:'pp-live:pengutv~a1_111',name:'US: USA NETWORK EAST HD'}]:query==='main event'?[{id:'pp-live:pengutv~a1_222',name:'UK: SKY SPORTS MAIN EVENT FHD'}]:[];
  return Response.json({metas});
 }});
 for(let i=0;i<60;i++)await catalog.search('unrelated '+i);
 const entries=await catalog();
 assert(entries.some(c=>c.name==='US: USA NETWORK EAST HD'));
 assert(entries.some(c=>c.name==='UK: SKY SPORTS MAIN EVENT FHD'));
 assert(queries.includes('usa network'));assert(queries.includes('main event'));
 }finally{await rm(root,{recursive:true,force:true});}
});

test('English broadcaster lookups retain reserved metadata capacity after ordinary searches',async()=>{
 const root=await mkdtemp(join(tmpdir(),'pengu-priority-'));const queries=[];
 try{
 const catalog=createPenguCatalog({manifestUrl,dataRoot:root,fetcher:async url=>{const q=decodeURIComponent(url.split('/search=')[1].split('&')[0]);queries.push(q);return Response.json({metas:q==='sky sport 3'?[{id:'pp-live:pengutv~a1_333',name:'NZ: SKY SPORT 3 HD'}]:[]});}});
 for(let i=0;i<60;i++)await catalog.search('ordinary '+i);
 assert.equal(queries.length,40);
 const entries=await catalog.search('sky sport 3',{priority:true});
 assert.equal(queries.length,41);assert(entries.some(c=>c.name==='NZ: SKY SPORT 3 HD'));
 await catalog.search('sky sport 3',{priority:true});assert.equal(queries.length,41);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('selected channel filters mixed event bundles before any playback probe',async()=>{
 const now=Date.now(),wrong=source(now+3600000),right=wrong.replace('/abc/','/sky3/'),probed=[];
 const streams=[{url:wrong,description:'🍿 HR: ARENA SPORT 1 HD'},{url:wrong.replace('/abc/','/de3/'),description:'🍿 DE: SKY SPORT 3 HD'},{url:right,description:'🍿 NZ: SKY SPORT 3 RAW'},{url:wrong.replace('/abc/','/sky5/'),description:'🍿 NZ: SKY SPORT 5 HD'},{url:wrong.replace('/abc/','/unlabelled/')}];
 assert.deepEqual(penguChannelStreams(streams,{name:'NZ: SKY SPORT 3 HD'}).map(s=>s.url),[right]);
 const resolve=createPenguResolver({fetcher:async()=>Response.json({streams}),probe:async url=>{probed.push(url);return true;}});
 assert.equal(await resolve(ref,{name:'NZ: SKY SPORT 3 HD'}),right);assert.deepEqual(probed,[right]);
 const onlyWrong=createPenguResolver({fetcher:async url=>url===ref?Response.json({streams:streams.filter(s=>s.url!==right)}):Response.json({metas:[]}),probe:async()=>{assert.fail('wrong channel opened');}});
 await assert.rejects(onlyWrong(ref,{name:'NZ: SKY SPORT 3 HD'}),/No compatible/);
});
