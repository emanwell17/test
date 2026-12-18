import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {iptvProxyOrigin,iptvProxyUrl,matchIptvProxyEvents,iptvProxyChannels} from './iptv-hls-source.mjs';
import {createRelay} from '../relay.mjs';

const start=Date.UTC(2026,11,18,16)/1000;
const fixture={sport:'football',home:'Arsenal',away:'Manchester City',start:start*1000};
const events=[{name:'Arsenal vs Manchester City',category:'Soccer',start,state:'live',sources:[{label:'UK Sports HD',url:'/p/test/master.m3u8'}]}];
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve(`http://127.0.0.1:${server.address().port}`)));
const close=server=>new Promise(resolve=>server.close(resolve));

test('matches both teams and kickoff, and rejects external or unsafe paths',()=>{
 const origin='http://127.0.0.1:3101';
 assert.equal(iptvProxyOrigin(origin),origin);
 assert.throws(()=>iptvProxyOrigin('http://example.com'));
 assert.equal(iptvProxyUrl('https://example.com/p/x/master.m3u8',origin),null);
 assert.equal(matchIptvProxyEvents(events,fixture,origin)[0].url,origin+'/p/test/master.m3u8');
 assert.deepEqual(matchIptvProxyEvents(events,{...fixture,away:'Chelsea'},origin),[]);
 assert.deepEqual(matchIptvProxyEvents(events,{...fixture,start:fixture.start+86400000},origin),[]);
});

test('merges channels from duplicate event titles at the same kickoff',()=>{
 const duplicates=[
  ...events,
  {name:'Arsenal vs. Manchester City',category:'Soccer',start,state:'live',
   sources:[{label:'Sports 2',url:'/p/test2/master.m3u8'}]},
  {name:'Arsenal vs Chelsea',category:'Soccer',start,state:'live',
   sources:[{label:'Unrelated',url:'/p/other/master.m3u8'}]}
 ];
 assert.equal(matchIptvProxyEvents(duplicates,fixture,'http://127.0.0.1:3101').length,2);
});

test('uses Soccer rather than the separate Football category',()=>{
 const events=[
  {name:'Frosinone vs. Lazio',category:'Football',start,sources:[{label:'Other',url:'/p/other/master.m3u8'}]},
  {name:'Frosinone vs Lazio',category:'Soccer',start,sources:Array.from({length:12},(_,i)=>({label:'Soccer '+i,url:'/p/soccer'+i+'/master.m3u8'}))}
 ];
 const channels=matchIptvProxyEvents(events,{sport:'football',home:'Frosinone',away:'Lazio',start:start*1000},'http://127.0.0.1:3101');
 assert.equal(channels.length,12);
 assert.ok(channels.every(c=>c.name.startsWith('Soccer')));
});

test('accepts the configured Pxxl internal proxy origin',()=>{
 const origin='http://custom-proxy.pxxl.internal:8080';
 assert.equal(iptvProxyOrigin(origin),origin);
 assert.equal(iptvProxyUrl('/p/test/master.m3u8',origin),origin+'/p/test/master.m3u8');
 assert.throws(()=>iptvProxyOrigin('http://proxy.pxxl.internal.example.com'));
 assert.doesNotThrow(()=>createRelay({secret:'s'.repeat(32),apiKey:'k'.repeat(24),iptvProxyOrigin:origin}));
});

test('catalog and signed relay play a local HLS fixture without exposing the upstream URL',async()=>{
 const upstream=http.createServer((req,res)=>{
  if(req.url==='/api/events.json'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({events}));}
  if(req.url==='/p/test/master.m3u8'){res.setHeader('Content-Type','application/vnd.apple.mpegurl');return res.end('#EXTM3U\n#EXTINF:6,\n/p/test/segment.ts\n');}
  if(req.url==='/p/test/segment.ts'){res.setHeader('Content-Type','video/mp2t');return res.end(Buffer.from([0x47,1,2,3]));}
  res.writeHead(404);res.end();
 });
 const origin=await listen(upstream);
 const relay=createRelay({secret:'s'.repeat(32),apiKey:'k'.repeat(24),iptvProxyOrigin:origin,prefetchSegments:false});
 const server=http.createServer(relay);const base=await listen(server);
 try{
  const [channel]=await iptvProxyChannels(fixture,{origin});
  const ticket=await relay.createSession({url:channel.url,validate:false});
  const playlist=await (await fetch(base+ticket.path)).text();
  assert.ok(playlist.startsWith('#EXTM3U'));assert.ok(!playlist.includes(origin));
  const path=playlist.split('\n').find(line=>line.startsWith('/hls/'));
  const segment=await fetch(base+path);assert.equal(segment.status,200);
  assert.equal(new Uint8Array(await segment.arrayBuffer())[0],0x47);
  await assert.rejects(()=>relay.createSession({url:'http://127.0.0.1:9999/p/test/master.m3u8',validate:false}));
 }finally{await close(server);await close(upstream);}
});
