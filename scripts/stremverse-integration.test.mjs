import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
test('Flixnest matching uses StremVerse IPTV and viewers share the original-segment relay',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'stremverse-site-'));
 Object.assign(process.env,{IPTV_PLAYLIST_URL:'https://live.flixnest.app/u/test.strong/live/playlist.m3u8',PLAYBACK_PROVIDER:'stremverse',STREMVERSE_MANIFEST_URL:'https://stremverse1.alwaysdata.net/test-config/manifest.json',SCOREZONE_DATA_DIR:directory,SCOREZONE_MANAGED_BACKEND:'true',SCOREZONE_VIDEO_MODE:'shared',SESSION_API_KEY:'test-only'});
 const original=globalThis.fetch,originalNow=Date.now;let metadata=0,internal=0,shared=0;
 const media='https://stremverse1.alwaysdata.net/sv-s1/'+'a'.repeat(32)+'.m3u8',start=new Date().setUTCHours(12,0,0,0);Date.now=()=>start;
 globalThis.fetch=async(value,options)=>{const url=String(value);
  if(url.startsWith('https://flixnest.app/')&&url.endsWith('/manifest.json'))return Response.json({catalogs:[{type:'tv',id:'flix-live-tv-v2-trex'}]});
  if(url.startsWith('https://flixnest.app/')&&url.includes('/catalog/'))return Response.json({metas:[{id:'event:1',name:'Next | Manchester City vs Leeds United | UK: Sky Sports Main Event'},{id:'event:2',name:'Next | Manchester City vs Leeds United | UK: Sky Sports Main Event 4K'}]});
  if(url.includes('/catalog/tv/stremverse_iptv/'))return Response.json({metas:[{id:'ttv:direct_0123456789abcdef',name:'Sky Sports Main Event',genres:['English']},{id:'ttv:direct_1111111111111111',name:'Sky Sports Main Event 4K',genres:['English']}]});
  if(url==='https://thedaddy.pk/'){const date=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',day:'numeric',month:'short',year:'numeric'}).format(start);return new Response(`<div class="schedule__dayTitle">${date}</div><div class="schedule__catHeader"><div class="card__meta">All Soccer Events</div></div><div class="schedule__event"><span data-time="12:00"></span><span class="schedule__eventTitle">Manchester City vs Leeds United</span><a href="/watch.php?id=38">Sky Sports Main Event</a></div>`);}
  if(url.includes('/stream/tv/ttv%3Adirect_')){metadata++;return Response.json({streams:[{title:'S1',url:media}]});}
  if(url==='http://127.0.0.1:8791/api/sessions'){internal++;const body=JSON.parse(options.body);assert.equal(body.url,media);return Response.json({path:'/hls/test/index.m3u8',expiresAt:Math.min(Date.now()+600000,body.expiresAt||Infinity)});}
  if(url==='http://127.0.0.1:8792/api/sessions'){shared++;assert.equal(JSON.parse(options.body).sourceUrl,media);return Response.json({path:'/restream/test.ticket/index.m3u8',expiresAt:Date.now()+600000});}
  assert.fail('Unexpected host '+new URL(url).hostname);
 };
 try{const {listDailyChannels,playDailyChannel}=await import('./daily-channels.mjs');const fixture={home:'Manchester City',away:'Leeds United',sport:'football',start};let result;
  for(let i=0;i<100;i++){result=await listDailyChannels(fixture);if(result.complete)break;await new Promise(r=>setTimeout(r,5));}
  assert.equal(result.channels[0].provider,'StremVerse');assert.equal(metadata,0,'listing never opens playback');
  const viewers=await Promise.all(Array.from({length:100},()=>playDailyChannel(result.key,result.channels[0].id)));
  assert(viewers.every(s=>s.url==='https://testscore.pxxl.pro/hls/test/index.m3u8'));assert.equal(metadata,1);assert.equal(internal,1);assert.equal(shared,0);
  const locked=result.channels.find(c=>c.locked);assert(locked);
  await assert.rejects(playDailyChannel(result.key,locked.id),{status:403});assert.equal(metadata,1);
  const expiresAt=Date.now()+60000;
  const premium=await playDailyChannel(result.key,locked.id,{premium:true,expiresAt});
  assert.equal(premium.expiresAt,expiresAt);assert.equal(premium.locked,true);assert.equal(shared,0);
  const {updateAdminSettings}=await import('./admin-store.mjs');
  const {fixtureIdentity}=await import('../shared/admin-catalog.js');
  const legacyId='c'.repeat(24);
  await updateAdminSettings(settings=>{settings.streams[fixtureIdentity(fixture)]={[legacyId]:{enabled:true,locked:true,channel:{id:legacyId,name:'UK: SKY SPORTS MAIN EVENTS FHD',url:'https://pengu.uk/old/stream/tv/pp-live%3Apengutv~old.json'}}};settings.streamOrder[fixtureIdentity(fixture)]=[legacyId];});
  const remapped=await listDailyChannels(fixture);assert.equal(remapped.channels[0].name,'UK: Sky Sports Main Event');assert.equal(remapped.channels[0].provider,'StremVerse');assert.equal(remapped.channels[0].locked,true);
 }finally{globalThis.fetch=original;Date.now=originalNow;await rm(directory,{recursive:true,force:true});}
});
