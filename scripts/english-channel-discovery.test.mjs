import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
test('different games discover English broadcasters and incomplete nonempty lists recover in the background',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'english-discovery-'));
 const base='https://pengu.uk/'+encodeURIComponent(JSON.stringify({auth_token:'test-only'}));
 Object.assign(process.env,{IPTV_PLAYLIST_URL:'https://live.flixnest.app/u/test.strong/live/playlist.m3u8',PLAYBACK_PROVIDER:'pengu',SCOREZONE_DATA_DIR:directory,SCOREZONE_MANAGED_BACKEND:'true',PENGU_MANIFEST_URL:base+'/manifest.json'});
 const original=globalThis.fetch,originalNow=Date.now;let time=originalNow(),sky3Calls=0;
 Date.now=()=>time;
 const start=new Date().setUTCHours(12,0,0,0);
 time=start;
 const fixtures=[{home:'Manchester City',away:'Leeds United',sport:'football',start},{home:'Newcastle United',away:'Manchester United',sport:'football',start}];
 const meta=(id,name)=>({id:'pp-live:pengutv~a1_'+id,name});
 globalThis.fetch=async value=>{
  const url=String(value);
  if(url.startsWith('https://flixnest.app/')&&url.endsWith('/manifest.json'))return Response.json({catalogs:[{type:'tv',id:'flix-live-tv-v2-trex'}]});
  if(url.startsWith('https://flixnest.app/')&&url.includes('/catalog/'))return Response.json({metas:fixtures.flatMap((f,i)=>[{id:'event:'+i+'a',name:`Next | ${f.home} vs ${f.away} | FR: CANAL+ LIVE 3 FHD`},{id:'event:'+i+'b',name:`Next | ${f.home} vs ${f.away} | NZ: SKY SPORT ${i?5:3} HD`}])});
  if(url==='https://thedaddy.pk/'){
   const date=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',day:'numeric',month:'short',year:'numeric'}).format(start);
   return new Response(`<div class="schedule__dayTitle">${date}</div><div class="schedule__catHeader"><div class="card__meta">All Soccer Events</div></div>`+fixtures.map((f,i)=>`<div class="schedule__event"><span data-time="12:00"></span><span class="schedule__eventTitle">${f.home} vs ${f.away}</span><a href="/watch.php?id=1">Canal+ Live 3 France</a><a href="/watch.php?id=2">Sky Sport ${i?5:3} NZ</a></div>`).join(''));
  }
  assert(url.includes('/catalog/tv/pp-live-channels/'),'channel discovery must never open playback');
  const q=decodeURIComponent(url.split('/search=')[1].split('&')[0]);
  if(q==='sky sport 3'){sky3Calls++;if(sky3Calls===1)return new Response('',{status:503});return Response.json({metas:[meta(3,'NZ: SKY SPORT 3 HD')]});}
  if(q==='sky sport 5')return Response.json({metas:[meta(5,'NZ: SKY SPORT 5 HD')]});
  return Response.json({metas:q==='canal'?[meta(1,'FR: CANAL+ LIVE 3 FHD')]:[]});
 };
 try{
  const {listDailyChannels}=await import('./daily-channels.mjs');
  async function waitFor(f,predicate){let result;for(let i=0;i<150;i++){result=await listDailyChannels(f);if(predicate(result))return result;await new Promise(r=>setTimeout(r,5));}assert.fail(JSON.stringify(result));}
  const first=await waitFor(fixtures[0],r=>r.complete);assert.deepEqual(first.channels.map(c=>c.name),['FR: CANAL+ LIVE 3 FHD']);
  const second=await waitFor(fixtures[1],r=>r.complete);assert.equal(second.channels[0].name,'NZ: SKY SPORT 5 HD');
  time+=6*60000;
  const repaired=await waitFor(fixtures[0],r=>r.channels.some(c=>c.name==='NZ: SKY SPORT 3 HD'));
  assert.equal(repaired.channels[0].name,'NZ: SKY SPORT 3 HD');assert.equal(sky3Calls,2);
 }finally{globalThis.fetch=original;Date.now=originalNow;await rm(directory,{recursive:true,force:true});}
});
