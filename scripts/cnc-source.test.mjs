import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {cncChannels,cncMediaUrl,canonicalCncName,matchingCncChannels,createCncCatalog} from './cnc-source.mjs';
const meta=(name,id=1,extra={})=>({id:'cnc:'+Buffer.from('ClownIPTV::'+JSON.stringify({name,url:`https://sxcce.dpdns.org/live/${id}.m3u8`,...extra})).toString('base64'),name});
test('CNC metadata becomes stable channel references without opening playback URLs',()=>{
 const entries=cncChannels([meta('EXYU| ARENA SPORT 1 HD HR'),meta('ARG| TYC SPORTS HD',2),meta('IT| SKY SPORT UNO HEVC',3),meta('US| DSTV',4),meta('US| OTHER',5,{url:'https://evil.test/live/1.m3u8'}),meta('US| ADULT',6,{adult:true})]);
 assert.equal(entries.length,2);assert.equal(entries[0].name,'HR: ARENA SPORT 1 HD');
 assert.equal(canonicalCncName('DE| SPORT DIGITAL FUSSBALL FHD'),'DE: SPORTDIGITAL FUSSBALL FHD');
 assert.equal(canonicalCncName('ASIA-IN| STAR SPORTS 1 HINDI FHD'),'IN: STAR SPORTS 1 HINDI FHD');
 assert.equal(cncMediaUrl('https://sxcce.dpdns.org/admin'),null);assert.equal(cncMediaUrl('http://sxcce.dpdns.org/live/1.m3u8'),null);
 assert.equal(cncMediaUrl('https://sxcce.dpdns.org/live/1.m3u8?url=evil'),null);
});
test('CNC matching preserves country and channel number and rejects ambiguous regionless matches',()=>{
 const entries=cncChannels([meta('EXYU| ARENA SPORT 1 HD HR'),meta('EXYU| ARENA SPORT 1 HD SR',2),meta('ARG| TYC SPORTS HD',3),meta('DE| SPORT DIGITAL FUSSBALL FHD',4)]);
 assert.deepEqual(matchingCncChannels(['Arena Sport 1 Croatia'],entries).map(c=>c.name),['HR: ARENA SPORT 1 HD']);
 assert.equal(matchingCncChannels(['Arena Sport 1'],entries).length,0);
 assert.equal(matchingCncChannels(['Arena Sport 2 Croatia'],entries).length,0);
 assert.equal(matchingCncChannels(['ARG: TYC SPORTS RAW · LIVE'],entries).length,1);
 assert.equal(matchingCncChannels(['Sportdigital FUSSBALL'],entries).length,1);
});
test('CNC discovery coalesces requests, caches metadata and restores it after restart',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'scorezone-cnc-'));let calls=0;
 const options={manifestUrl:'https://cncverse.dpdns.org/u/'+('a'.repeat(32))+'/manifest.json',dataRoot:directory,fetcher:async url=>{calls++;assert(url.includes('/catalog/tv/cnc_ClownIPTV_tv/'));return Response.json({metas:[meta('UK| TNT SPORTS 1 HD')]});}};
 try{const get=createCncCatalog(options);await Promise.all([get(),get()]);assert.equal(calls,10);await get();assert.equal(calls,10);await createCncCatalog(options)();assert.equal(calls,10);await get({refresh:true});assert.equal(calls,10);}finally{await rm(directory,{recursive:true,force:true});}
});

test('CNC PPV event labels preserve the show title for direct event matching',async()=>{
 const {playlistIndex,prepareFixture}=await import('./daily-channel-core.mjs');
 const entries=cncChannels([meta('PPV| LIVE EVENT 01 [5pm WWE Survivor Series War Games]',53504),meta('US| ESPN+ 349 [WWE Survivor Series WarGames 2026 Post Show]',349)]);
 const result=prepareFixture({home:'WWE Survivor Series WarGames 2026',away:'',sport:'fight',eventId:'survivor',start:Date.now()},[],playlistIndex(entries));
 assert.equal(result.channels.length,1);assert(result.channels[0].name.startsWith('PPV: LIVE EVENT 01'));
});

test('Arena Premium number order matches while preserving Serbian region',()=>{const entries=cncChannels([meta('EXYU| ARENA 2 PREMIUM FHD SR'),meta('EXYU| ARENA 2 PREMIUM FHD BIH',2)]);assert.deepEqual(matchingCncChannels(['SR: ARENA PREMIUM 2 RAW'],entries).map(c=>c.name),['RS: ARENA 2 PREMIUM FHD']);});

test('CNC searches persist hits and misses, coalesce callers, and limit hourly remote work',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'scorezone-cnc-budget-'));let calls=0,time=Date.now();
 const options={manifestUrl:'https://cncverse.dpdns.org/u/'+('b'.repeat(32))+'/manifest.json',dataRoot:directory,now:()=>time,fetcher:async url=>{calls++;return Response.json({metas:url.includes('search=absent')||url.includes('search=missing')?[]:[meta('UK| TNT SPORTS 1 HD')]});}};
 try{
  const get=createCncCatalog(options);await get();const initial=calls;
  await Promise.all(Array.from({length:20},()=>get.search('tnt')));assert.equal(calls,initial+1);
  await get.search('absent');assert.equal(calls,initial+2);
  const restored=createCncCatalog(options);await restored.search('tnt');await restored.search('absent');assert.equal(calls,initial+2);
  for(let i=0;i<65;i++)await get.search('missing'+i);
  assert.equal(calls,initial+52);
  await get.search('premier league',{priority:true});assert.equal(calls,initial+53);
  time+=31*60000;await get.search('absent');assert.equal(calls,initial+53);
  time+=31*60000;await get.search('absent');assert.equal(calls,initial+54);
 }finally{await rm(directory,{recursive:true,force:true});}
});

test('catalog refresh keeps valid Premier League search results and uses page zero',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'cnc-premier-'));
 let now=Date.now();
 const get=createCncCatalog({manifestUrl:'https://cncverse.dpdns.org/u/'+('b'.repeat(32))+'/manifest.json',dataRoot:directory,now:()=>now,fetcher:async url=>{
  if(url.includes('search=premier')){
   assert(url.includes('search=premier%20league&skip=0.json'));
   return Response.json({metas:[meta('ES: DAZN 36 [Tottenham - Arsenal]','101')]});
  }
  return Response.json({metas:[meta('UK| TNT SPORTS 1 HD','102')]});
 }});
 try{
  await get.search('premier league',{priority:true});
  now+=31*60000;
  const refreshed=await get({refresh:true});
  assert(refreshed.some(channel=>channel.name.includes('Tottenham - Arsenal')));
 }finally{await rm(directory,{recursive:true,force:true,maxRetries:3});}
});

test('UK and US Daddy broadcasters match regional labels and keep different feeds before variants',()=>{
 const channels=[{id:'us1',name:'US: USA NETWORK EAST HD'},{id:'us2',name:'US: USA NETWORK WEST HD'},{id:'uk1',name:'UK: SKY SPORTS MAIN EVENTS FHD'},{id:'uk2',name:'UK: SKY SPORTS MAIN EVENT 50 FPS'},{id:'uk3',name:'UK: Main Event'},{id:'foreign',name:'AU: SKY SPORTS MAIN EVENT HD'}];
 const result=matchingCncChannels(['USA Network','Sky Sports Main Event'],channels);
 assert.deepEqual(result.map(c=>c.id),['us1','uk1','us2','uk2','uk3']);
 assert.equal(matchingCncChannels(['Sky Sport 5 NZ'],[{id:'de',name:'DE: SKY SPORT 5 HD'}]).length,0);
});


test('Flixnest channel aliases match the same Clown region and number only',async()=>{
 const {matchingCncChannels}=await import('./cnc-source.mjs');const channels=[{id:'a',name:'AU: STAN SPORT BG 34 [Spurs vs Arsenal]'},{id:'b',name:'AU: STAN SPORT BG 35 [Spurs vs Arsenal]'},{id:'c',name:'UK: EPL : ARSENAL'},{id:'d',name:'US: PARAMOUNT PPV 008 [Genoa vs Torino]'}];
 assert.deepEqual(matchingCncChannels(['AU: STAN 34'],channels).map(c=>c.id),['a']);assert.deepEqual(matchingCncChannels(['UK: EPL ARSENAL'],channels).map(c=>c.id),['c']);assert.deepEqual(matchingCncChannels(['US: PARAMOUNT PPV 008'],channels).map(c=>c.id),['d']);assert.deepEqual(matchingCncChannels(['UK: STAN 34'],channels),[]);
});
test('Clown own event search accepts both teams and hyphens but rejects other opponents and dates',async()=>{
 const {matchingCncFixtureChannels}=await import('./cnc-source.mjs');const game={home:'Genoa',away:'Torino',sport:'football',start:Date.UTC(2026,11,6,11,30)};const channels=[{id:'a',name:'ES: DAZN 17 [Genoa - Torino | Serie A (2026-12-06 11:30:00)]'},{id:'b',name:'US: PRIME 34 [Genoa vs Torino (2026-12-06 11:13:00)]'},{id:'c',name:'US: PRIME 35 [Genoa vs Torino (2026-11-06 11:13:00)]'},{id:'d',name:'US: PRIME 36 [Genoa vs Milan (2026-12-06 11:13:00)]'}];
 assert.deepEqual(matchingCncFixtureChannels(game,channels).map(c=>c.id),['a','b']);
});

test('Burnley short opponent labels and dedicated Championship feed all match the fixture',async()=>{
 const {matchingCncFixtureChannels}=await import('./cnc-source.mjs');const fixture={home:'Burnley',away:'Preston North End',sport:'football',start:Date.UTC(2026,11,6,12)};
 const channels=['UK: CHAMPIONSHIP : BURNLEY','US: PRIME US 046 [Burnley vs. Preston North End (2026-12-06 11:43:00)]','CA: PRIME CA 007 [Burnley vs. Preston (2026-12-06 06:50:00)]','MX: DISNEY+ 024 [Championship de Inglaterra - Burnley vs. Preston North End (2026-12-06 11:50:00)]','BR: DISNEY+ 006 [Championship de Inglaterra - Burnley vs. Preston North End (2026-12-06 11:50:00)]'].map((name,id)=>({name,id}));assert.equal(matchingCncFixtureChannels(fixture,channels).length,5);
});
test('numbered PPV slots cannot match a different event in the same provider',async()=>{
 const {matchingCncChannels}=await import('./cnc-source.mjs');const fixture={home:'Newcastle United',away:'Sunderland',sport:'football',start:Date.UTC(2026,11,6,14)};const channels=[{id:'wrong',name:'AU: STAN SPORT BG 07 [Bournemouth v Hull City Premier League (2026-12-06 01:50:50)]'},{id:'right',name:'AU: STAN SPORT BG 27 [Newcastle v Sunderland Premier League (2026-12-07 00:00:50)]'},{id:'sky',name:'UK: SKY SPORTS MAIN EVENT HD'}];
 assert.deepEqual(matchingCncChannels(['AU: STAN 07'],channels,{fixture}),[]);assert.deepEqual(matchingCncChannels(['AU: STAN 27'],channels,{fixture}).map(c=>c.id),['right']);assert.deepEqual(matchingCncChannels(['UK: SKY SPORTS MAIN EVENT'],channels,{fixture}).map(c=>c.id),['sky']);
});
