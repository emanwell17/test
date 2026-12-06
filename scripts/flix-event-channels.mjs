import {channelIdentity} from '../src/daddy-matching.js';

const normalize=value=>String(value||'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
 .replace(/\bman utd\b/g,'manchester united').replace(/\bman city\b/g,'manchester city')
 .replace(/\btottenham hotspur\b|\bspurs\b/g,'tottenham')
 .replace(/\bvelez sarsfield\b/g,'velez').replace(/\bolympiakos(?: piraeus)?\b/g,'olympiacos')
 .replace(/\binstituto cordoba\b/g,'instituto').replace(/\bac milan\b/g,'milan').replace(/\b(?:fc|cf|afc|sc|ca)\b/g,' ')
 .replace(/\bwargames\b/g,'war games').replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');
export function matchingFlixEvent(meta,fixture){
 const title=normalize(meta.name),home=normalize(fixture.home),away=normalize(fixture.away);
 if(/\b(?:replay|highlights|marquee|classic|classics|relato)\b/.test(title))return false;
 if(/\bpost show\b/.test(title)&&!/\bpost show\b/.test(home))return false;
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
export function createFlixEventLookup({base,fetcher=fetch,now=Date.now}){
 const cache=new Map(),pending=new Map();
 async function json(path){const r=await fetcher(base+path,{signal:AbortSignal.timeout(20000),redirect:'error'});if(!r.ok)throw Error('Event channel lookup unavailable');return r.json();}
 return async fixture=>{
  const key=JSON.stringify([fixture.home,fixture.away,fixture.sport,fixture.start]);
  const hit=cache.get(key);if(hit?.expires>now())return hit.names;
  if(pending.has(key))return pending.get(key);
  const job=(async()=>{
   const query=normalize(fixture.home).split(' ').filter(t=>t.length>=4&&!['united','city','series','games'].includes(t))[0]||fixture.home;
   const data=await json('/catalog/tv/essential-live-events/search='+encodeURIComponent(query)+'&skip=0.json');
   const metas=(data.metas||[]).filter(meta=>/^(?:essential:|flixliveevent:)/.test(meta.id)&&matchingFlixEvent(meta,fixture)).slice(0,6);
   const names=new Map();
   for(let offset=0;offset<metas.length;offset+=3){
    const results=await Promise.all(metas.slice(offset,offset+3).map(meta=>json('/stream/tv/'+encodeURIComponent(meta.id)+'.json')));
    for(const result of results)for(const stream of result.streams||[]){const name=flixChannelName(stream);if(name)names.set(JSON.stringify(channelIdentity(name)),name);}
   }
   const result=[...names.values()];cache.set(key,{names:result,expires:now()+(result.length?10:1)*60000});
   while(cache.size>1000)cache.delete(cache.keys().next().value);
   return result;
  })().finally(()=>pending.delete(key));pending.set(key,job);return job;
 };
}
