import {excludedCodec,isFourK} from '../shared/stream-tier.js';
import {existsSync} from 'node:fs';
const relayModule=new URL('../deploy/pxxl-relay/relay.mjs',import.meta.url);
const {mediaTarget}=await import(existsSync(relayModule)?relayModule:new URL('../relay.mjs',import.meta.url));

function asset(value){const u=new URL(value);if(u.origin!=='https://pengu.uk'||u.username||u.password||u.hash||!u.searchParams.has('psig')||![...u.searchParams.keys()].every(k=>k==='psig')||!/^\/hls\/pengutv\/(?:[\w-]+\/index\.m3u8|resource\/[\w-]+\/\d+_\d+\.ts)$/.test(u.pathname))throw Error('Invalid Pengu probe asset');return u.href;}
export function transportVideoCodec(bytes){
 let pmt;
 for(let packet=0;packet+188<=bytes.length;packet+=188){
  if(bytes[packet]!==71)continue;const pid=((bytes[packet+1]&31)<<8)|bytes[packet+2],flags=(bytes[packet+3]>>4)&3;
  if(!(bytes[packet+1]&64)||!(flags&1))continue;let position=packet+4;if(flags&2)position+=1+bytes[position];if(position>=packet+188)continue;
  position+=1+bytes[position];if(position+12>packet+188)continue;const length=((bytes[position+1]&15)<<8)|bytes[position+2],end=Math.min(position+3+length-4,packet+188);
  if(pid===0&&bytes[position]===0){for(let i=position+8;i+4<=end;i+=4)if(bytes[i]||bytes[i+1]){pmt=((bytes[i+2]&31)<<8)|bytes[i+3];break;}}
  if((pmt===undefined||pid===pmt)&&pid!==0&&bytes[position]===2){
   const info=((bytes[position+10]&15)<<8)|bytes[position+11];for(let i=position+12+info;i+5<=end;){
    if(bytes[i]===0x24)return 'hevc';if(bytes[i]===0x1b)return 'h264';
    i+=5+(((bytes[i+3]&15)<<8)|bytes[i+4]);
   }
  }
 }return null;
}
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
  if(transportVideoCodec(sample)==='hevc')throw Error('HEVC video excluded');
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
  const unique=new Map();for(const stream of streams){const label=String(stream.name||'')+' '+String(stream.title||'')+' '+String(stream.description||'');
   if(excludedCodec({name:label})||(!permit4k&&/\b(?:4k|uhd|2160p|3840p)\b/i.test(label.normalize('NFKC'))))continue;
   const id=identity(stream.url);if((failed.get(id)||0)<=now()&&!unique.has(id))unique.set(id,stream);
  }
  const priority=stream=>identity(stream.url)===last?-2:String(stream.name||'').includes('⚡')?-1:0;
  const ordered=[...unique.values()].sort((a,b)=>priority(a)-priority(b));
  const fast=ordered.filter(s=>priority(s)<0),regular=ordered.filter(s=>priority(s)===0),candidates=[];
  // Mix provider-marked fast routes with normal routes rather than trying six
  // variants of the same transport before considering another one.
  while(candidates.length<maxAttempts&&(fast.length||regular.length)){if(fast.length)candidates.push(fast.shift());if(regular.length&&candidates.length<maxAttempts)candidates.push(regular.shift());}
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
