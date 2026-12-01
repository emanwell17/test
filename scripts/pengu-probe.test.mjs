import test from 'node:test';import assert from 'node:assert/strict';
import {createPenguPicker,probePenguMedia,transportVideoCodec} from './pengu-probe.mjs';
const url=id=>'https://pengu.uk/hls/pengutv/'+id+'/index.m3u8?psig=2000000000.test';
const streams=ids=>ids.map(id=>({name:'1080p',url:url(id)}));
test('transport metadata identifies HEVC even when a provider omits the codec label',async()=>{
 const segment=new Uint8Array(564);for(let i=0;i<564;i+=188){segment[i]=71;segment[i+3]=0x10;}
 segment[1]=0x40;segment[2]=0;segment[4]=0;segment.set([0,0xb0,13,0,1,0xc1,0,0,0,1,0xe1,0],5);
 segment[189]=0x41;segment[190]=0;segment[192]=0;segment.set([2,0xb0,18,0,1,0xc1,0,0,0xe1,1,0xf0,0,0x24,0xe1,1,0xf0,0],193);
 assert.equal(transportVideoCodec(segment),'hevc');
 let requests=0;await assert.rejects(probePenguMedia(url('a'),{fetcher:async()=>++requests===1?new Response('#EXTM3U\nhttps://pengu.uk/hls/pengutv/resource/a/1_2.ts?psig=test'):new Response(segment)}),/HEVC/);
 segment[205]=0x1b;assert.equal(transportVideoCodec(segment),'h264');
});
test('selected variant checks overlap, skip recent failures and reuse the previous winner first',async()=>{
 let active=0,max=0;const calls=[];
 const pick=createPenguPicker({probe:async value=>{calls.push(value);active++;max=Math.max(max,active);try{await new Promise(r=>setTimeout(r,10));if(value===url('bad'))throw Object.assign(Error('bad gateway'),{status:502});return true;}finally{active--;}}});
 assert.equal(await pick(streams(['bad','good']),{reference:'selected'}),url('good'));assert.equal(max,2);
 calls.length=0;assert.equal(await pick(streams(['bad','good']),{reference:'selected'}),url('good'));assert.deepEqual(calls,[url('good')]);
 pick.invalidate(url('good'));await assert.rejects(pick(streams(['bad','good']),{reference:'selected'}),/No compatible/);
});
test('parallel winners abort the slower download without waiting for its timeout',async()=>{
 let cancelled=false;
 const pick=createPenguPicker({probe:(value,{signal})=>value===url('fast')?Promise.resolve(true):new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>{cancelled=true;reject(Error('aborted'));},{once:true});})});
 assert.equal(await pick(streams(['slow','fast']),{reference:'selected'}),url('fast'));assert(cancelled);
});
test('attempt limits, HEVC and 4K restrictions are enforced before opening media',async()=>{
 const calls=[];const pick=createPenguPicker({maxAttempts:4,probe:async value=>{calls.push(value);throw Error('bad');}});
 await assert.rejects(pick([{name:'2160p',url:url('4k')},{name:'1080p HEVC',url:url('hevc')},...streams(['a','b','c','d','e'])],{reference:'selected',channel:{locked:false}}),/No working/);
 assert.equal(calls.length,4);assert(!calls.includes(url('4k')));assert(!calls.includes(url('hevc')));
 let chosen;const premium=createPenguPicker({probe:async value=>{chosen=value;}});await premium([{name:'2160p',url:url('4k')}],{reference:'selected',channel:{locked:true}});assert.equal(chosen,url('4k'));
});
test('a provider 429 stops further candidate checks',async()=>{
 const calls=[];const pick=createPenguPicker({probe:async value=>{calls.push(value);throw Object.assign(Error('rate limit'),{status:429,retryAfter:'60'});}});
 await assert.rejects(pick(streams(['a','b','c','d']),{reference:'selected'}),e=>e.status===429);assert(calls.length<=2);
});
test('a valid playlist is insufficient until actual TS video bytes arrive',async()=>{
 let requests=0;const bytes=new Uint8Array(564);bytes[0]=bytes[188]=bytes[376]=71;
 const fetcher=async()=>{requests++;return requests%2?new Response('#EXTM3U\n#EXTINF:4,\nhttps://pengu.uk/hls/pengutv/resource/a/1_2.ts?psig=test\n'):new Response(bytes);};
 assert.equal(await probePenguMedia(url('a'),{fetcher}),true);assert.equal(requests,2);
 await assert.rejects(probePenguMedia(url('a'),{fetcher:async()=>new Response('Bad gateway',{status:502})}),e=>e.status===502);
 let call=0;await assert.rejects(probePenguMedia(url('a'),{fetcher:async()=>++call===1?new Response('#EXTM3U\nhttps://pengu.uk/hls/pengutv/resource/a/1_2.ts?psig=test'):new Response('<html>not video</html>')}),/Invalid Pengu video/);
});

test('Pengu segment redirects reach allowed CDN media but never private addresses',async()=>{
 const bytes=new Uint8Array(564);bytes[0]=bytes[188]=bytes[376]=71;let calls=0;
 const fetcher=async value=>{calls++;if(value===url('a'))return new Response('#EXTM3U\nhttps://pengu.uk/hls/pengutv/resource/a/1_2.ts?psig=test');if(value.includes('resource'))return new Response(null,{status:307,headers:{Location:'http://185.245.1.240/hls/token/1_2.ts'}});assert.equal(value,'http://185.245.1.240/hls/token/1_2.ts');return new Response(bytes);};
 assert.equal(await probePenguMedia(url('a'),{fetcher}),true);assert.equal(calls,3);
 let hits=0;await assert.rejects(probePenguMedia(url('a'),{fetcher:async value=>{hits++;return value===url('a')?new Response('#EXTM3U\nhttps://pengu.uk/hls/pengutv/resource/a/1_2.ts?psig=test'):new Response(null,{status:307,headers:{Location:'http://127.0.0.1/hls/a.ts'}});}}),/blocked/);assert.equal(hits,2);
});
