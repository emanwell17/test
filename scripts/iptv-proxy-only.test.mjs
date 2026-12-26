import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('proxy-only mode caches populated HUHU lineups and retries empty ones',async({mock})=>{
 const directory=await mkdtemp(join(tmpdir(),'scorezone-proxy-test-'));
 const start=Date.now()+3600000;
 let lateListing=false;
 const upstream=http.createServer((req,res)=>{
  res.setHeader('Content-Type','application/json');
  if(req.url==='/epg.xml'){
   const stamp=t=>new Date(t).toISOString().slice(0,19).replace(/\D/g,'')+' +0000';
   const programme=(channel,title)=>`<programme channel="${channel}" start="${stamp(start)}" stop="${stamp(start+7200000)}"><title>${title}</title></programme>`;
   res.end(`<tv>${programme('huhu-test','Manchester City vs Hull City')}${programme('huhu-test','Arsenal vs Chelsea')}${programme('huhu-extra','Arsenal vs Chelsea')}${lateListing?programme('huhu-extra','Arsenal vs Liverpool'):''}</tv>`);
   return;
  }
  if(req.url==='/api/channels.json'){
   const names=['UK Sports HD','Sports 2','Sports 3','Sports 4','Sports 5 4K','Extra Sports'];
   res.end(JSON.stringify({channels:names.map((name,i)=>({src:'huhu',name,group:'United Kingdom',tvgId:i===0?'huhu-test':i===5?'huhu-extra':undefined,
    sources:[{label:name,url:`/hu/huhu${i}/master.m3u8`}]}))}));
   return;
  }
  assert.equal(req.url,'/api/events.json');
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
  assert.equal(result.channels.length,6);
  assert.equal(result.channels[5].name,'Extra Sports');
  const {iptvProxyChannels}=await import('./iptv-hls-source.mjs');
  assert.ok((await iptvProxyChannels(fixture)).every(channel=>new URL(channel.url).pathname.startsWith('/hu/')));
  assert.equal(result.channels[4].locked,true);
  assert.equal(result.playbackAvailableAt,start-5*60000);
  const {playDailyChannel}=await import('./daily-channels.mjs');
  await assert.rejects(playDailyChannel(result.key,result.channels[0].id),
   error=>error.status===425&&error.playbackAvailableAt===start-5*60000);
  const {fixtureIdentity}=await import('../shared/admin-catalog.js');
  const {updateAdminSettings}=await import('./admin-store.mjs');
  const firstChannel=result.channels[0];
  await updateAdminSettings(settings=>{
   settings.streams[fixtureIdentity(fixture)]={[firstChannel.id]:{enabled:false}};
  });
  const edited=await listDailyChannels({...fixture,eventId:'livescore-event-id'});
  assert.equal(edited.key,result.key);
  assert.equal(edited.channels.some(channel=>channel.id===firstChannel.id),false);
  await updateAdminSettings(settings=>{delete settings.streams[fixtureIdentity(fixture)];});
  assert.deepEqual((await listDailyChannels(fixture)).channels,result.channels);
  const unmatched=await listDailyChannels({...fixture,away:'Liverpool'});
  assert.equal(unmatched.complete,true);
  assert.deepEqual(unmatched.channels,[]);
  const guideOnly=await listDailyChannels({...fixture,home:'Manchester City',away:'Hull City'});
  assert.deepEqual(guideOnly.channels.map(channel=>channel.name),['UK Sports HD']);
  const formerPpvFixture=await listDailyChannels({...fixture,eventId:'ppv:0123456789abcdef01234567'});
  assert.deepEqual(formerPpvFixture.channels.map(channel=>channel.name),result.channels.map(channel=>channel.name));
  const observedAt=Date.now();
  lateListing=true;
  assert.deepEqual((await listDailyChannels({...fixture,away:'Liverpool'})).channels,[]);
  mock.method(Date,'now',()=>observedAt+5*60000+1000);
  assert.deepEqual((await listDailyChannels({...fixture,away:'Liverpool'})).channels.map(channel=>channel.name),['Extra Sports']);
  assert.deepEqual((await listDailyChannels(fixture)).channels,result.channels);
  let checks=0, checking=true;
  const screenFeeds=(channels,options)=>{
   checks++;
   assert.equal(options.waitForChecks,true);
   assert.equal(options.metadataOnly,false);
   return {checking,channels:channels.map((channel,index)=>({...channel,bitrateMbps:index+1}))};
  };
  const pending=await listDailyChannels(fixture,{screenFeeds});
  assert.equal(pending.complete,false);
  assert.deepEqual(pending.channels,[]);
  checking=false;
  const pinned=await listDailyChannels(fixture,{screenFeeds});
  assert.equal(pinned.complete,true);
  assert.equal(pinned.channels.length,3);
  const changedScreen=()=>{throw Error('A same-day lineup must not run screening again');};
  assert.deepEqual((await listDailyChannels(fixture,{screenFeeds:changedScreen})).channels,pinned.channels);
  assert.equal(checks,2);
 }finally{
  await new Promise(resolve=>upstream.close(resolve));
  await new Promise(resolve=>setTimeout(resolve,150));
  await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});
 }
});
