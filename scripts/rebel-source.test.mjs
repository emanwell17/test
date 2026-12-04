import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {parseRebelPlaylist,parseRebelGuide,xmltvTime,guideChannels,createRebelSource,rebelMediaUrl,rebelSportsChannels} from './rebel-source.mjs';
const playlist='#EXTM3U\n#EXTINF:-1 tvg-id="gb-sky" tvg-country="GB" tvg-name="Sky Sports Main Event",Sky\nhttps://iptv.pxxl.pro/stream/gb/sky-sports-main-event.ts\n';
const xml='<tv><programme channel="gb-sky" start="20261203203000 +0100" stop="20261203234500 +0100"><title>Live PL: Spurs v Fulham</title></programme></tv>';
const fixture={home:'Tottenham Hotspur',away:'Fulham',sport:'football',start:Date.parse('2026-12-03T20:00:00Z')};
test('sports section prefers the correct league and requires both teams in the guide',()=>{
 const start=Date.UTC(2026,11,4,1);
 const origin='https://iptv.pxxl.pro/stream/';
 const entries=[
  {epgId:'sports',group:'Sports',url:origin+'us/espn.ts',name:'ESPN'},
  {epgId:'nba',group:'NBA',url:origin+'league-nba-1.ts',name:'NBA 1'},
  {epgId:'nfl',group:'NFL',url:origin+'league-nfl-1.ts',name:'NFL 1'},
  {epgId:'wrong',group:'NBA',url:origin+'league-nba-2.ts',name:'NBA 2'},
 ];
 const programmes=entries.map(({epgId})=>({channel:epgId,start,stop:start+7200000,
  title:epgId==='wrong'?'Lakers vs Spurs':'Celtics vs Knicks'}));
 assert.deepEqual(rebelSportsChannels({sport:'basketball',home:'Boston Celtics',away:'New York Knicks',start},
  {entries,programmes}).map(c=>c.epgId),['nba','sports']);
});
test('playlist retains exact XMLTV identity and country; rejects external and malformed stream targets',()=>{const [c]=parseRebelPlaylist(playlist);assert.equal(c.epgId,'gb-sky');assert.equal(c.name,'UK: Sky Sports Main Event');assert.equal(c.provider,'Rebel IPTV');assert.equal(rebelMediaUrl('https://iptv.pxxl.pro/stream/league-nba-1.ts'),'https://iptv.pxxl.pro/stream/league-nba-1.ts');for(const u of ['http://iptv.pxxl.pro/stream/gb/sky.ts','https://evil.test/stream/gb/sky.ts','https://iptv.pxxl.pro/stream/gb/sky.ts?url=x'])assert.equal(rebelMediaUrl(u),null);assert.equal(parseRebelPlaylist(playlist.replace('iptv.pxxl.pro/stream','evil.test/stream')).length,0);});
test('guide matches aliases and timezone, rejects unrelated teams, dates and highlights',()=>{const data={entries:parseRebelPlaylist(playlist),programmes:parseRebelGuide(xml)};assert.equal(xmltvTime('20261203203000 +0100'),Date.parse('2026-12-03T19:30:00Z'));assert.equal(guideChannels(fixture,data).length,1);assert.equal(guideChannels({...fixture,away:'Chelsea'},data).length,0);assert.equal(guideChannels({...fixture,start:fixture.start+86400000},data).length,0);assert.equal(guideChannels(fixture,{...data,programmes:parseRebelGuide(xml.replace('Live PL:','Highlights:'))}).length,0);});
test('description matches require both teams and exact guide channel ID',()=>{const programmes=parseRebelGuide(xml.replace('<title>Live PL: Spurs v Fulham</title>','<title>Live Premier League</title><desc>Tottenham Hotspur take on Fulham.</desc>'));assert.equal(guideChannels(fixture,{entries:parseRebelPlaylist(playlist),programmes}).length,1);assert.equal(guideChannels(fixture,{entries:parseRebelPlaylist(playlist).map(c=>({...c,epgId:'other'})),programmes}).length,0);});
test('daily metadata import coalesces requests, persists and serves cached data on upstream failure without touching streams',async()=>{const dir=await mkdtemp(join(tmpdir(),'sz-epg-'));try{let calls=[];let now=0;let fail=false;const fetcher=async url=>{calls.push(url);if(fail)throw Error('offline');return new Response(url.endsWith('/epg')?xml:playlist);};const load=createRebelSource({dataRoot:dir,fetcher,now:()=>now});const results=await Promise.all(Array.from({length:100},()=>load()));assert.equal(calls.length,2);assert.equal(results[0].entries.length,1);await load();assert.equal(calls.length,2);now=86400001;fail=true;assert.equal((await load({refresh:true})).entries.length,1);const restored=createRebelSource({dataRoot:dir,fetcher:async()=>{throw Error('offline');},now:()=>1});assert.equal((await restored()).entries.length,1);assert.ok(calls.every(u=>!u.includes('/stream/')));}finally{await rm(dir,{recursive:true,force:true});}});
