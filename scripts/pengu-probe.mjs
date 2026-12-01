import {excludedCodec,isFourK} from '../shared/stream-tier.js';
import {existsSync} from 'node:fs';
const relayModule=new URL('../deploy/pxxl-relay/relay.mjs',import.meta.url);
const {mediaTarget}=await import(existsSync(relayModule)?relayModule:new URL('../relay.mjs',import.meta.url));

function asset(value){const u=new URL(value);if(u.origin!=='https://pengu.uk'||u.username||u.password||u.hash||!u.searchParams.has('psig')||![...u.searchParams.keys()].every(k=>k==='psig')||!/^\/hls\/pengutv\/(?:[\w-]+\/index\.m3u8|resource\/[\w-]+\/\d+_\d+\.ts)$/.test(u.pathname))throw Error('Invalid Pengu probe asset');return u.href;}
export async function probePenguMedia(url,{signal,fetcher=(...args)=>fetch(...args)}={}){
 const options={signal,redirect:'manual',headers:{Accept:'*/*','Accept-Encoding':'identity','User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'}};
 const resource=async value=>{let destination=value;for(let i=0;i<4;i++){
  const response=await fetcher(destination,options);
  if([301,302,303,307,308].includes(response.status)){
   const location=response.headers.get('Location');await response.body?.cancel();if(!location)throw Error('Missing Pengu media redirect');
   destination=mediaTarget(new URL(location,destination).href).href;continue;
  }return {response,url:destination};
 }throw Error('Pengu media redirect limit');};
 const resolved=await resource(asset(url)),playlist=resolved.response;
 if(!playlist.ok){const error=Object.assign(Error('Pengu playlist HTTP '+playlist.status),{status:playlist.status,retryAfter:playlist.headers.get('Retry-After')});await playlist.body?.cancel();throw error;}
 const text=await playlist.text();if(!text.trimStart().startsWith('#EXTM3U')||text.length>1048576||text.includes('#EXT-X-STREAM-INF'))throw Error('Invalid Pengu media playlist');
 const lines=text.split(/\r?\n/).map(l=>l.trim()).filter(l=>l&&!l.startsWith('#'));if(!lines.length)throw Error('Pengu playlist has no segments');
 const segment=(await resource(mediaTarget(new URL(lines.at(-1),resolved.url).href).href)).response;
 if(!segment.ok){const error=Object.assign(Error('Pengu segment HTTP '+segment.status),{status:segment.status,retryAfter:segment.headers.get('Retry-After')});await segment.body?.cancel();throw error;}
 const reader=segment.body?.getReader();if(!reader)throw Error('Empty Pengu segment');
 const bytes=[];let size=0;
 try{while(size<377){const next=await reader.read();if(next.done)break;bytes.push(next.value);size+=next.value.length;}
  const sample=new Uint8Array(Math.min(size,65536));let offset=0;for(const chunk of bytes){const part=chunk.subarray(0,sample.length-offset);sample.set(part,offset);offset+=part.length;if(offset===sample.length)break;}
  if(sample.length<377||sample[0]!==71||sample[188]!==71||sample[376]!==71)throw Error('Invalid Pengu video bytes');
 }finally{await reader.cancel().catch(()=>{});}
 return true;
}

// Availability checks are bounded to the selected channel: two at a time,
// six variants maximum. They never run during catalog discovery.
export function createPenguPicker({probe,now=Date.now,attemptMs=6000,totalMs=12000,maxAttempts=6}={}){
 const failed=new Map(),preferred=new Map();
 const identity=url=>{const u=new URL(url);return u.origin+u.pathname;};
 const trim=()=>{while(failed.size>2000)failed.delete(failed.keys().next().value);while(preferred.size>1000)preferred.delete(preferred.keys().next().value);};
 const pick=async(streams,{reference,channel}={})=>{
  const permit4k=Boolean(channel?.locked||isFourK(channel||{}));
  const key=reference+'|'+permit4k;const last=preferred.get(key);
  const unique=new Map();for(const stream of streams){const label=String(stream.name||'')+' '+String(stream.title||'');
   if(excludedCodec({name:label})||(!permit4k&&/\b(?:4k|uhd|2160p|3840p)\b/i.test(label.normalize('NFKC'))))continue;
   const id=identity(stream.url);if((failed.get(id)||0)<=now()&&!unique.has(id))unique.set(id,stream);
  }
  const priority=stream=>identity(stream.url)===last?-2:String(stream.name||'').includes('⚡')?-1:0;
  const candidates=[...unique.values()].sort((a,b)=>priority(a)-priority(b)).slice(0,maxAttempts);
  if(!candidates.length)throw Error('No compatible Pengu HLS URL');
  const controller=new AbortController(),overall=AbortSignal.timeout(totalMs);let cursor=0,rateLimit;
  async function worker(){while(cursor<candidates.length&&!controller.signal.aborted&&!overall.aborted){const stream=candidates[cursor++];const id=identity(stream.url);
   try{await probe(stream.url,{signal:AbortSignal.any([controller.signal,overall,AbortSignal.timeout(attemptMs)])});if(controller.signal.aborted||overall.aborted)throw Error('Pengu probe cancelled');return stream.url;}
   catch(error){if(controller.signal.aborted||overall.aborted)throw error;
    if(error.status===429){rateLimit=error;controller.abort();throw error;}
    failed.set(id,now()+120000);trim();
   }
  }throw Error('Pengu options unavailable');}
  try{const url=await Promise.any([worker(),worker()]);preferred.set(key,identity(url));trim();return url;}
  catch{if(rateLimit)throw rateLimit;throw Error('No working Pengu stream within the selected-channel check');}
  finally{controller.abort();}
 };
 pick.invalidate=url=>{try{failed.set(identity(url),now()+120000);trim();}catch{}};
 return pick;
}
