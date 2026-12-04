import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {excludedCodec,streamTier} from '../shared/stream-tier.js';
const ORIGIN='https://iptv.pxxl.pro';
export function rebelMediaUrl(value){try{const u=new URL(value);return u.origin===ORIGIN&&!u.username&&!u.password&&!u.search&&!u.hash&&/^\/stream\/(?:[a-z0-9-]+\/[a-z0-9-]+|league-[a-z0-9-]+)\.ts$/.test(u.pathname)?u.href:null;}catch{return null;}}
const decode=s=>String(s||'').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&apos;|&#39;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>');
const attr=(s,k)=>decode(s.match(new RegExp('(?:^|\\s)'+k+'="([^"]*)"'))?.[1]);
const tag=(s,k)=>decode(s.match(new RegExp('<'+k+'(?:\\s[^>]*)?>([\\s\\S]*?)</'+k+'>'))?.[1]);
export function parseRebelPlaylist(text){const entries=[];let info;for(const line of text.split(/\r?\n/)){if(line.startsWith('#EXTINF:'))info=line;else if(line.trim()&&!line.startsWith('#')&&info){const url=rebelMediaUrl(line.trim()),epgId=attr(info,'tvg-id'),country=attr(info,'tvg-country'),group=attr(info,'group-title');const label=attr(info,'tvg-name')||info.slice(info.indexOf(',')+1);const name=`${country==='GB'?'UK':country||'INT'}: ${label}`;if(url&&epgId&&!excludedCodec({name})&&!/dstv/i.test(name))entries.push({id:createHash('sha256').update(url).digest('hex').slice(0,24),name,url,epgId,group,provider:'Rebel IPTV'});info=null;}}return entries;}
export function xmltvTime(s){const m=String(s).match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\s+([+-])(\d{2})(\d{2})$/);return m?Date.UTC(+m[1],+m[2]-1,+m[3],+m[4],+m[5],+m[6])-(m[7]==='+'?1:-1)*(+m[8]*60+ +m[9])*60000:NaN;}
export function parseRebelGuide(xml){const result=[];for(const m of xml.matchAll(/<programme\b([^>]*)>([\s\S]*?)<\/programme>/g)){const start=xmltvTime(attr(m[1],'start')),stop=xmltvTime(attr(m[1],'stop'));if(Number.isFinite(start)&&stop>start)result.push({channel:attr(m[1],'channel'),start,stop,title:tag(m[2],'title')+' '+tag(m[2],'sub-title'),description:tag(m[2],'desc')});}return result;}
const norm=s=>String(s||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\bman(?:chester)? (?:utd|u)\b/g,'manchester united').replace(/\bman city\b/g,'manchester city').replace(/\butd\b/g,'united').replace(/\b(fc|afc|cf|sc)\b/g,' ').replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');
const aliases={'tottenham hotspur':['tottenham','spurs'],'west ham united':['west ham'],'leeds united':['leeds'],'newcastle united':['newcastle'],'sheffield united':['sheff united'],'paris saint germain':['psg'],'milan':['ac milan']};
function variants(name,sport){const n=norm(name),v=[n,...(aliases[n]||[])];if(['basketball','hockey','american-football'].includes(sport))v.push(/(?:maple leafs|trail blazers|golden knights|red wings|blue jackets)$/.exec(n)?.[0]||n.split(' ').at(-1));return v.map(norm).filter(v=>v.length>2);}
export function guideChannels(fixture,{entries=[],programmes=[]}){if(!fixture.away)return [];const home=variants(fixture.home,fixture.sport),away=variants(fixture.away,fixture.sport);const has=(s,v)=>v.some(n=>(' '+norm(s)+' ').includes(' '+n+' '));const ids=new Set();for(const p of programmes){if(Math.abs(p.start-Number(fixture.start))>10800000||fixture.start<p.start-1800000||fixture.start>p.stop+1800000||/\b(highlights|hlts|replay|retro|classic|classics|greatest|encore)\b|match of the day/i.test(p.title))continue;if((has(p.title,home)&&has(p.title,away))||(has(p.description,home)&&has(p.description,away)))ids.add(p.channel);}return entries.filter(c=>ids.has(c.epgId)).map(c=>streamTier({...c,guideMatched:true}));}
const leagueGroups=new Map([
 ['basketball',new Set(['NBA','NCAAB'])],
 ['american-football',new Set(['NFL','NCAAF','CFL'])],
 ['hockey',new Set(['NHL'])],
 ['baseball',new Set(['MLB'])],
]);
export const usesRebelSports=sport=>leagueGroups.has(sport);
export function rebelSportsEntry(sport,entry){
 const leagues=leagueGroups.get(sport);
 return Boolean(leagues&&rebelMediaUrl(entry.url)&&String(entry.group||'').split(';').some(group=>group==='Sports'||leagues.has(group)));
}
export function rebelSportsChannels(fixture,data){
 const leagues=leagueGroups.get(fixture.sport);
 return guideChannels(fixture,{...data,entries:data.entries.filter(entry=>rebelSportsEntry(fixture.sport,entry))})
  .sort((a,b)=>Number(leagues.has(b.group))-Number(leagues.has(a.group)));
}
export function createRebelSource({dataRoot,fetcher=fetch,now=Date.now,maxAgeMs=86400000}={}){
 let snapshot,pending,loaded,retryAt=0;
 const file=join(dataRoot,'rebel-guide.json'),empty={entries:[],programmes:[]};
 return async function load({refresh=false}={}){
  if(!loaded)loaded=(async()=>{try{
   const saved=JSON.parse(await readFile(file,'utf8'));
   if(saved.version===2&&Array.isArray(saved.entries)&&Array.isArray(saved.programmes))snapshot={...saved,entries:saved.entries.filter(c=>rebelMediaUrl(c.url))};
  }catch{}})();
  await loaded;
  if(!refresh&&snapshot&&now()-snapshot.savedAt<maxAgeMs)return snapshot;
  if(now()<retryAt)return snapshot||empty;
  if(!pending)pending=(async()=>{
   const read=async path=>{
    const response=await fetcher(ORIGIN+path,{signal:AbortSignal.timeout(25000)});
    if(!response.ok)throw Error('Guide source unavailable');
    const text=await response.text();
    if(text.length>32*1024*1024)throw Error('Guide source too large');
    return text;
   };
   const [playlist,xml]=await Promise.all([read('/playlist'),read('/epg')]);
   const next={version:2,savedAt:now(),entries:parseRebelPlaylist(playlist),programmes:parseRebelGuide(xml)};
   if(!next.entries.length||!next.programmes.length)throw Error('Guide source empty');
   snapshot=next;
   await mkdir(dataRoot,{recursive:true});
   await writeFile(file+'.tmp',JSON.stringify(next));
   await rename(file+'.tmp',file);
   return next;
  })().catch(()=>{retryAt=now()+60000;return snapshot||empty;}).finally(()=>pending=null);
  if(snapshot&&!refresh)return snapshot;
  return pending;
 };
}
