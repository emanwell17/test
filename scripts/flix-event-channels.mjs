import {channelIdentity} from '../src/daddy-matching.js';

const normalize=value=>String(value||'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
 .replace(/\bpreston north end\b/g,'preston')
 .replace(/\bnewcastle united\b/g,'newcastle')
 .replace(/\bman utd\b/g,'manchester united').replace(/\bman city\b/g,'manchester city')
 .replace(/\btottenham hotspur\b|\bspurs\b/g,'tottenham')
 .replace(/\bvelez sarsfield\b/g,'velez').replace(/\bolympiakos(?: piraeus)?\b/g,'olympiacos')
 .replace(/\binstituto cordoba\b/g,'instituto').replace(/\bac milan\b/g,'milan').replace(/\b(?:fc|cf|afc|sc|ca)\b/g,' ')
 .replace(/\bwargames\b/g,'war games').replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');
export function matchingFlixTeamChannel(name,fixture){
 if(fixture.sport!=='football')return false;
 const club=String(name).match(/^(?:UK\s*[:|]\s*(?:EPL|CHAMPIONSHIP)\s*:?|CHAMP\s*[|:]|SERIE A\s*[|:]|IT:\s*DAZN\s*:\s*SERIE A\s*\d+)\s*(.+)$/i)?.[1];
 return Boolean(club&&[fixture.home,fixture.away].some(team=>normalize(team)===normalize(club)));
}
export function matchingFlixEvent(meta,fixture){
 const title=normalize(meta.name),home=normalize(fixture.home),away=normalize(fixture.away);
 if(/\b(?:replay|highlights|marquee|classic|classics|relato)\b/.test(title))return false;
 if(/\bpost show\b/.test(title)&&!/\bpost show\b/.test(home))return false;
 const iso=String(meta.name).match(/\b(20\d{2})-(\d{2})-(\d{2})\b/),dmy=String(meta.name).match(/\b(\d{2})-(\d{2})-(20\d{2})\b/);
 const date=iso?Date.UTC(+iso[1],+iso[2]-1,+iso[3],12):dmy?Date.UTC(+dmy[3],+dmy[2]-1,+dmy[1],12):NaN;
 if(Number.isFinite(date)&&Math.abs(date-Number(fixture.start))>36*3600000)return false;
 const start=Date.parse(meta.released||meta.releaseInfo||'');
 if(Number.isFinite(start)&&Math.abs(start-Number(fixture.start))>18*3600000)return false;
 const contains=value=>value.length>=3&&` ${title} `.includes(` ${value} `);
 if(away)return contains(home)&&contains(away);
 const tokens=home.split(' ').filter(word=>word.length>2&&!/^\d+$/.test(word)&&!['wwe','the','live'].includes(word));
 return tokens.length>=2&&tokens.every(word=>title.split(' ').includes(word));
}
export function flixChannelName(stream){
 let name=String(stream.title||stream.description||'').split('\n')[0].replace(/\s*·\s*(?:LIVE|HD|UHD|FHD|SD)\s*$/i,'').trim();
 if(!name||/dstv|hevc|h265/i.test(name))return '';
 return name;
}
export function flixCatalogChannelName(meta){
 const name=String(meta.name||'').trim();
 const tagged=name.match(/(?:^|\|)\s*([A-Z]{2}):\s*([^|]+)\s*$/);
 if(tagged)return `${tagged[1]==='GB'?'UK':tagged[1]}: ${tagged[2].trim()}`;
 const event=name.match(/^([A-Z]{2})\s*\(([^)]+)\)\s*\|/);
 if(event){let label=event[2].trim();if(/^Paramount\s+\d+$/i.test(label))label=label.replace(/^Paramount/i,'PARAMOUNT PPV');if(/^Peacock\s+\d+$/i.test(label))label=label.replace(/^Peacock/i,'PEACOCK PPV');return `${event[1]}: ${label}`;}
 const dedicated=name.match(/^UK\s*\|\s*(EPL\s+.+)$/i);if(dedicated)return `UK: ${dedicated[1]}`;
 const championship=name.match(/^CHAMP\s*\|\s*(.+)$/i);if(championship)return `UK: CHAMPIONSHIP ${championship[1]}`;
 const telia=name.match(/:Telia\s+([A-Z]{2})\s+(\d+)\s*$/i);if(telia)return `${telia[1].toUpperCase()}: TELIA ${telia[2]}`;
 return '';
}
export function createFlixEventLookup({base,fetcher=fetch,now=Date.now}){
 const cache=new Map(),pending=new Map();let manifest,pendingManifest,retryAt=0;
 async function json(path){const r=await fetcher(base+path,{signal:AbortSignal.timeout(20000),redirect:'error'});if(!r.ok){if(r.status===429)retryAt=now()+Math.max(60000,(Number(r.headers.get('Retry-After'))||60)*1000);throw Error('Event channel lookup unavailable');}return r.json();}
 async function catalogs(){
  if(manifest?.expires>now())return manifest.catalogs;
  if(!pendingManifest)pendingManifest=(async()=>{const data=await json('/manifest.json');const available=(data.catalogs||[]).filter(c=>c.type==='tv'&&/event|live-tv/i.test(c.id)).slice(0,4);manifest={catalogs:available,expires:now()+86400000};return available;})().finally(()=>pendingManifest=null);
  return pendingManifest;
 }
 return async fixture=>{
  const key=JSON.stringify([fixture.home,fixture.away,fixture.sport,fixture.start]);
  const hit=cache.get(key);if(hit?.expires>now())return hit.names;
  if(now()<retryAt)return [];
  if(pending.has(key))return pending.get(key);
  const job=(async()=>{
   const queryFor=team=>normalize(team).split(' ').filter(t=>t.length>=4&&!['united','city','series','games'].includes(t))[0]||team;
   const queries=[...new Set([fixture.home,fixture.away].filter(Boolean).map(queryFor))];
   const names=new Map(),add=name=>{if(name&&!/dstv|hevc|h265/i.test(name))names.set(JSON.stringify(channelIdentity(name)),name);};
   for(const catalog of await catalogs()){
    const collected=new Map();
    for(const query of queries){
     try{const data=await json('/catalog/tv/'+encodeURIComponent(catalog.id)+'/search='+encodeURIComponent(query)+'&skip=0.json');for(const meta of data.metas||[])if(matchingFlixEvent(meta,fixture)||matchingFlixTeamChannel(meta.name,fixture))collected.set(meta.id||meta.name,meta);}catch{if(now()<retryAt)break;}
    }
    const metas=[...collected.values()].slice(0,40);
    for(const meta of metas){
     const name=flixCatalogChannelName(meta);if(name){add(name);continue;}
     // Only legacy event metadata needs a stream-list request. Never open media URLs.
     if(!/^(?:essential:|flixliveevent:)/.test(meta.id))continue;
     try{const result=await json('/stream/tv/'+encodeURIComponent(meta.id)+'.json');for(const stream of result.streams||[])add(flixChannelName(stream));}catch{if(now()<retryAt)break;}
    }
    if(now()<retryAt)break;
   }
   const result=[...names.values()];cache.set(key,{names:result,expires:now()+(result.length?1440:5)*60000});
   while(cache.size>1000)cache.delete(cache.keys().next().value);
   return result;
  })().catch(()=>{retryAt=Math.max(retryAt,now()+60000);return [];}).finally(()=>pending.delete(key));pending.set(key,job);return job;
 };
}
