import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
test('DaddyLive alone supplies automatic match channels; independent events and Flixnest are never used',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'dlhd-only-')),original=fetch,originalNow=Date.now;const start=Date.UTC(2026,11,6,12);Date.now=()=>start;
 Object.assign(process.env,{PLAYBACK_PROVIDER:'cnc',SCOREZONE_CNC_ONLY:'true',CNC_MANIFEST_URL:'https://cncverse.dpdns.org/u/'+('c'.repeat(32))+'/manifest.json',FLIXNEST_EVENT_BASE:'https://flixnest.app/flix-streams/u/must-not-read',SCOREZONE_MANAGED_BACKEND:'true',SCOREZONE_DATA_DIR:directory});
 const channel=(id,name)=>({name,id:'cnc:'+Buffer.from('ClownIPTV::'+JSON.stringify({name,url:`https://sxcce.dpdns.org/live/${id}.m3u8`})).toString('base64')});
 const metas=[channel(1,'UK: SKY SPORTS MAIN EVENT HD'),channel(2,'UK: SKY SPORTS FOOTBALL HD'),channel(3,'UK: TNT SPORTS 1 HD'),channel(4,'US: PRIME 034 [Genoa vs Torino (2026-12-06 12:00:00)]'),channel(5,'US: PRIME 035 [Brest vs Nantes (2026-12-06 12:00:00)]')];
 const calls=[];globalThis.fetch=async value=>{const url=String(value);calls.push(url);
  if(url==='https://thedaddy.pk/')return new Response('<div class="schedule__dayTitle">6 Dec 2026</div><div class="schedule__catHeader"><div class="card__meta">All Soccer Events</div></div><div class="schedule__event"><span data-time="12:00"></span><span class="schedule__eventTitle">Genoa vs Torino</span><a href="/watch.php?id=1">Sky Sports Main Event UK</a><a href="/watch.php?id=2">Sky Sports Football UK</a><a href="/watch.php?id=3">TNT Sports 1 UK</a></div>');
  if(url.includes('/catalog/tv/cnc_ClownIPTV_tv/'))return Response.json({metas});
  throw Error('Unexpected metadata or video request');
 };
 try{const {listDailyChannels,adminEventChannels,discoveryHealth}=await import('./daily-channels.mjs');const game={home:'Genoa',away:'Torino',sport:'football',start};let result;for(let i=0;i<100;i++){result=await listDailyChannels(game,{includeUnreleased:true});if(result.complete)break;await new Promise(r=>setTimeout(r,5));}
  assert.equal(result.channels.length,3);assert(result.channels.every(c=>!c.name.includes('PRIME')));assert.equal(discoveryHealth().matchingSource,'daddylive-only-v5');
  const screened=await listDailyChannels(game,{screenFeeds:channels=>({checking:false,channels:channels.map((c,i)=>({...c,bitrateMbps:[1.4,1.1,1.8][i]}))})});assert.equal(screened.channels.length,3);assert.deepEqual(screened.channels.map(c=>c.bitrateMbps),[1.1,1.4,1.8]);assert.equal(screened.channels.filter(c=>c.locked).length,1);
  const admin=await adminEventChannels(game);assert.equal(admin.broadcasters.length,3);assert(admin.broadcasters.every(row=>!row.name.includes('PRIME')));
  const other={home:'Brest',away:'Nantes',sport:'football',start};for(let i=0;i<100;i++){result=await listDailyChannels(other,{includeUnreleased:true});if(result.complete)break;await new Promise(r=>setTimeout(r,5));}assert.deepEqual(result.channels,[],'a direct Clown event is not a DaddyLive broadcaster match');
  assert(!calls.some(url=>url.includes('flixnest')||url.includes('sxcce.dpdns.org')||/search=(?:Genoa|Torino|Brest|Nantes)/.test(url)));
 }finally{globalThis.fetch=original;Date.now=originalNow;await new Promise(r=>setTimeout(r,50));await rm(directory,{recursive:true,force:true,maxRetries:3});}
});
