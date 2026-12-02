import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {existsSync} from 'node:fs';
import {stremverseManifest,stremverseReference,stremverseMediaUrl,createStremverseCatalog,createStremverseResolver} from './stremverse-source.mjs';
const relayModule=new URL('../deploy/pxxl-relay/relay.mjs',import.meta.url);
const {mediaTarget}=await import(existsSync(relayModule)?relayModule:new URL('../relay.mjs',import.meta.url));
const base='https://stremverse1.alwaysdata.net/test-config',manifestUrl=base+'/manifest.json',ref=base+'/stream/tv/ttv%3Adirect_0123456789abcdef.json';
const media='https://stremverse1.alwaysdata.net/sv-s1/'+'a'.repeat(32)+'.m3u8';
test('StremVerse validates dedicated IPTV references and restricts relay destinations',()=>{
 assert.equal(stremverseManifest(manifestUrl),manifestUrl);assert.equal(stremverseReference(ref),ref);assert.equal(stremverseMediaUrl(media,true),media);assert.equal(mediaTarget(media,true).href,media);
 const segment='https://stremverse1.alwaysdata.net/sv-s1?s=opaque';assert.equal(stremverseMediaUrl(segment),segment);assert.equal(mediaTarget(segment).href,segment);
 for(const url of ['https://evil.test/sv-s1/'+('a'.repeat(32))+'.m3u8','http://stremverse1.alwaysdata.net/sv-s1?s=opaque','https://stremverse1.alwaysdata.net/admin','https://stremverse1.alwaysdata.net/sv-s1?s=x&url=http://127.0.0.1']){assert.equal(stremverseMediaUrl(url),null);assert.throws(()=>mediaTarget(url));}
 assert.equal(stremverseReference(base+'/stream/tv/stremevent_merged_example.json'),null);
 assert.throws(()=>stremverseManifest('https://evil.test/config/manifest.json'));
});
test('daily catalog and searches are metadata-only, persistent and deduplicated',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'stremverse-catalog-'));let calls=0;
 try{const options={manifestUrl,dataRoot:directory,fetcher:async url=>{calls++;assert(url.includes('/catalog/tv/stremverse_iptv/'));return Response.json({metas:[{id:'ttv:direct_0123456789abcdef',name:'Sky Sports Main Event',genres:['English']},{id:'ttv:direct_1111111111111111',name:'HEVC SPORTS'},{id:'stremevent_merged_bundle',name:'Sky Sports Main Event'}]});}};
  const catalog=createStremverseCatalog(options),channels=await catalog();assert.equal(channels.length,1);assert.equal(channels[0].name,'UK: Sky Sports Main Event');assert.equal(channels[0].url,ref);
  const count=calls;assert.equal((await createStremverseCatalog(options)()).length,1);assert.equal(calls,count);
  await Promise.all([catalog.search('main event'),catalog.search('main event')]);assert.equal(calls,count+1);
 }finally{await rm(directory,{recursive:true,force:true});}
});
test('selected playback coalesces viewers and fails over only inside its dedicated channel entry',async()=>{
 let calls=0;const second=media.replace('/sv-s1/','/sv-s2/');
 const resolve=createStremverseResolver({fetcher:async url=>{assert.equal(url,ref);calls++;return Response.json({streams:[{externalUrl:'https://example.com/player'},{url:media,title:'S1'},{url:second,title:'S2'}]});}});
 assert((await Promise.all(Array.from({length:100},()=>resolve(ref)))).every(url=>url===media));assert.equal(calls,1);
 resolve.invalidate(ref,media);assert.equal(await resolve(ref),second);assert.equal(calls,2);
});
test('provider rate limits stop retries and unrelated media hosts are rejected',async()=>{
 let calls=0;const resolve=createStremverseResolver({fetcher:async()=>{calls++;return new Response('',{status:429,headers:{'Retry-After':'120'}});}});
 await assert.rejects(resolve(ref),{status:429});await assert.rejects(resolve(ref),/cooling down/);assert.equal(calls,1);
 const bad=createStremverseResolver({fetcher:async()=>Response.json({streams:[{url:'https://evil.test/video.m3u8'}]})});await assert.rejects(bad(ref),/No compatible/);
});
