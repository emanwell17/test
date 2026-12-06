import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePlaylist,providerPlaylistUrls,playlistIndex,prepareFixture,createPlaybackResolver} from './daily-channel-core.mjs';

test('dedicated CNCverse event feeds match the actual F1 session without a schedule listing',()=>{
 const fixture={home:'Abu Dhabi Grand Prix Practice 3',away:'',competition:'Formula 1',sport:'motor-sports',start:Date.UTC(2026,11,5,10,30)};
 const index=playlistIndex([
  {id:'practice-3',provider:'Clown IPTV',name:'PPV: APPLE TV F1 [Formula 1: Abu Dhabi: Practice 3 (2026-12-05 05:10:00)]'},
  {id:'practice-2',provider:'Clown IPTV',name:'PPV: APPLE TV F1 [Formula 1: Abu Dhabi: Practice 2 (2026-12-04 07:40:00)]'},
  {id:'warmup',provider:'Clown IPTV',name:'PPV: APPLE TV F1 [Formula 1: Weekend Warm_Up _ Abu Dhabi Grand Prix (2026-12-05 09:25:00)]'},
 ]);
 assert.deepEqual(prepareFixture(fixture,[],index,{eventFallback:false,eventFeeds:true}).channels.map(c=>c.id),['practice-3']);
 assert.deepEqual(prepareFixture({...fixture,home:'Abu Dhabi Grand Prix'},[],index,{eventFallback:false,eventFeeds:true}).channels,[]);
});

test('upstream failure invalidates the shared selected session without changing channel identity',async()=>{
 let calls=0;const reference={id:'same-channel',name:'UK: SKY SPORTS',url:'metadata'};
 const resolve=createPlaybackResolver({resolveSource:async(url,channel)=>{assert.equal(url,reference.url);assert.equal(channel,reference);return 'source-'+(++calls);},createSession:async url=>({url,expiresAt:Date.now()+600000})});
 assert.equal((await resolve(reference)).url,'source-1');assert.equal((await resolve(reference)).url,'source-1');
 resolve.invalidate(reference.id);assert.equal((await resolve(reference)).url,'source-2');assert.equal(calls,2);
});
test('daily preparation stores stable channel addresses and keeps country and number distinct',()=>{
 const url='https://live.flixnest.app/u/fixture.strong/live/stream/strongvaulttv%3Achannel%3A1.m3u8';
 const refs=parsePlaylist(`#EXTM3U\n#EXTINF:-1,Strong8K · PL: CANAL+ SPORT 3 ᴿᴬᵂ\n${url}\n#EXTINF:-1,Wrong\nhttps://example.com/a.m3u8`);
 assert.equal(refs.length,1);assert.equal(refs[0].url,url);
 const fixture={home:'Gornik Zabrze',away:'Legia Warszawa',sport:'football',start:1793388600000};
 const events=[{name:'Poland : Górnik Zabrze vs Legia Warszawa',sport:'football',timestamp:fixture.start,channels:[{name:'Canal+ Sport 3 Poland'},{name:'Canal+ Sport 2 Poland'}]}];
 const prepared=prepareFixture(fixture,events,playlistIndex(refs));
 assert.equal(prepared.channels.length,1);assert.equal(prepared.channels[0].url,url);
});
test('playback waits for selection, coalesces concurrent viewers and renews near expiry',async()=>{
 let time=1000, resolutions=0,sessions=0;
 const resolve=createPlaybackResolver({now:()=>time,resolveSource:async url=>{resolutions++;return url+'?token=fresh';},createSession:async()=>({url:'http://relay/test',expiresAt:time+600000,serial:++sessions})});
 assert.equal(resolutions,0);
 const ref={id:'channel',url:'https://stored/channel'};
 const [a,b]=await Promise.all([resolve(ref),resolve(ref)]);
 assert.equal(resolutions,1);assert.deepEqual(a,b);
 await resolve(ref);assert.equal(resolutions,1);
 time+=550000;await resolve(ref);assert.equal(resolutions,2);assert.equal(sessions,2);
});

test('provider labels survive parsing and sibling providers are restricted to the configured account',()=>{
 const playlist='https://live.flixnest.app/u/fixture.strong/live/playlist.m3u8';
 const text=['strong','dino','trex','dream','cloud'].map((p,i)=>`#EXTINF:-1,${['Strong8K','DINO','Trex','Dream 4K','Neo 4K Pro'][i]} · UK: SPORT HD
https://live.flixnest.app/u/fixture.${p}/live/stream/${i}.m3u8`).join('\n');
 const entries=parsePlaylist(text,playlist);
 assert.deepEqual(entries.map(e=>e.provider),['Strong8K','DINO','Trex','Dream 4K','Neo 4K Pro']);
 assert(entries.every(e=>e.name==='UK: SPORT HD'));
 assert.equal(parsePlaylist(text.replaceAll('fixture.','stranger.'),playlist).length,0);
});

test('Strong-only configuration expands to the five verified feeds for the same account',()=>{
 const urls=providerPlaylistUrls('https://live.flixnest.app/u/fixture.strong/live/playlist.m3u8');
 assert.equal(urls.length,5);assert.deepEqual(urls.map(u=>new URL(u).pathname.split('/')[2]),['fixture.strong','fixture.trex','fixture.dream','fixture.dino','fixture.cloud']);
});

test('DaddyLive-only mode excludes provider event guesses and supports fight broadcasters',()=>{
 const fixture={home:'Test Home',away:'Test Away',sport:'fight',start:Date.now()};
 const entries=[{id:'event',name:'Test Home vs Test Away',url:'https://example.com/event'}, {id:'broadcast',name:'UK: TNT SPORTS 1 HD',url:'https://example.com/channel'}];
 const index=playlistIndex(entries);
 assert.equal(prepareFixture(fixture,[],index,{eventFallback:false}).channels.length,0);
 const events=[{name:'Test Home vs Test Away',sport:'fight',timestamp:fixture.start,channels:[{name:'TNT Sports 1 UK'}]}];
 assert.deepEqual(prepareFixture(fixture,events,index,{eventFallback:false}).channels.map(c=>c.id),['broadcast']);
});
test('Premier League lineup chooses low-bitrate English feeds and excludes other languages',async()=>{
 const {premierEnglishChannels,matchChannelLineup}=await import('./daily-channel-core.mjs');const fixture={sport:'football',competition:'Premier League',country:'England'};const channels=[{id:'spanish',name:'US: UNIVERSO SD',bitrateMbps:0.5},{id:'french',name:'CA: RDS',bitrateMbps:0.6},{id:'uk',name:'UK: SKY SPORTS MAIN EVENT SD',bitrateMbps:1.6},{id:'us',name:'US: USA NETWORK HD',bitrateMbps:1.7},{id:'premium',name:'NZ: SKY SPORT 3 UHD',locked:true,bitrateMbps:3.1},{id:'australia',name:'AU: STAN SPORT BG 27',bitrateMbps:2}];assert.deepEqual(matchChannelLineup(premierEnglishChannels(fixture,channels)).map(c=>c.id),['uk','us','premium']);assert.equal(premierEnglishChannels({...fixture,competition:'LaLiga'},channels),channels);
});
