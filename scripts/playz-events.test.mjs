import test from 'node:test';import assert from 'node:assert/strict';
import {createPlayzEvents,streamChannelName} from './playz-events.mjs';
const manifest='https://cncverse.dpdns.org/u/p_test/manifest.json';
const id='cnc:'+Buffer.from('PlayZTVLiveEvents::'+JSON.stringify({eventId:1,eventInfo:{teamA:'Home',teamB:'Away',eventCat:'Football',startTime:'2026-12-17T20:00:00Z'}})).toString('base64');
test('extracts actual channel label rather than provider wrapper',()=>{assert.equal(streamChannelName({name:'PlayZTVProvider',title:'🍿 Match\n🏷️ SKY SPORTS MAIN EVENT SD\n🎞️ Auto'}),'SKY SPORTS MAIN EVENT SD');assert.equal(streamChannelName({name:'Willow HD'}),'Willow HD');});
test('lists separate channels, plays selected feed, and rejects unrelated channel IDs',async()=>{
 let requests=0;
 const api=createPlayzEvents({manifest:()=>manifest,request:async url=>{requests++;return new Response(JSON.stringify(url.includes('/catalog/')?{metas:[{id,name:'🔴 Home vs Away'}]}:{streams:[{name:'PlayZTVProvider',title:'🏷️ Willow HD',url:'http://13.140.224.57:8095/d/live.m3u8?t=one'},{name:'PlayZTVProvider',title:'🏷️ Sky Cricket',url:'http://13.140.224.57:8095/d/live.m3u8?t=two'}]}));}});
 const [event]=await api.catalog();assert.equal(requests,1);
 const lineup=await api.lineup(event);assert.deepEqual(lineup.channels.map(c=>c.name),['Willow HD','Sky Cricket']);assert.equal(lineup.playbackAvailableAt,undefined);assert.ok(lineup.channels.every(c=>!c.url));
 let selected;const result=await api.play(event.key,lineup.channels[1].id,async ({url})=>{selected=url;return {path:'/test'};});assert.equal(selected,'http://13.140.224.57:8095/d/live.m3u8?t=two');assert.equal(result.name,'Sky Cricket');assert.equal(await api.play(event.key,'0'.repeat(24),()=>{}),null);assert.equal(requests,2);
});
