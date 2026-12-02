import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDaddySchedule, matchDaddyEvent, sameChannel, matchesIptvEvent } from './daddy-matching.js';
const html = `<div class="schedule__dayTitle">Friday 30th Oct 2026 - Schedule Time UK GMTT</div><div class="schedule__catHeader"><div class="card__meta">All Soccer Events ⚽</div></div><div class="schedule__event"><span data-time="18:00"></span><span class="schedule__eventTitle">France - Ligue 1 : Le Havre 🇫🇷 vs PSG 🇫🇷</span><a href="/watch.php?id=425">beIN SPORTS USA</a><a href="/watch.php?id=2">Event SD Stream</a></div>`;

test('Copa broadcasters match Pengu Movistar aliases without merging distinct feeds',()=>{
 assert.equal(sameChannel('M+ LALIGA TV 2','ES: M+ LaLiga 2'),true);
 assert.equal(sameChannel('M+ LALIGA TV','ES: M+ LaLiga ᶠᵁᴸᴸ ᴴᴰ'),true);
 assert.equal(sameChannel('M+ LALIGA TV 2','ES: MOVISTAR LALIGA 2 ᴴᴰᴿ ( SOLO EVENTOS)'),true);
 assert.equal(sameChannel('Match TV Russia','RU: MATCH TV'),true);
 assert.equal(sameChannel('M+ LALIGA TV 2','ES: MOVISTAR LALIGA 3 SD'),false);
 assert.equal(sameChannel('M+ LALIGA TV','ES: LALIGA TV HYPERMOTION HD'),false);
});
test('USA Network regional feed labels match without merging other NBC broadcasters',()=>{
 assert.equal(sameChannel('USA Network','US: USA NETWORK EAST HD'),true);
 assert.equal(sameChannel('USA Network','USA: USA NETWORK HD [WEST]'),true);
 assert.equal(sameChannel('USA Network','US: NBC USA NETWORK (EAST) RAW'),true);
 assert.equal(sameChannel('USA Network','US: NBC UNIVERSO HD'),false);
});

test('broadcast team aliases match European fixtures while preserving both teams and date',()=>{
 const start=Date.UTC(2026,10,3,20);
 for(const [home,away,actualHome,actualAway] of [['Manchester United','AS Roma','Manchester United','Roma'],['Galatasaray','VfB Stuttgart','Galatasaray','Stuttgart'],['Atletico Madrid','Bayern Munich','Atlético Madrid','Bayern München'],['Bodoe/Glimt','Lille','Bodø / Glimt','Lille']]){
  const fixture={home,away,sport:'football',start};
  const event={name:`UEFA Champions League : ${actualHome} vs ${actualAway}`,sport:'football',timestamp:start,channels:[{name:'TNT Sports 1 UK'}]};
  assert.ok(matchDaddyEvent([event],fixture),`${home} vs ${away}`);
  assert.equal(matchDaddyEvent([event],{...fixture,home:'Other home',away:'Other opponent'}),null);
  assert.equal(matchDaddyEvent([event],{...fixture,start:start+86400000}),null);
 }
});

test('football event markers identify league-specific schedule categories',()=>{
 const schedule=html.replace('All Soccer Events ⚽','England - Championship').replace('France - Ligue 1 :','⚽ England - Championship :');
 assert.equal(parseDaddySchedule(schedule)[0].sport,'football');
});
test('matches both teams, PSG alias, sport and date without retaining generic event streams', () => {
  const events = parseDaddySchedule(html), fixture = { home:'Le Havre', away:'Paris Saint-Germain', sport:'football', start:Date.UTC(2026,9,30,18) };
  assert.equal(matchDaddyEvent(events, fixture).channels.length, 1);
  assert.equal(matchDaddyEvent(events, {...fixture, home:'Nantes',away:'Rennes'}), null);
  assert.equal(matchDaddyEvent(events, {...fixture, start:fixture.start+86400000}), null);
  assert.equal(matchDaddyEvent(events, {...fixture, sport:'basketball'}), null);
});
test('channel comparison preserves country and channel number while ignoring quality', () => {
  assert.equal(sameChannel('beIN SPORTS USA', 'US: BEIN SPORTS HD'), true);
  assert.equal(sameChannel('Sport TV2 Portugal', 'PT: SPORT TV 2 FHD'), true);
  assert.equal(sameChannel('Sky Sports 1 UK', 'UK: SKY SPORTS 2 HD'), false);
  assert.equal(sameChannel('beIN SPORTS USA', 'FR: BEIN SPORTS HD'), false);
  assert.equal(sameChannel('Sky Sport Austria 1', 'AT: SKY SPORT AUSTRIA 1 4K'), true);
  assert.equal(sameChannel('Arena Sport 8 Serbia', 'SR: ARENA SPORT 8 RAW'), true);
});
test('team aliases reject fixtures with neither team matching', () => {
  const events = [{ name:'Austria - Bundesliga : Grazer AK vs Hartberg', sport:'football', timestamp:1793385000000, channels:[{name:'Sky Sport Austria 1'}] }];
  const fixture = {home:'Grazer AK',away:'TSV Hartberg',sport:'football',start:1793385000000};
  assert.ok(matchDaddyEvent(events, fixture));
  assert.equal(matchDaddyEvent(events, {...fixture,home:'Austria Wien',away:'Salzburg'}), null);
});

test('one-team fallback accepts home or away within 30 minutes, prioritizes full matches and rejects ambiguity',()=>{
 const start=Date.UTC(2026,10,4,20),fixture={home:'Manchester United',away:'Roma alternate label',sport:'football',start};
 const event={name:'UEFA Champions League : Manchester United vs Roma',sport:'football',timestamp:start+30*60000,channels:[{name:'TNT Sports 1 UK'}]};
 assert.ok(matchDaddyEvent([event],fixture));
 assert.ok(matchDaddyEvent([event],{...fixture,home:'Roma alternate label',away:'Manchester United'}));
 assert.equal(matchDaddyEvent([{...event,timestamp:event.timestamp+1}],fixture),null);
 assert.equal(matchDaddyEvent([{...event,sport:'basketball'}],fixture),null);
 assert.equal(matchDaddyEvent([event],{...fixture,unknownStart:'true'}),null);
 const conflict={...event,name:'Manchester United vs Liverpool',channels:[{name:'Wrong broadcast'}]};
 assert.equal(matchDaddyEvent([event,conflict],fixture),null);
 const exact={...event,name:'Manchester United vs Roma alternate label',timestamp:start,channels:[{name:'Correct broadcast'}]};
 assert.deepEqual(matchDaddyEvent([event,conflict,exact],fixture).channels,exact.channels);
 const duplicate={...event,name:'Roma vs Manchester United',channels:[{name:'TNT Sports 2 UK'}]};
 assert.equal(matchDaddyEvent([event,duplicate],fixture).channels.length,2);
 assert.equal(matchDaddyEvent([{...event,name:'Manchester United vs Roma U19'}],fixture),null);
 assert.equal(matchDaddyEvent([{...event,name:'Manchester United Women vs Roma'}],fixture),null);
});
test('overnight NBA events belong to the next calendar day, including month boundaries', () => {
  const night = html.replace('Friday 30th Oct 2026','Saturday 31st Oct 2026').replace('All Soccer Events ⚽','NBA').replace('18:00','02:00').replace('France - Ligue 1 : Le Havre 🇫🇷 vs PSG 🇫🇷','NBA : Phoenix Suns vs Denver Nuggets');
  const [event] = parseDaddySchedule(night);
  assert.equal(event.timestamp, Date.UTC(2026,10,1,2));
  assert.ok(matchDaddyEvent([event], {home:'Phoenix Suns',away:'Denver Nuggets',sport:'basketball',start:Date.UTC(2026,10,1,2)}));
});
test('name matching tolerates an overnight delay and selects the closest occurrence', () => {
  const start=Date.UTC(2026,9,31,1);
  const event={name:'NBA : Phoenix Suns vs Denver Nuggets',sport:'basketball',timestamp:start-3*3600000,channels:[{name:'Altitude USA'}]};
  const next={...event,timestamp:start+86400000,channels:[{name:'Different broadcast'}]};
  const fixture={home:'Phoenix Suns',away:'Denver Nuggets',sport:'basketball',start};
  assert.deepEqual(matchDaddyEvent([next,event],fixture).channels,[{name:'Altitude USA'}]);
  assert.equal(matchDaddyEvent([next],fixture),null);
});

test('West Ham broadcast aliases and event metadata resolve without matching another opponent', () => {
  assert.equal(sameChannel('CBS Sports Golazo', 'PRIME: CBS SPORTS GOLAZO NETWORK'), true);
  assert.equal(sameChannel('CBS Sports Golazo', 'RK: CBS SPORTS GOLAZO NETWORK'), true);
  const fixture={home:'West Ham United',away:'West Bromwich Albion',sport:'football',start:Date.UTC(2026,9,31,15)};
  assert.equal(matchesIptvEvent('English Football League: West Ham United vs West Bromwich Albion @ Oct 31 10:30 AM :Paramount+ 06',fixture),true);
  assert.equal(matchesIptvEvent('West Ham vs West Brom @ Oct 31 3:50 PM :Viaplay DK 28',fixture),true);
  assert.equal(matchesIptvEvent('West Ham vs Liverpool @ Oct 31 3:50 PM :Viaplay DK 28',fixture),false);
});


test('Olympiacos and AC Milan match the playlist event aliases without selecting Inter',()=>{
 const fixture={home:'Olympiacos',away:'AC Milan',sport:'football',start:Date.UTC(2026,10,26,17,45)};
 assert.equal(matchesIptvEvent('Live | Olympiakos vs. AC Milan | all | CA: SOCCER PPV 11',fixture),true);
 assert.equal(matchesIptvEvent('Next | Olympiakos Piraeus vs Milan || Arabic | 26-11-2026 | 17:10 (GMT)',fixture),true);
 assert.equal(matchesIptvEvent('Live | Olympiakos vs Inter Milan | all',fixture),false);
});
