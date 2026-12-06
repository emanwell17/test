import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
test('Flixnest and independent Clown events merge without duplicate channels or video requests',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'combined-events-')),original=fetch,originalNow=Date.now;const start=Date.UTC(2026,11,6,11,30);Date.now=()=>start;
 Object.assign(process.env,{PLAYBACK_PROVIDER:'cnc',SCOREZONE_CNC_ONLY:'true',CNC_MANIFEST_URL:'https://cncverse.dpdns.org/u/'+('c'.repeat(32))+'/manifest.json',FLIXNEST_EVENT_BASE:'https://flixnest.app/flix-streams/u/test',SCOREZONE_MANAGED_BACKEND:'true',SCOREZONE_DATA_DIR:directory});
 const channel=(id,name)=>({name,id:'cnc:'+Buffer.from('ClownIPTV::'+JSON.stringify({name,url:`https://sxcce.dpdns.org/live/${id}.m3u8`})).toString('base64')});
 const initial=[channel(1,'US: PARAMOUNT PPV 008 [Genoa vs Torino (2026-12-06 07:20:00)]')];
 const extra=[channel(2,'IT: DAZN EVENTO 19 [Genoa - Torino | Serie A (2026-12-06 10:57:00)]'),channel(3,'US: PRIME US 034 [Genoa vs Torino (2026-12-06 11:13:00)]'),channel(4,'US: PRIME US 035 [Genoa vs Milan (2026-12-06 11:13:00)]'),channel(5,'US: PRIME US 036 [Genoa vs Torino (2026-11-06 11:13:00)]')];
 const calls=[];globalThis.fetch=async value=>{const url=String(value);calls.push(url);
  if(url==='https://flixnest.app/flix-streams/u/test/manifest.json')return Response.json({catalogs:[{type:'tv',id:'flix-live-tv-v2-trex'}]});
  if(url.includes('/catalog/tv/flix-live-tv-v2-trex/'))return Response.json({metas:url.toLowerCase().includes('genoa')?[{id:'live:1',name:'US (Paramount 008) | Genoa vs Torino (2026-12-06 07:20:00)'},{id:'live:2',name:'Next | Genoa - Torino | 2026-12-06 | IT: DAZN PPV 40'}]:[]});
  if(url.includes('/catalog/tv/cnc_ClownIPTV_tv/'))return Response.json({metas:url.includes('search=Genoa')?[...initial,...extra]:url.includes('search=Brest')?[channel(6,'FR: PRIME 12 [Brest vs Nantes (2026-12-06 12:30:00)]')]:url.includes('search=Chicago')?[channel(7,'US: NBA 04 [Chicago Bulls vs Boston Celtics (2026-12-06 12:30:00)]')]:initial});
  throw Error('No video or legacy matching requests allowed');
 };
 try{const {listDailyChannels,adminEventChannels}=await import('./daily-channels.mjs');const game={home:'Genoa',away:'Torino',sport:'football',start};let result;for(let i=0;i<100;i++){result=await listDailyChannels(game,{includeUnreleased:true});if(result.complete)break;await new Promise(r=>setTimeout(r,5));}
  assert.equal(result.channels.length,3);assert.equal(new Set(result.channels.map(c=>c.id)).size,3);assert(result.channels.some(c=>c.name.includes('DAZN EVENTO 19')));assert(!result.channels.some(c=>/PRIME US 03[56]/.test(c.name)));assert(result.channels.every(c=>!c.url));
  const before=calls.length;await listDailyChannels(game,{includeUnreleased:true});assert.equal(calls.length,before);
  const admin=await adminEventChannels(game);assert.equal(admin.broadcasters.flatMap(row=>row.channels).filter(c=>c.name.includes('PARAMOUNT PPV 008')).length,1);assert(admin.broadcasters.some(row=>row.name.includes('DAZN EVENTO 19')));
  const other={home:'Brest',away:'Nantes',sport:'football',start};for(let i=0;i<100;i++){result=await listDailyChannels(other,{includeUnreleased:true});if(result.complete)break;await new Promise(r=>setTimeout(r,5));}assert.equal(result.channels.length,1);assert(result.channels[0].name.includes('Brest vs Nantes'));
  const basketball={home:'Chicago Bulls',away:'Boston Celtics',sport:'basketball',start};for(let i=0;i<100;i++){result=await listDailyChannels(basketball,{includeUnreleased:true});if(result.complete)break;await new Promise(r=>setTimeout(r,5));}assert(result.channels.some(c=>c.name.includes('Chicago Bulls vs Boston Celtics')));
 assert(!calls.some(url=>url.includes('/stream/tv/')||url.includes('sxcce.dpdns.org')||url.includes('thedaddy.pk')));
 }finally{globalThis.fetch=original;Date.now=originalNow;await new Promise(r=>setTimeout(r,50));await rm(directory,{recursive:true,force:true,maxRetries:3});}
});
