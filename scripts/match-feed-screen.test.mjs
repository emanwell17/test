import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createMatchFeedScreen,loadMatchFeedScreen} from './match-feed-screen.mjs';
import {matchChannelLineup} from './daily-channel-core.mjs';

test('a slower-to-find PPV feed can outrank the first eight candidates',()=>{
 const now=Date.now();
 const feeds=Array.from({length:10},(_,i)=>({id:i,url:`https://sxcce.dpdns.org/live/${i}.m3u8`,locked:i===9}));
 const initial=feeds.map((feed,i)=>[feed.url,{mbps:i===8?1.5:i===9?1.25:4+i,checkedAt:now}]);
 const screen=createMatchFeedScreen({initial,now:()=>now,fetchMedia:()=>assert.fail('cached feed should not be fetched')});
 assert.deepEqual(matchChannelLineup(screen(feeds).channels).map(c=>c.id),[9,8,0]);
});

test('match screening measures small samples, omits a 502 and keeps the three lowest allowed feeds',async()=>{
 const origin='https://sxcce.dpdns.org';
 const feeds=[['fast',5],['slow',2],['bad',0],['mid',3],['premium',4]]
  .map(([id,mbps])=>({id,mbps,url:origin+'/live/'+id+'.m3u8',locked:id==='premium'}));
 const calls=[];
 let released=0;
 const screen=createMatchFeedScreen({
  cncProxies:[{}],
  allocateCncProxy:(_url,options)=>{
   assert.deepEqual(options,{probe:true});
   return {index:0,release(){released++;}};
  },
  fetchMedia:async(url,_depth,options)=>{
   calls.push({url,range:options.range});
   const feed=feeds.find(item=>url.includes('/'+item.id+'.'));
   if(feed.id==='bad')throw Object.assign(Error('Bad gateway'),{status:502});
   if(!options.range)return new Response('#EXTM3U\n#EXTINF:8,\n'+origin+'/'+feed.id+'.ts\n');
   assert.equal(options.range,'bytes=0-4095');
   const bytes=Buffer.alloc(400);bytes[0]=bytes[188]=0x47;
   return new Response(bytes,{status:206,headers:{'Content-Range':`bytes 0-399/${feed.mbps*1000000}`,'Content-Type':'video/mp2t'}});
  },
 });
 assert.deepEqual(screen(feeds),{checking:false,channels:[]});
 assert.equal(calls.length,0);
 assert.equal(screen(feeds,{startChecks:true}).checking,true);
 for(let i=0;i<20&&screen(feeds).checking;i++)await new Promise(resolve=>setImmediate(resolve));
 assert.equal(released,feeds.length);
 assert.equal(calls.length,9);
 assert.deepEqual(matchChannelLineup(screen(feeds).channels).map(({id,bitrateMbps})=>[id,bitrateMbps]),
  [['slow',2],['mid',3],['premium',4]]);
 screen.markUnavailable(feeds[1].url);
 assert(!screen(feeds).channels.some(channel=>channel.id==='slow'));
});

test('a master playlist can use a healthy lower-bitrate variant without listing a failed feed',async()=>{
 const url='https://sxcce.dpdns.org/live/123.m3u8';
 const calls=[];
 const screen=createMatchFeedScreen({fetchMedia:async(value)=>{
  const path=new URL(value).pathname;
  calls.push(path);
  if(path.endsWith('/123.m3u8'))return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=7000000\nlarge.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=1000000\nsmall.m3u8\n');
  if(path.endsWith('/small.m3u8'))return new Response('#EXTM3U\n#EXTINF:8,\nsmall.ts\n');
  if(path.endsWith('/large.m3u8'))throw Object.assign(Error('Bad gateway'),{status:502});
  const bytes=Buffer.alloc(400);bytes[0]=bytes[188]=0x47;
  return new Response(bytes,{status:206,headers:{'Content-Range':'bytes 0-399/1000000'}});
 }});
 const feeds=[{id:'adaptive',url}];
 screen(feeds,{startChecks:true});
 for(let i=0;i<20&&screen(feeds).checking;i++)await new Promise(resolve=>setImmediate(resolve));
 assert.equal(screen(feeds).channels[0]?.bitrateMbps,1);
 assert.deepEqual(calls,['/live/123.m3u8','/live/small.m3u8','/live/small.ts']);
});

test('IPTV Sports bitrate uses transport timestamps and leaves the Webshare pool idle',async()=>{
 const packetCount=201;
 const bytes=Buffer.alloc(packetCount*188);
 for(let i=0;i<packetCount;i++)bytes[i*188]=0x47;
 for(const [packet,base] of [[0,0],[200,9000]]){
  const i=packet*188;
  bytes[i+3]=0x20;bytes[i+4]=7;bytes[i+5]=0x10;
  bytes.writeUInt32BE(base>>1,i+6);
  bytes[i+10]=(base&1)<<7;
 }
 const screen=createMatchFeedScreen({
  allocateCncProxy:()=>assert.fail('IPTV should not use Webshare'),
  fetchMedia:async()=>new Response(bytes,{headers:{'Content-Type':'video/mp2t'}}),
 });
 const feeds=[{id:'nba',url:'https://iptv.pxxl.pro/stream/league-nba-1.ts'}];
 screen(feeds,{startChecks:true});
 for(let i=0;i<20&&screen(feeds).checking;i++)await new Promise(resolve=>setImmediate(resolve));
 assert.equal(screen(feeds).channels[0].bitrateMbps,3.01);
});

test('server cache survives a restart and serves measured feeds during refresh',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'match-quality-'));
 let now=1000,calls=0;
 const url='https://sxcce.dpdns.org/live/123.m3u8';
 const channels=[{id:'feed',url}];
 const bytes=Buffer.alloc(400);bytes[0]=bytes[188]=0x47;
 const options={dataRoot:directory,now:()=>now,fetchMedia:async (_url,_depth,{range})=>{
  calls++;
  if(!range)return new Response('#EXTM3U\n#EXTINF:8,\nhttps://sxcce.dpdns.org/live/segment.ts\n');
  return new Response(bytes,{status:206,headers:{'Content-Range':'bytes 0-399/2000000','Content-Type':'video/mp2t'}});
 }};
 const read=async()=>{
  try{return JSON.parse(await readFile(join(directory,'match-feed-quality.json'),'utf8'));}catch{return null;}
 };
 try{
  const first=await loadMatchFeedScreen(options);
  assert.equal(first(channels,{startChecks:true}).checking,true);
  for(let i=0;i<200&&!await read();i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal((await read()).samples[0][1].mbps,2);
  assert.equal(calls,2);
  now+=2*3600000;
  const restarted=await loadMatchFeedScreen(options);
  assert.equal(restarted(channels,{startChecks:true,daily:true}).channels[0].bitrateMbps,2);
  assert.equal(calls,2);
  now+=300001;
  const refreshing=restarted(channels,{startChecks:true});
  assert.equal(refreshing.checking,false);
  assert.equal(refreshing.channels[0].bitrateMbps,2);
  restarted.markUnavailable(url);
  assert.deepEqual(restarted(channels).channels,[]);
  for(let i=0;i<200&&(await read())?.samples[0][1].mbps!==null;i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.equal((await read()).samples[0][1].mbps,null);
 }finally{await rm(directory,{recursive:true,force:true,maxRetries:3});}
});
