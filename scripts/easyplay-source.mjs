export function easyplayMediaUrl(value){
 try{const u=new URL(value);return u.origin==='http://85.137.55.250'&&!u.username&&!u.password&&!u.search&&!u.hash&&/^\/live\/[^/]+\/[^/]+\/\d+\.m3u8$/.test(u.pathname)?u.href:null;}catch{return null;}
}
export function createEasyplayResolver({fetcher=(...args)=>fetch(...args),now=Date.now}={}){
 const saved=new Map(),pending=new Map();
 return async url=>{
  const u=new URL(url);
  if(u.origin!=='https://cncverse.dpdns.org'||u.search||u.hash||u.username||u.password||!/^\/u\/[a-f0-9]{32}\/stream\/tv\/cnc%3A[A-Za-z0-9%_=-]+\.json$/.test(u.pathname))throw Error('Invalid EasyPlay reference');
  const hit=saved.get(url);if(hit?.expires>now())return hit.url;
  if(pending.has(url))return pending.get(url);
  const job=(async()=>{const r=await fetcher(url,{signal:AbortSignal.timeout(20000),redirect:'error'});if(!r.ok)throw Error('EasyPlay metadata unavailable');
   const d=await r.json();const source=(d.streams||[]).map(s=>easyplayMediaUrl(s.url)).find(Boolean);if(!source)throw Error('No compatible EasyPlay playback URL');
   saved.set(url,{url:source,expires:now()+10*60000});while(saved.size>1000)saved.delete(saved.keys().next().value);return source;
  })().finally(()=>pending.delete(url));pending.set(url,job);return job;
 };
}
