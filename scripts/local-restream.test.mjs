import test from 'node:test';
import assert from 'node:assert/strict';
import {createFeedManager,pruneCompletedSegments} from './local-restream.mjs';
import {mkdtemp,writeFile,utimes,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join} from 'node:path';
test('restart grace retains recent completed segments within age and byte limits',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'restream-grace-'));const now=Date.now();
 try{
  for(const [name,age]of [['seg_1_1.ts',1000],['seg_1_2.ts',2000],['seg_1_3.ts',130000]]){
   await writeFile(join(dir,name),'1234');await utimes(join(dir,name),(now-age)/1000,(now-age)/1000);
  }
  await writeFile(join(dir,'unrelated.txt'),'keep');
  await pruneCompletedSegments(dir,{now,maxBytes:8});let files=await readdir(dir);
  assert(files.includes('seg_1_1.ts'));assert(files.includes('seg_1_2.ts'));assert(!files.includes('seg_1_3.ts'));assert(files.includes('unrelated.txt'));
  await pruneCompletedSegments(dir,{now,maxBytes:4});files=await readdir(dir);
  assert(files.includes('seg_1_1.ts'));assert(!files.includes('seg_1_2.ts'));
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('live cleanup protects advertised segments and keeps recently requested old segments',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'restream-live-window-'));const now=Date.now();
 try{
  for(const [name,age]of [['seg_1_1.ts',57000],['seg_1_2.ts',150000],['seg_1_3.ts',180000]]){
   await writeFile(join(dir,name),'1234');await utimes(join(dir,name),(now-age)/1000,(now-age)/1000);
  }
  await writeFile(join(dir,'index.m3u8'),'#EXTM3U\nseg_1_3.ts\n');
  await pruneCompletedSegments(dir,{now,maxBytes:8,preservePlaylist:true});const files=await readdir(dir);
  assert(files.includes('seg_1_1.ts'),'a segment requested after 57 seconds must still exist');
  assert(!files.includes('seg_1_2.ts'),'unadvertised expired files must be removed');
  assert(files.includes('seg_1_3.ts'),'never delete a file still advertised by the current playlist');
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('concurrent viewers share one ingest and idle channels shut down',async()=>{
 let now=1000,starts=0,stops=0;
 const manager=createFeedManager({now:()=>now,idleMs:60000,start:async()=>{starts++;return{stop:()=>stops++};}});
 assert.equal(manager.count(),0);
 const [a,b]=await Promise.all(Array.from({length:100},()=>manager.get('same',{})));
 assert.equal(a,b);assert.equal(starts,1);assert.equal(manager.count(),1);
 now+=59000;manager.touch('same');now+=59000;manager.sweep();assert.equal(stops,0);
 now+=2000;manager.sweep();assert.equal(stops,1);assert.equal(manager.count(),0);
 await manager.get('same',{});assert.equal(starts,2);manager.stop();
});
test('different channels have separate ingests with bounded capacity',async()=>{
 const manager=createFeedManager({maxFeeds:2,start:async()=>({stop(){}})});
 await Promise.all([manager.get('one',{}),manager.get('two',{})]);
 assert.equal(manager.count(),2);await assert.rejects(manager.get('three',{}),/capacity/);manager.stop();
});

test('larger configured capacity serves more than eight distinct channels and reclaims idle slots',async()=>{
 let time=0,starts=0,stops=0;
 const manager=createFeedManager({maxFeeds:24,idleMs:30000,now:()=>time,start:async()=>{starts++;return {stop(){stops++;}};}});
 await Promise.all(Array.from({length:24},(_,i)=>manager.get('channel-'+i,{})));
 assert.equal(starts,24);await assert.rejects(manager.get('overflow',{}),/capacity/);
 time=31000;manager.sweep();assert.equal(stops,24);await manager.get('new-channel',{});assert.equal(manager.count(),1);manager.stop();
});
import http from 'node:http';
import {once} from 'node:events';
import {sendRestreamResponse,streamRestreamInput} from './local-restream.mjs';

async function responseTestServer(fetcher){
 const server=http.createServer(async(req,res)=>{
  if(req.url==='/healthz')return sendRestreamResponse(res,200,'healthy');
  try{await streamRestreamInput(res,'https://iptv.pxxl.pro/stream/gb/test.ts',{fetcher});}
  catch{sendRestreamResponse(res,502,'Channel unavailable');}
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 return {server,url:`http://127.0.0.1:${server.address().port}`,close:async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
}
test('upstream failure after video starts closes only that response; backend remains available',async()=>{
 const app=await responseTestServer(async()=>new Response(new ReadableStream({start(controller){controller.enqueue(new Uint8Array([71,0,0,0]));setTimeout(()=>controller.error(Error('upstream interrupted')),30);}})));
 try{const response=await fetch(app.url);assert.equal(response.status,200);await assert.rejects(response.arrayBuffer());assert.equal(await (await fetch(app.url+'/healthz')).text(),'healthy');}finally{await app.close();}
});
test('client disconnect aborts upstream download without crashing the server',async()=>{
 let signal,cancelled=false;
 const app=await responseTestServer(async(_url,_redirects,options)=>{signal=options.signal;return new Response(new ReadableStream({start(controller){controller.enqueue(new Uint8Array([71,0,0,0]));},cancel(){cancelled=true;}}));});
 try{const controller=new AbortController();const response=await fetch(app.url,{signal:controller.signal});await response.body.getReader().read();controller.abort();for(let i=0;i<30&&!signal.aborted;i++)await new Promise(r=>setTimeout(r,10));assert(signal.aborted);assert(cancelled);assert.equal((await fetch(app.url+'/healthz')).status,200);}finally{await app.close();}
});
test('failure before headers returns 502 and sending a second error after headers cannot throw',async()=>{
 const app=await responseTestServer(async()=>{throw Error('upstream unavailable');});
 try{assert.equal((await fetch(app.url)).status,502);assert.equal((await fetch(app.url+'/healthz')).status,200);}finally{await app.close();}
 const server=http.createServer((_req,res)=>{res.writeHead(200);res.write('video');assert.doesNotThrow(()=>sendRestreamResponse(res,502,'error'));});server.listen(0,'127.0.0.1');await once(server,'listening');
 try{await fetch(`http://127.0.0.1:${server.address().port}`).then(r=>r.text()).catch(()=>{});}finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});
