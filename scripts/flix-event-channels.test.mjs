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
  if(url.includes('/catalog/'))return Response.json({metas:[{id:'essential:v2:fixture',name:'Velez - Independiente'},{id:'essential:v2:wrong',name:'Velez - River Plate'}]});
  assert(url.endsWith('/stream/tv/essential%3Av2%3Afixture.json'));
  return Response.json({streams:[{title:'SR: ARENA PREMIUM 2 RAW · LIVE',url:'https://must-not-open.test/video.m3u8'},{title:'IT: SPORT HEVC',url:'https://must-not-open.test/other.m3u8'}]});
 }});
 assert.deepEqual(await lookup(fixture),['SR: ARENA PREMIUM 2 RAW']);await lookup(fixture);assert.equal(calls.length,2);
});
