import {Agent,ProxyAgent,fetch as upstreamFetch} from 'undici';
import {readFileSync} from 'node:fs';
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';

const blocked = new BlockList();
for (const [ip, bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]]) blocked.addSubnet(ip, bits, 'ipv4');
const globalV6 = new BlockList(); globalV6.addSubnet('2000::', 3, 'ipv6');
blocked.addSubnet('2001::', 23, 'ipv6'); blocked.addSubnet('2001:db8::', 32, 'ipv6');
export function publicAddress(address) {
  const clean = address.replace(/^\[|\]$/g, '');
  if (isIP(clean) === 4) return !blocked.check(clean, 'ipv4');
  if (isIP(clean) === 6) return globalV6.check(clean, 'ipv6') && !blocked.check(clean, 'ipv6');
  return false;
}
function fail(message, status = 400) { return Object.assign(new Error(message), { status }); }
const playzMediaHost = '1blogsimo.linkpc.net';
const playzBridgeOrigin = 'http://13.140.224.57:8095';
function playzBridgeMedia(url, root) {
  if (url.origin !== playzBridgeOrigin) return false;
  if (url.pathname === '/d/live.m3u8') {
    return [...url.searchParams.keys()].join() === 't' && /^[\w-]{1,4096}$/.test(url.searchParams.get('t') || '');
  }
  return !root && !url.search && /^\/d\/(?:lm\/[\w-]+\/\d+\.m3u8|s\/[\w-]+\/\d+\/[\w-]+\.(?:m4s|mp4)|i\/[\w-]+\/\d+\/[\w-]+\.mp4)$/.test(url.pathname);
}
export function mediaTarget(value, root = false) {
  const url = new URL(value);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (url.username || url.password || url.hash) throw fail('Invalid media address');
  if (playzBridgeMedia(url, root)) return url;
  if (url.port) throw fail('Invalid media address');
  if (root) {
    const old=url.protocol==='https:'&&host==='vps-65a08dc7.vps.ovh.ca'&&/^\/(?:svt|trtv|d4k|dino|cloud)\/hls\/\d+\.m3u8$/i.test(url.pathname);
    const cnc=url.protocol==='https:'&&host==='sxcce.dpdns.org'&&/^\/live\/\d+\.m3u8$/.test(url.pathname)&&!url.search;
    const easyplay=url.origin==='http://85.137.55.250'&&!url.search&&/^\/live\/[^/]+\/[^/]+\/\d+\.m3u8$/.test(url.pathname);
    const pengu=url.origin==='https://pengu.uk'&&/^\/hls\/pengutv\/[\w-]+\/index\.m3u8$/.test(url.pathname)&&url.searchParams.has('psig')&&[...url.searchParams.keys()].every(k=>k==='psig');
    const stremverse=url.origin==='https://stremverse1.alwaysdata.net'&&/^\/sv-s\d+\/[a-f0-9]{32}\.m3u8$/.test(url.pathname)&&!url.search;
    const playz=url.protocol==='https:'&&host===playzMediaHost&&/\.m3u8$/i.test(url.pathname);
    if(!old&&!cnc&&!easyplay&&!pengu&&!stremverse&&!playz)throw fail('Use a direct IPTV HLS link from the configured provider');
  } else if(host===playzMediaHost){
    if(url.protocol!=='https:'||!/\.(?:m3u8|ts|m4s|mp4|aac|key)$/i.test(url.pathname))throw fail('Media path blocked',502);
  } else if(host==='iptv.pxxl.pro'){
    if(url.protocol!=='https:'||url.search||!/^\/stream\/(?:[a-z0-9-]+\/[a-z0-9-]+|league-[a-z0-9-]+)\.ts$/.test(url.pathname))throw fail('Media path blocked',502);
  } else if(host==='stremverse1.alwaysdata.net'){
    const asset=/^\/sv-s\d+\/[a-f0-9]{32}\.(?:m3u8|ts|m4s|mp4|key)$/.test(url.pathname)&&!url.search;
    const segment=/^\/sv-s\d+$/.test(url.pathname)&&url.searchParams.has('s')&&url.searchParams.get('s').length<=16384&&[...url.searchParams.keys()].every(k=>k==='s');
    if(url.protocol!=='https:'||(!asset&&!segment))throw fail('Media path blocked',502);
  } else if(host==='pengu.uk'){
    if(url.protocol!=='https:'||!url.searchParams.has('psig')||![...url.searchParams.keys()].every(k=>k==='psig')||!/^\/hls\/pengutv\/(?:[\w-]+\/index\.m3u8|resource\/[\w-]+\/\d+_\d+\.ts)$/.test(url.pathname))throw fail('Media path blocked',502);
  } else if(host==='stariptv.me'||/^[a-z0-9]{8}\.fhvpnw\.com$/.test(host)){
    if((host==='stariptv.me'?url.protocol!=='https:':!['http:','https:'].includes(url.protocol))||url.search||!/^\/live\/[^/]+\/[^/]+\/\d+\.m3u8$/.test(url.pathname))throw fail('Media path blocked',502);
  } else if(host==='sxcce.dpdns.org'){
    if(url.protocol!=='https:'||!/^\/live\/\d+\.m3u8$/.test(url.pathname)||url.search)throw fail('Media path blocked',502);
  } else if(/^\d+\.(?:t\d{2}m|c22s|c29s|j18m|m08vn)\.cc$/.test(host)){
    if(!['http:','https:'].includes(url.protocol)||!/^\/hlsr\/[^/]+\/[^/]+\/[^/]+\/(\d+)\/[^/]+\/\1_\d+\.ts$/.test(url.pathname)||url.search)throw fail('Media path blocked',502);
  } else if (isIP(host)) {
    // These addresses are accepted ONLY from a provider playlist, and are sealed
    // into a server-created token. There is no public URL-fetch endpoint.
    if (!publicAddress(host) || !['http:', 'https:'].includes(url.protocol)) throw fail('Media destination blocked', 502);
  } else if (host !== 'vps-65a08dc7.vps.ovh.ca' || url.protocol !== 'https:') throw fail('Media host blocked: '+host, 502);
  return url;
}
function localTestMediaTarget(value) {
  let url;
  try { url = new URL(value); } catch { throw fail('Enter a valid media URL'); }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.hash || host === 'localhost' || host.endsWith('.localhost') ||
      (isIP(host) && !publicAddress(host))) {
    throw fail('Use a public HTTP or HTTPS media URL');
  }
  return url;
}
const dnsFallbackCache=new Map();
async function dnsFallback(hostname){
 const hit=dnsFallbackCache.get(hostname);if(hit?.expires>Date.now())return hit.records;
 const data=await new Promise((resolve,reject)=>{
  const req=https.get({hostname:'1.1.1.1',servername:'cloudflare-dns.com',path:'/dns-query?name='+encodeURIComponent(hostname)+'&type=A',headers:{Host:'cloudflare-dns.com',Accept:'application/dns-json'}},response=>{
   let body='';response.setEncoding('utf8');response.on('data',chunk=>{body+=chunk;if(body.length>65536)response.destroy(Error('DNS response too large'));});response.on('error',reject);response.on('end',()=>{try{if(response.statusCode!==200)throw Error('DNS lookup unavailable');resolve(JSON.parse(body));}catch(error){reject(error);}});
  });req.setTimeout(5000,()=>req.destroy(Error('DNS lookup timed out')));req.on('error',reject);
 });
 const answers=(data.Answer||[]).filter(answer=>answer.type===1&&isIP(answer.data)===4);
 const records=answers.map(answer=>({address:answer.data,family:4}));
 if(records.length&&records.every(record=>publicAddress(record.address))){
  if(dnsFallbackCache.size>=256)dnsFallbackCache.delete(dnsFallbackCache.keys().next().value);
  dnsFallbackCache.set(hostname,{records,expires:Date.now()+Math.max(1,Math.min(300,...answers.map(answer=>Number(answer.TTL)||60)))*1000});
 }
 return records;
}
export async function resolvePublicAddresses(hostname,{resolver=lookup,fallback=dnsFallback}={}){
 let records;
 try{records=await resolver(hostname,{all:true,verbatim:true});}
 catch(error){if(!['ENOTFOUND','EAI_AGAIN'].includes(error.code))throw error;records=await fallback(hostname);}
 if(!records.length||records.some(record=>!publicAddress(record.address)))throw fail('DNS destination blocked',502);
 return records;
}
async function safeLookup(hostname,options,callback){
 try{const records=await resolvePublicAddresses(hostname);if(options.all)callback(null,records);else callback(null,records[0].address,records[0].family);}catch(error){callback(error);}
}
const upstreamAgent=new Agent({connect:{lookup:safeLookup}});
export function readCncProxyEntries(file, contents) {
  if (!file && !contents) return [];
  const lines = (contents || readFileSync(file, 'utf8')).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const proxies = new Map();
  for (const [index, line] of lines.entries()) {
    const match = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5}):([^:]+):([^:]+)$/.exec(line);
    const [, host, port, user, password] = match || [];
    if (!host || !publicAddress(host) || +port < 1 || +port > 65535 || proxies.has(host)) {
      throw Error(`Invalid CNC proxy entry on line ${index + 1}`);
    }
    proxies.set(host, {host, uri: `http://${host}:${port}`, token: 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64')});
  }
  if (!proxies.size) throw Error('CNC proxy pool is empty');
  return [...proxies.values()];
}

export function loadCncProxyPool(file, contents) {
  return readCncProxyEntries(file, contents).map(({uri, token}) => new ProxyAgent({uri, token}));
}

export async function downloadCncProxyList(value, fetcher = fetch) {
  let url;
  try { url = new URL(value); } catch { throw Error('Invalid Webshare proxy download URL'); }
  if (url.origin !== 'https://proxy.webshare.io' || url.username || url.password || url.hash ||
      !url.pathname.startsWith('/api/v2/proxy/list/download/')) {
    throw Error('Use an HTTPS Webshare proxy list download URL');
  }
  const maxBytes = 128 * 1024;
  try {
    const response = await fetcher(url, {redirect: 'error', signal: AbortSignal.timeout(15000)});
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw Error('Webshare response unavailable');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maxBytes) throw Error('Webshare list too large');
      chunks.push(Buffer.from(chunk));
    }
    const contents = Buffer.concat(chunks).toString('utf8');
    if (!contents.trim()) throw Error('Webshare list empty');
    return contents;
  } catch {
    throw Error('Could not download the private Webshare proxy list');
  }
}

export async function fetchMedia(value,redirects=0,options={}){
 const target=options.localTestMedia ? localTestMediaTarget : mediaTarget;
 const url=target(value);if(redirects>3)throw fail('Too many upstream redirects',502);
 const easyplay=url.hostname==='85.137.55.250'||url.hostname==='stariptv.me'||/^[a-z0-9]{8}\.fhvpnw\.com$/.test(url.hostname)||/^\d+\.(?:c29s|j18m)\.cc$/.test(url.hostname);
 if(options.dispatcher)await resolvePublicAddresses(url.hostname.replace(/^\[|\]$/g,''));
 const response=await upstreamFetch(url,{dispatcher:options.dispatcher||upstreamAgent,redirect:'manual',signal:options.signal||AbortSignal.timeout(60000),headers:{Accept:'*/*','Accept-Encoding':'identity',...(options.range?{Range:options.range}:{}),'User-Agent':easyplay?'VLC/3.0.20 LibVLC/3.0.20':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'}});
 if([301,302,303,307,308].includes(response.status)&&response.headers.get('location')){
  const location=response.headers.get('location');await response.body?.cancel();
  const next=target(new URL(location,url).href);return fetchMedia(next.href,redirects+1,options);
 }
 if(!response.ok){await response.body?.cancel();throw fail(`Upstream returned HTTP ${response.status}`,response.status>=400&&response.status<600?response.status:502);}
 if(options.stream)return response;
 const chunks=[];let size=0;
 if(response.body)for await(const chunk of response.body){size+=chunk.length;if(size>32*1024*1024)throw fail('Media object exceeds 32 MiB',502);chunks.push(Buffer.from(chunk));}
 return {url:url.href,body:Buffer.concat(chunks),type:response.headers.get('content-type')||'application/octet-stream'};
}

export function createCncProxyAllocator(size, {now = Date.now, idleMs = 60000} = {}) {
  const streams = new Map();
  let nextProbe = 0;
  const allocate = (stream,{probe=false}={}) => {
    const loads = Array(size).fill(0);
    for (const [key, lease] of streams) {
      if (!lease.active && lease.expires <= now()) streams.delete(key);
      else loads[lease.index]++;
    }
    let lease = streams.get(stream);
    if (!lease) {
      const first = probe ? Math.floor(nextProbe / 3) : 0;
      const offset = loads.findIndex((_, distance) => loads[(first + distance) % size] < 3);
      const index = offset < 0 ? -1 : (first + offset) % size;
      if (index < 0) throw fail('All proxy stream slots are in use', 503);
      if (probe) nextProbe = ((offset ? index * 3 : nextProbe) + 1) % (size * 3);
      lease = {index, active: 0, expires: 0, played: false};
      streams.set(stream, lease);
    }
    lease.active++;
    if(!probe)lease.played=true;
    return {index: lease.index, release() {
      lease.active--;
      if(!probe)lease.expires = now() + idleMs;
      if(!lease.played&&!lease.active)streams.delete(stream);
    }};
  };
  allocate.activeStreams = () => [...streams.entries()]
    .filter(([, lease]) => lease.active || lease.expires > now())
    .map(([stream, lease]) => ({stream, index: lease.index}));
  return allocate;
}

export function createRelay({ secret, apiKey, allowedOrigins = [], ttlSeconds = 600, cacheBytes = 64 * 1024 * 1024, segmentGraceMs, maxConcurrent=64, prefetchSegments=true, fetcher = fetchMedia, now = Date.now, cncProxies = loadCncProxyPool(process.env.SCOREZONE_CNC_PROXY_FILE), localTestMedia = false, mediaPrefix = '/hls', allocateCncProxy, onMediaFailure, iptvProxyOrigin = process.env.SCOREZONE_IPTV_PROXY_ORIGIN } = {}) {
  let trustedOrigin;
  if(iptvProxyOrigin){
    const u=new URL(iptvProxyOrigin);
    if(u.username||u.password||u.pathname!=='/'||u.search||u.hash||!(u.protocol==='https:'||(u.protocol==='http:'&&(/^(?:[a-z0-9-]+\.)+pxxl\.internal$/.test(u.hostname)||['localhost','127.0.0.1','[::1]'].includes(u.hostname)))))throw Error('Invalid IPTV proxy origin');
    trustedOrigin=u.origin;
  }
  function trustedProxy(value,root=false){
    try{
      const u=new URL(value);
      if(!trustedOrigin||u.origin!==trustedOrigin||u.username||u.password||u.search||u.hash||u.pathname.includes('..'))return null;
      if(!/^\/(?:p|ss|hu)\/[A-Za-z0-9_%./-]+$/.test(u.pathname)||(root&&!/\.m3u8$/.test(u.pathname)))return null;
      return u;
    }catch{return null;}
  }
  const target=(value,root=false)=>trustedProxy(value,root)||(localTestMedia?localTestMediaTarget(value):mediaTarget(value,root));
  async function fetchProbe(value,options){
    const url=trustedProxy(value);
    if(!url||!url.pathname.startsWith('/hu/'))throw fail('Invalid IPTV probe target');
    const response=await fetch(url,{redirect:'error',signal:options.signal,headers:{...(trustedOrigin==='https://scorezone-huhu-direct-test.scorezone.workers.dev'?{Authorization:'Bearer '+apiKey}:{}),...(options.range?{Range:options.range}:{})}});
    if(!response.ok){await response.body?.cancel();throw fail('IPTV probe failed',response.status);}
    return response;
  }
  async function fetchTrusted(url){
    const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(30000)});
    if(!response.ok)throw fail(`IPTV proxy returned HTTP ${response.status}`,response.status>=500?502:response.status);
    const chunks=[];let size=0;
    for await(const chunk of response.body){size+=chunk.length;if(size>32*1024*1024)throw fail('Invalid upstream response',502);chunks.push(Buffer.from(chunk));}
    return {url,body:Buffer.concat(chunks),type:response.headers.get('content-type')||'application/octet-stream'};
  }
  if (String(secret || '').length < 32 || String(apiKey || '').length < 24 || String(secret).startsWith('replace-with') || String(apiKey).startsWith('replace-with')) throw new Error('Configure RELAY_SECRET (32+ characters) and SESSION_API_KEY (24+ characters)');
  const key = createHash('sha256').update(secret).digest(), cache = new Map(), pending = new Map(), tokens = new Map();
  const expectedKey = createHash('sha256').update(apiKey).digest();
  let used = 0, active = 0;const recentFailures=new Map();
  function authorized(value) { return timingSafeEqual(expectedKey, createHash('sha256').update(String(value || '')).digest()); }
  function seal(payload) {
    const text = JSON.stringify(payload), old = tokens.get(text);
    if (old && old.expires > now()) return old.token;
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([cipher.update(text), cipher.final()]);
    const token = Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
    tokens.set(text, { token, expires: payload.expires });
    while (tokens.size > 8192) tokens.delete(tokens.keys().next().value);
    return token;
  }
  function open(token) {
    try {
      if (token.length > 8192) return null;
      const bytes = Buffer.from(token, 'base64url'), decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0,12));
      decipher.setAuthTag(bytes.subarray(12,28));
      const result = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]));
      return result.expires > now() ? result : null;
    } catch { return null; }
  }
  const link = payload => `${mediaPrefix}/${seal(payload)}/${payload.playlist ? 'index.m3u8' : 'media.ts'}`;
  const assignments = new Map();
  let nextChannel = 0;
  function cncProxyIndex(url) {
    if (!cncProxies.length || url.hostname !== 'sxcce.dpdns.org') return undefined;
    if (!assignments.has(url.href)) {
      assignments.set(url.href, Math.floor(nextChannel++ / 5) % cncProxies.length);
      if (assignments.size > 10000) assignments.delete(assignments.keys().next().value);
    }
    return assignments.get(url.href);
  }
  const mediaCacheKey = (url, proxyIndex) => proxyIndex === undefined ? url : `${proxyIndex}:${url}`;
  const feedHours = new Map();
  function countFeed(stream, metric, amount = 1, meter) {
    if (!segmentGraceMs || (!stream&&!meter)) return;
    const feed = meter?.id || new URL(stream).pathname.match(/^\/live\/(\d+)\.m3u8$/)?.[1];
    if (!feed) return;
    const hour = Math.floor(now() / 3600000);
    for (const key of feedHours.keys()) if (key <= hour - 48) feedHours.delete(key);
    if (!feedHours.has(hour)) feedHours.set(hour, new Map());
    const row = feedHours.get(hour);
    const id = row.has(feed) || row.size < 512 ? feed : 'other';
    const counts = row.get(id) || (meter && id!=='other' ? {feedName:meter.name} : {});
    counts[metric] = (counts[metric] || 0) + amount;
    row.set(id, counts);
  }
  const feedMetrics = () => [...feedHours].flatMap(([hour, feeds]) =>
    hour <= Math.floor(now() / 3600000) - 48 ? [] :
      [...feeds].map(([feedId, counts]) => ({hour: new Date(hour * 3600000).toISOString(), feedId, ...counts})));
  function discardExpired() {
    const time = now();
    for (const [key, entry] of cache) {
      if (entry.until > time) continue;
      used -= entry.body.length;
      cache.delete(key);
    }
  }
  if (segmentGraceMs) setInterval(discardExpired, 5000).unref();

  async function get(url, proxyIndex, stream, meter) {
    const cacheKey = mediaCacheKey(url, proxyIndex);
    const cached = cache.get(cacheKey);
    if (cached && cached.until > now()) {
      countFeed(stream, 'cacheHits',1,meter);
      cache.delete(cacheKey); cache.set(cacheKey, cached);
      return { ...cached, cacheStatus: 'HIT' };
    }
    if (cached) { used -= cached.body.length; cache.delete(cacheKey); }
    const inFlight = pending.get(cacheKey);
    if (inFlight) {
      countFeed(stream, 'coalescedRequests',1,meter);
      return { ...await inFlight, cacheStatus: 'COALESCED' };
    }
    if (active >= maxConcurrent) throw fail('Relay is busy; retry shortly', 503);
    countFeed(stream, 'cacheMisses',1,meter);
    active++;
    const job = (async () => {
      target(url);
      const dispatcher = cncProxies[proxyIndex];
      if (proxyIndex !== undefined && !dispatcher) throw fail('CNC playback proxy unavailable', 503);
      const result = trustedProxy(url) ? await fetchTrusted(url) : dispatcher ? await fetcher(url, 0, {dispatcher, localTestMedia}) : await fetcher(url);
      if ((dispatcher||meter) && Buffer.isBuffer(result.body)) countFeed(stream, 'upstreamBytes', result.body.length,meter);
      if (!Buffer.isBuffer(result.body) || result.body.length > 32 * 1024 * 1024) throw fail('Invalid upstream response', 502);
      const playlist = result.body.subarray(0, 7).toString() === '#EXTM3U';
      if (!playlist && /text\/html|application\/json/i.test(result.type)) throw fail('Upstream returned an error document', 502);
      const entry = { ...result, playlist, stream, until: now() + (playlist ? 2000 : segmentGraceMs ?? 300000) };
      if (cacheBytes > 0 && entry.body.length > cacheBytes) countFeed(stream, 'oversizedResponses');
      if (cacheBytes > 0 && entry.body.length <= cacheBytes) {
        while (used + entry.body.length > cacheBytes && cache.size) {
          const first = cache.keys().next().value;
          const evicted = cache.get(first);
          if (evicted.until > now()) countFeed(evicted.stream, 'evictions');
          used -= evicted.body.length;
          cache.delete(first);
        }
        cache.set(cacheKey, entry); used += entry.body.length;
      }
      return entry;
    })();
    pending.set(cacheKey, job);
    try { return { ...await job, cacheStatus: cacheBytes > 0 ? 'MISS' : 'BYPASS' }; } catch(error){
      if (error.message === 'Media object exceeds 32 MiB') countFeed(stream, 'oversizedResponses');
      const u=new URL(url);const channel=u.pathname.match(/(?:live\/|\/)(\d+)(?:\.m3u8$|_\d+\.ts$)/)?.[1]||'';
      const reason=/blocked/i.test(error.message)?'blocked':/timed out|timeout/i.test(error.message)?'timeout':'fetch-failed';
      const info={host:u.hostname,channel,status:error.status||502,code:error.code||'',reason,...(/Media host blocked: ([a-z0-9.-]+)/i.test(error.message)?{blockedHost:error.message.match(/Media host blocked: ([a-z0-9.-]+)/i)[1]}:{}),at:new Date().toISOString()};
      recentFailures.delete(u.hostname+':'+channel);recentFailures.set(u.hostname+':'+channel,info);while(recentFailures.size>32)recentFailures.delete(recentFailures.keys().next().value);throw error;
    } finally { pending.delete(cacheKey); active--; }
  }
  function rewrite(text, source, expires, proxyIndex, stream, activeProxyIndex = proxyIndex, meter) {
    const liveMedia = segmentGraceMs && text.includes('#EXTINF:');
    const proxy = value => {
      const url = target(new URL(value, source).href);
      const entry = liveMedia && cache.get(mediaCacheKey(url.href, activeProxyIndex));
      if (entry && !entry.playlist && entry.until > now()) entry.until = now() + segmentGraceMs;
      return link({ url: url.href, expires, proxyIndex, stream, meter, playlist: /\.m3u8$/i.test(url.pathname) });
    };
    return text.split(/\r?\n/).map(line => {
      if (!line.trim()) return line;
      if (!line.startsWith('#')) return proxy(line.trim());
      // Also covers encryption keys, fMP4 init files, audio renditions and
      // low-latency HLS URI attributes. They must all remain HTTPS in browsers.
      return line.replace(/\bURI="([^"]+)"/g, (_, value) => `URI="${proxy(value)}"`).replace(/https?:\/\/[^\s",<>]+/gi, '[source]');
    }).join('\n');
  }
  function send(res, status, body, headers = {}) {
    const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
    res.writeHead(status, { 'Content-Length': bytes.length, 'X-Content-Type-Options': 'nosniff', ...headers });
    res.end(bytes);
  }
  async function createSession(data) {
    const url = target(data.url, true);
    const playzBridge = playzBridgeMedia(url, true);
    if (localTestMedia && !playzBridge && !trustedProxy(data.url,true) && (url.origin !== 'https://sxcce.dpdns.org' ||
        !/^\/live\/\d+\.m3u8$/.test(url.pathname) || url.search)) {
      throw fail('Paste a direct CNCverse stream URL');
    }
    const requestedProxy = data.proxyIndex;
    const stream = allocateCncProxy && url.hostname === 'sxcce.dpdns.org' ? url.href : undefined;
    if (stream && requestedProxy !== undefined) throw fail('The backend assigns a proxy at playback');
    if (!stream && ((localTestMedia && !playzBridge && !trustedProxy(data.url,true)) || requestedProxy !== undefined) &&
        ((!localTestMedia && url.hostname !== 'sxcce.dpdns.org') ||
        !Number.isInteger(requestedProxy) || requestedProxy < 0 || requestedProxy >= cncProxies.length)) {
      throw fail(localTestMedia ? 'Select a configured proxy' : 'Select a configured proxy and a direct CNC HLS link');
    }
    const proxyIndex = stream ? undefined : requestedProxy ?? cncProxyIndex(url);
    const expires = Math.min(now() + Math.max(60, Math.min(3600, Number(ttlSeconds) || 600)) * 1000, Number(data.expiresAt) || Infinity);
    if (expires <= now()) throw fail('Access has expired', 403);
    if (!stream && data.validate !== false) {
      const upstream = await get(url.href, proxyIndex);
      if (!upstream.playlist) throw fail('Source is not an HLS playlist', 502);
      rewrite(upstream.body.toString('utf8'), upstream.url || url.href, expires, proxyIndex);
    }
    const meter=trustedProxy(data.url,true)&&/^[a-f0-9]{24}$/.test(data.feedId||'')&&typeof data.feedName==='string'
      ?{id:data.feedId,name:data.feedName.slice(0,120),source:url.href}:undefined;
    return {path: link({url: url.href, expires, proxyIndex, stream, meter, playlist: true}), expiresAt: expires};
  }
  async function handle(req, res) {
    let lease,stream,meter;
    const route = new URL(req.url, 'http://relay.internal');
    const origin = req.headers.origin;
    const cors = origin && allowedOrigins.includes(origin) ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Content-Type, Authorization, Range', 'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS', 'Access-Control-Expose-Headers': 'Content-Length, Content-Range, X-Testscore-Cache', Vary: 'Origin' } : {};
    // The same-origin test page works without an explicit allowlist entry.
    const sameOrigin = origin && new URL(origin).host === req.headers.host;
    if (origin && !sameOrigin && !allowedOrigins.includes(origin)) return send(res, 403, 'Origin not allowed');
    if (req.method === 'OPTIONS') return send(res, 204, '', cors);
    try {
      if (route.pathname === '/healthz') return send(res, 200, JSON.stringify({ ok: true, cacheBytes: used, cachedObjects: cache.size, activeRequests: active,recentFailures:[...recentFailures.values()] }), { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      if (route.pathname === '/api/sessions' && req.method === 'POST') {
        if (!authorized(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''))) return send(res, 401, 'Session API key required', { ...cors, 'Cache-Control': 'no-store' });
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 16384) throw fail('Request too large', 413); chunks.push(chunk); }
        let data; try { data = JSON.parse(Buffer.concat(chunks)); } catch { throw fail('Invalid JSON'); }
        return send(res, 200, JSON.stringify(await createSession(data)), { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      }
      const match = route.pathname.startsWith(mediaPrefix + '/') &&
        route.pathname.slice(mediaPrefix.length).match(/^\/([\w-]+)\/(?:index\.m3u8|media\.ts)$/);
      if (!match || !['GET','HEAD'].includes(req.method)) return send(res, 404, 'Not found', cors);
      const session = open(match[1]);
      if (!session) return send(res, 401, 'Playback link expired or invalid', { ...cors, 'Cache-Control': 'no-store' });
      stream = session.stream;
      meter = session.meter;
      const mediaUrl = target(session.url).href;
      if (session.stream) {
        if (req.method === 'HEAD') return send(res, 200, '', { ...cors, 'Cache-Control': 'no-store' });
        lease = allocateCncProxy(session.stream);
      }
      const proxyIndex = lease?.index ?? session.proxyIndex;
      const upstream = await get(mediaUrl, proxyIndex, stream, session.meter);
      const playlist = upstream.playlist;
      let body = playlist ? Buffer.from(rewrite(upstream.body.toString('utf8'), upstream.url||session.url, session.expires, session.proxyIndex, session.stream, proxyIndex, session.meter)) : upstream.body;
      // Warm only segments from a playlist a viewer is actively requesting.
      // Pending downloads are shared with playback; never delay the playlist.
      if (prefetchSegments && playlist && req.method === 'GET' && upstream.body.includes(Buffer.from('#EXTINF:'))) {
        const segments = upstream.body.toString('utf8').split(/\r?\n/).map(line=>line.trim()).filter(line=>line && !line.startsWith('#')).slice(-2);
        for (const segment of segments) {
          try { void get(target(new URL(segment,upstream.url||session.url).href).href, proxyIndex).catch(()=>{}); } catch {}
        }
      }
      const headers = { ...cors, 'Content-Type': playlist ? 'application/vnd.apple.mpegurl' : upstream.type, 'Cache-Control': (playlist || cacheBytes <= 0) ? 'no-store' : `private, max-age=${Math.max(0, Math.min(300, Math.floor((session.expires - now()) / 1000)))}` };
      let status = 200;
      headers['X-Testscore-Cache'] = upstream.cacheStatus;
      if (!playlist && req.headers.range) {
        const range = req.headers.range.match(/^bytes=(\d*)-(\d*)$/);
        if (!range || (!range[1] && !range[2])) return send(res, 416, '', { ...headers, 'Content-Range': `bytes */${body.length}` });
        const start = range[1] ? Number(range[1]) : Math.max(0, body.length - Number(range[2]));
        const end = range[1] && range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
        if (start > end || start >= body.length) return send(res, 416, '', { ...headers, 'Content-Range': `bytes */${body.length}` });
        headers['Content-Range'] = `bytes ${start}-${end}/${body.length}`;
        headers['Accept-Ranges'] = 'bytes'; body = body.subarray(start, end + 1); status = 206;
      }
      if (req.method === 'HEAD') { res.writeHead(status, { ...headers, 'Content-Length': body.length }); res.end(); return; }
      if(session.meter)res.once('finish',()=>countFeed(stream,'outboundBytes',body.length,session.meter));
      return send(res, status, body, headers);
    } catch (error) {
      // No source URLs, signed queries or API secrets in public errors or logs.
      const status = error.status || 502;
      if((stream||meter)&&([403,404,410,429,502,504].includes(status)||error.message==="Upstream returned HTTP 503"))onMediaFailure?.(stream||meter.source);
      return send(res, status, error.status ? error.message : 'Relay request failed', { ...cors, 'Cache-Control': 'no-store', ...(status === 503 ? { 'Retry-After': '2' } : {}) });
    } finally { lease?.release(); }
  }
  return Object.assign(handle, {createSession, feedMetrics, fetchProbe});
}
