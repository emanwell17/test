import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('proxy-only mode uses event sources and never falls back for unmatched games',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'scorezone-proxy-test-'));
 const start=Date.now()+3600000;
 const upstream=http.createServer((req,res)=>{
  assert.equal(req.url,'/api/events.json');
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({events:[{name:'Arsenal vs Chelsea',category:'Soccer',start:Math.floor(start/1000),
   sources:[{label:'UK Sports HD',url:'/p/test/master.m3u8'},
    ...Array.from({length:4},(_,i)=>({label:'Sports '+(i+2)+(i===3?' 4K':''),url:'/p/test'+i+'/master.m3u8'}))]}]}));
 });
 await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
 Object.assign(process.env,{PLAYBACK_PROVIDER:'iptv-proxy',SCOREZONE_DATA_DIR:directory,
  SCOREZONE_IPTV_PROXY_ORIGIN:'http://127.0.0.1:'+upstream.address().port});
 try{
  const {listDailyChannels}=await import('./daily-channels.mjs');
  const fixture={home:'Arsenal',away:'Chelsea',sport:'football',start};
  const result=await listDailyChannels(fixture);
  assert.equal(result.channels[0].name,'UK Sports HD');
  assert.equal(result.channels[0].provider,'IPTV HLS Proxy');
  assert.equal(result.channels[0].url,undefined);
  assert.equal(result.channels.length,5);
  assert.equal(result.channels[4].locked,true);
  const unmatched=await listDailyChannels({...fixture,away:'Liverpool'});
  assert.equal(unmatched.complete,true);
  assert.deepEqual(unmatched.channels,[]);
 }finally{
  await new Promise(resolve=>upstream.close(resolve));
  await new Promise(resolve=>setTimeout(resolve,150));
  await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});
 }
});
