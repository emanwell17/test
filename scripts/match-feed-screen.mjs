import {rebelMediaUrl} from './rebel-source.mjs';
import {readFile,rename,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const freshMs=5*60000;
const retentionMs=10*60000;
const failureMs=30000;
const qualityDay=time=>Math.floor((time+3600000)/86400000);
const retained=(sample,time)=>sample&&(qualityDay(sample.checkedAt)===qualityDay(time)||time-sample.checkedAt<retentionMs);

export async function loadMatchFeedScreen({dataRoot,now=Date.now,...options}){
 const file=join(dataRoot,'match-feed-quality.json');
 let initial=[];
 try{
  const saved=JSON.parse(await readFile(file,'utf8'));
  if(saved.version===1&&Array.isArray(saved.samples))initial=saved.samples.slice(-1024).filter(entry=>
   Array.isArray(entry)&&typeof entry[0]==='string'&&Number.isFinite(entry[1]?.checkedAt)&&
   retained(entry[1],now())&&(entry[1].mbps===null||entry[1].mbps>0));
 }catch{}
 let scheduled=false,writes=Promise.resolve();
 return createMatchFeedScreen({...options,now,initial,onChange:samples=>{
  if(scheduled)return;
  scheduled=true;
  setImmediate(()=>{
   scheduled=false;
   const active=[...samples].filter(([,sample])=>retained(sample,now()));
   writes=writes.then(async()=>{
    await writeFile(file+'.tmp',JSON.stringify({version:1,samples:active}),{mode:0o600});
    await rename(file+'.tmp',file);
   }).catch(()=>{});
  });
 }});
}

async function mediaSize(response){
 const total=Number(response.headers.get('content-range')?.split('/').at(-1)||response.headers.get('content-length'));
 if(total>0){await response.body?.cancel();return total;}
 if(response.status===206){await response.body?.cancel();return null;}
 const reader=response.body?.getReader();
 let size=0;
 try{
  while(reader){
   const {value,done}=await reader.read();
   if(done)return size;
   size+=value.byteLength;
   if(size>16*1024*1024)return null;
  }
 }finally{await reader?.cancel().catch(()=>{});}
 return null;
}

async function readPrefix(response, limit) {
 const reader=response.body?.getReader();
 const chunks=[];
 let remaining=limit;
 try{
  while(reader&&remaining>0){
   const {value,done}=await reader.read();
   if(done)break;
   const chunk=Buffer.from(value.subarray(0,remaining));
   chunks.push(chunk);remaining-=chunk.length;
  }
  return Buffer.concat(chunks);
 }finally{await reader?.cancel().catch(()=>{});}
}

function transportBitrate(bytes) {
 const start=bytes.findIndex((value,i)=>value===0x47&&bytes[i+188]===0x47&&bytes[i+376]===0x47);
 if(start<0)return null;
 const clocks=new Map();
 for(let i=start;i+12<bytes.length;i+=188){
  if(bytes[i]!==0x47||!(bytes[i+3]&0x20)||bytes[i+4]<7||!(bytes[i+5]&0x10))continue;
  const pid=((bytes[i+1]&0x1f)<<8)|bytes[i+2];
  const clock=(bytes.readUInt32BE(i+6)*2+(bytes[i+10]>>7))*300+((bytes[i+10]&1)<<8)+bytes[i+11];
  const first=clocks.get(pid);
  if(!first){clocks.set(pid,{offset:i,clock});continue;}
  const elapsed=(clock-first.clock)/(27e6);
  if(elapsed>=0.04)return (i-first.offset)*8/1e6/elapsed;
 }
 return null;
}

async function hlsBitrate(url,request,depth=0) {
  if(depth>=4)return null;
  const response=await request(url);
  const playlist=(await readPrefix(response,65536)).toString('utf8');
  if(!playlist.startsWith('#EXTM3U')||/^#EXT-X-ENDLIST\s*$/m.test(playlist))return null;
  const lines=playlist.split(/\r?\n/).map(line=>line.trim());
  const variants=[],segments=[];
  for(let i=0;i<lines.length-1;i++){
   const next=lines[i+1];
   if(!next||next.startsWith('#'))continue;
   const bandwidth=lines[i].match(/^#EXT-X-STREAM-INF:.*?\bBANDWIDTH=(\d+)/);
   const duration=lines[i].match(/^#EXTINF:([\d.]+)/);
   if(bandwidth)variants.push({next,rate:Number(bandwidth[1])});
   if(duration)segments.push({next,duration:Number(duration[1])});
  }
  const base=response.url||url;
  const segment=segments.at(-2)||segments.at(-1);
  if(segment){
   const media=await request(new URL(segment.next,base).href,'bytes=0-4095');
   let size=await mediaSize(media);
   if(!size)size=await mediaSize(await request(new URL(segment.next,base).href));
   return size>0&&segment.duration>0?size*8/1e6/segment.duration:null;
  }
  for(const variant of variants.sort((a,b)=>a.rate-b.rate).slice(0,3)){
   const bitrate=await hlsBitrate(new URL(variant.next,base).href,request,depth+1).catch(()=>null);
   if(bitrate>0)return bitrate;
  }
  return null;
}

async function advertisedHlsBitrate(url,request){
 const playlist=(await readPrefix(await request(url),65536)).toString('utf8');
 if(!playlist.startsWith('#EXTM3U'))return null;
 const rates=playlist.split(/\r?\n/).filter(line=>line.startsWith('#EXT-X-STREAM-INF:'))
  .map(line=>Number(line.match(/(?:[:,])AVERAGE-BANDWIDTH=(\d+)/)?.[1]||
    line.match(/(?:[:,])BANDWIDTH=(\d+)/)?.[1]))
  .filter(rate=>rate>0);
 return rates.length?Math.min(...rates)/1e6:null;
}

export function createMatchFeedScreen({fetchMedia,cncProxies=[],allocateCncProxy,now=Date.now,initial=[],onChange}){
 const samples=new Map(initial),pending=new Map(),queue=[];
 let active=0;
 function recordSample(url,mbps){
  samples.delete(url);
  samples.set(url,{mbps,checkedAt:now()});
  while(samples.size>1024)samples.delete(samples.keys().next().value);
  onChange?.(samples);
 }
 async function probe(url,metadataOnly){
  const isTransport=Boolean(rebelMediaUrl(url));
  const lease=isTransport?undefined:allocateCncProxy?.(url,{probe:true});
  const dispatcher=lease?cncProxies[lease.index]:undefined;
  try{
   const signal=AbortSignal.timeout(12000);
   const request=(value,range)=>fetchMedia(value,0,{dispatcher,range,signal,stream:true,localTestMedia:!isTransport});
   if(metadataOnly)return await advertisedHlsBitrate(url,request);
   if(!isTransport)return await hlsBitrate(url,request);
   return transportBitrate(await readPrefix(await request(url),256*1024));
  }finally{lease?.release();}
 }
 function drain(){
  while(active<4&&queue.length){
   const {url,metadataOnly}=queue.shift();
   const previous=samples.get(url);
   active++;
   void probe(url,metadataOnly).catch(()=>null).then(mbps=>{
    if(samples.get(url)===previous)recordSample(url,mbps);
   }).finally(()=>{pending.delete(url);active--;drain();});
  }
 }
 function screen(channels,{startChecks=false,daily=false,waitForChecks=false,metadataOnly=false}={}){
  const screened=[];
  let checking=false,hasBaseline=true;
  for(const channel of channels){
   const sample=samples.get(channel.url);
   const time=now(),age=sample?time-sample.checkedAt:Infinity;
   hasBaseline&&=Boolean(retained(sample,time));
   if(sample?.mbps>0&&retained(sample,time))screened.push({...channel,bitrateMbps:Number(sample.mbps.toFixed(2))});
   const sampledToday=sample&&qualityDay(sample.checkedAt)===qualityDay(time);
   if(waitForChecks?(sample?.mbps>0&&sampledToday)||age<freshMs:daily?sampledToday:age<(sample?.mbps>0?freshMs:failureMs))continue;
   if(startChecks&&!pending.has(channel.url)&&pending.size<96){
    pending.set(channel.url,true);queue.push({url:channel.url,metadataOnly});
   }
   checking ||= startChecks||pending.has(channel.url);
  }
  drain();
  return {checking:checking&&(waitForChecks||daily||!(hasBaseline&&screened.length)),channels:screened.sort((a,b)=>a.bitrateMbps-b.bitrateMbps)};
 }
 screen.markUnavailable=url=>{if(url)recordSample(url,null);};
 screen.pendingCount=()=>pending.size;
 return screen;
}
