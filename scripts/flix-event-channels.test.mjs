import test from 'node:test';import assert from 'node:assert/strict';
import {matchingFlixEvent,createFlixEventLookup} from './flix-event-channels.mjs';
const fixture={home:'Velez Sarsfield',away:'CA Independiente',sport:'football',start:Date.UTC(2026,10,28,23)};
test('Flix Events matches the actual fixture and rejects commentary, replays and another opponent',()=>{
 assert(matchingFlixEvent({name:'Fudbal: Velez - Independiente'},fixture));
 assert(matchingFlixEvent({name:'Tottenham vs Arsenal'},{...fixture,home:'Tottenham Hotspur',away:'Arsenal'}));
 assert(!matchingFlixEvent({name:'Relato Velez vs Independiente'},fixture));
 assert(!matchingFlixEvent({name:'Velez - River Plate'},fixture));
 assert(!matchingFlixEvent({name:'Velez - Independiente',released:'2026-11-20T23:00:00Z'},fixture));
 assert(!matchingFlixEvent({name:'Survivor Series WarGames 2026 Post Show'},{home:'WWE Survivor Series WarGames 2026',away:'',sport:'fight'}));
});
test('Flix lookup reads event and stream metadata only, discards playback URLs and caches channel names',async()=>{
 const calls=[];const lookup=createFlixEventLookup({base:'https://flixnest.app/flix-streams/u/test',fetcher:async url=>{
  calls.push(url);
  if(url.endsWith('/manifest.json'))return Response.json({catalogs:[{type:'tv',id:'essential-live-events'}]});
  if(url.includes('/catalog/'))return Response.json({metas:[{id:'essential:v2:fixture',name:'Velez - Independiente'},{id:'essential:v2:wrong',name:'Velez - River Plate'}]});
  assert(url.endsWith('/stream/tv/essential%3Av2%3Afixture.json'));
  return Response.json({streams:[{title:'SR: ARENA PREMIUM 2 RAW · LIVE',url:'https://must-not-open.test/video.m3u8'},{title:'IT: SPORT HEVC',url:'https://must-not-open.test/other.m3u8'}]});
 }});
 assert.deepEqual(await lookup(fixture),['SR: ARENA PREMIUM 2 RAW']);await lookup(fixture);assert.equal(calls.length,4);
});


test('current Flixnest Trex catalog supplies channel labels without opening stream endpoints',async()=>{
 const calls=[];const lookup=createFlixEventLookup({base:'https://flixnest.app/flix-streams/u/test',fetcher:async url=>{
  calls.push(url);if(url.endsWith('/manifest.json'))return Response.json({catalogs:[{id:'flix-live-tv-v2-trex',type:'tv'}]});
  assert(url.includes('/catalog/tv/flix-live-tv-v2-trex/'));
  return Response.json({metas:[{id:'live:1',name:'US (Paramount 008) | Genoa vs Torino (2026-12-06 07:20:00)'},{id:'live:2',name:'Next | Genoa - Torino | Serie A | 2026-12-06 | 11:30 (GMT) | IT: DAZN PPV 40'},{id:'live:3',name:'US (Paramount 085) | Atalanta vs Genoa (2026-12-14 13:20:00)'}]});
 }});const game={home:'Genoa',away:'Torino',sport:'football',start:Date.UTC(2026,11,6,11,30)};
 assert.deepEqual(await lookup(game),['US: PARAMOUNT PPV 008','IT: DAZN PPV 40']);await lookup(game);assert.equal(calls.length,3);
});
test('inline event dates reject an old occurrence of the same fixture',()=>{
 const game={home:'Genoa',away:'Torino',sport:'football',start:Date.UTC(2026,11,6,11,30)};
 assert(!matchingFlixEvent({name:'Genoa vs Torino (2026-11-06 11:30:00)'},game));assert(!matchingFlixEvent({name:'Genoa - Torino | 06-11-2026 | 11:30 (GMT)'},game));
});
test('metadata failures are cached briefly and direct media URLs are never fetched',async()=>{
 let calls=0;const lookup=createFlixEventLookup({base:'https://flixnest.app/flix-streams/u/test',fetcher:async()=>{calls++;return new Response('',{status:429,headers:{'Retry-After':'120'}});}});
 assert.deepEqual(await lookup(fixture),[]);assert.deepEqual(await lookup(fixture),[]);assert.equal(calls,1);
});

test('both-team search finds the away club channel and coalesces repeated callers',async()=>{
 const calls=[];const lookup=createFlixEventLookup({base:'https://flixnest.app/flix-streams/u/test',fetcher:async url=>{calls.push(url);if(url.endsWith('/manifest.json'))return Response.json({catalogs:[{type:'tv',id:'flix-live-tv-v2-trex'}]});return Response.json({metas:url.includes('search=arsenal')?[{id:'club:arsenal',name:'UK| EPL ARSENAL'}]:[]});}});
 const game={home:'Tottenham Hotspur',away:'Arsenal',sport:'football',start:Date.UTC(2026,11,6,16,30)};const results=await Promise.all(Array.from({length:10},()=>lookup(game)));assert(results.every(names=>names.includes('UK: EPL ARSENAL')));assert.equal(calls.length,3);
});
