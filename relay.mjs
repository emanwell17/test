import {Agent,fetch as upstreamFetch} from 'undici';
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
export function mediaTarget(value, root = false) {
  const url = new URL(value);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (url.username || url.password || url.port || url.hash) throw fail('Invalid media address');
  if (root) {
    const old=url.protocol==='https:'&&host==='vps-65a08dc7.vps.ovh.ca'&&/^\/(?:svt|trtv|d4k|dino|cloud)\/hls\/\d+\.m3u8$/i.test(url.pathname);
    const cnc=url.protocol==='https:'&&host==='sxcce.dpdns.org'&&/^\/live\/\d+\.m3u8$/.test(url.pathname)&&!url.search;
    const easyplay=url.origin==='http://85.137.55.250'&&!url.search&&/^\/live\/[^/]+\/[^/]+\/\d+\.m3u8$/.test(url.pathname);
    const pengu=url.origin==='https://pengu.uk'&&/^\/hls\/pengutv\/[\w-]+\/index\.m3u8$/.test(url.pathname)&&url.searchParams.has('psig')&&[...url.searchParams.keys()].every(k=>k==='psig');
    const stremverse=url.origin==='https://stremverse1.alwaysdata.net'&&/^\/sv-s\d+\/[a-f0-9]{32}\.m3u8$/.test(url.pathname)&&!url.search;
    if(!old&&!cnc&&!easyplay&&!pengu&&!stremverse)throw fail('Use a direct IPTV HLS link from the configured provider');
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
  } else if(/^\d+\.(?:t\d{2}m|c22s|c29s|j18m)\.cc$/.test(host)){
    if(!['http:','https:'].includes(url.protocol)||!/^\/hlsr\/[^/]+\/[^/]+\/[^/]+\/(\d+)\/[^/]+\/\1_\d+\.ts$/.test(url.pathname)||url.search)throw fail('Media path blocked',502);
  } else if (isIP(host)) {
    // These addresses are accepted ONLY from a provider playlist, and are sealed
    // into a server-created token. There is no public URL-fetch endpoint.
    if (!publicAddress(host) || !['http:', 'https:'].includes(url.protocol)) throw fail('Media destination blocked', 502);
  } else if (host !== 'vps-65a08dc7.vps.ovh.ca' || url.protocol !== 'https:') throw fail('Media host blocked: '+host, 502);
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
export async function fetchMedia(value,redirects=0,options={}){
 const url=mediaTarget(value);if(redirects>3)throw fail('Too many upstream redirects',502);
 const easyplay=url.hostname==='85.137.55.250'||url.hostname==='stariptv.me'||/^[a-z0-9]{8}\.fhvpnw\.com$/.test(url.hostname)||/^\d+\.(?:c29s|j18m)\.cc$/.test(url.hostname);
 const response=await upstreamFetch(url,{dispatcher:upstreamAgent,redirect:'manual',signal:options.signal||AbortSignal.timeout(60000),headers:{Accept:'*/*','Accept-Encoding':'identity','User-Agent':easyplay?'VLC/3.0.20 LibVLC/3.0.20':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'}});
 if([301,302,303,307,308].includes(response.status)&&response.headers.get('location')){
  const next=mediaTarget(new URL(response.headers.get('location'),url).href);await response.body?.cancel();return fetchMedia(next.href,redirects+1,options);
 }
 if(!response.ok){await response.body?.cancel();throw fail(`Upstream returned HTTP ${response.status}`,response.status>=400&&response.status<600?response.status:502);}
 if(options.stream)return response;
 const chunks=[];let size=0;
 if(response.body)for await(const chunk of response.body){size+=chunk.length;if(size>32*1024*1024)throw fail('Media object exceeds 32 MiB',502);chunks.push(Buffer.from(chunk));}
 return {url:url.href,body:Buffer.concat(chunks),type:response.headers.get('content-type')||'application/octet-stream'};
}

export function createRelay({ secret, apiKey, allowedOrigins = [], ttlSeconds = 600, cacheBytes = 64 * 1024 * 1024, maxConcurrent=64, prefetchSegments=true, fetcher = fetchMedia, now = Date.now } = {}) {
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
  const link = payload => `/hls/${seal(payload)}/${payload.playlist ? 'index.m3u8' : 'media.ts'}`;
  async function get(url) {
    const cached = cache.get(url);
    if (cached && cached.until > now()) { cache.delete(url); cache.set(url, cached); return cached; }
    if (cached) { used -= cached.body.length; cache.delete(url); }
    if (pending.has(url)) return pending.get(url);
    if (active >= maxConcurrent) throw fail('Relay is busy; retry shortly', 503);
    active++;
    const job = (async () => {
      mediaTarget(url);
      const result = await fetcher(url);
      if (!Buffer.isBuffer(result.body) || result.body.length > 32 * 1024 * 1024) throw fail('Invalid upstream response', 502);
      const playlist = result.body.subarray(0, 7).toString() === '#EXTM3U';
      if (!playlist && /text\/html|application\/json/i.test(result.type)) throw fail('Upstream returned an error document', 502);
      const entry = { ...result, playlist, until: now() + (playlist ? 2000 : 300000) };
      if (entry.body.length <= cacheBytes) {
        while (used + entry.body.length > cacheBytes && cache.size) { const first = cache.keys().next().value; used -= cache.get(first).body.length; cache.delete(first); }
        cache.set(url, entry); used += entry.body.length;
      }
      return entry;
    })();
    pending.set(url, job);
    try { return await job; } catch(error){
      const u=new URL(url);const channel=u.pathname.match(/(?:live\/|\/)(\d+)(?:\.m3u8$|_\d+\.ts$)/)?.[1]||'';
      const reason=/blocked/i.test(error.message)?'blocked':/timed out|timeout/i.test(error.message)?'timeout':'fetch-failed';
      const info={host:u.hostname,channel,status:error.status||502,code:error.code||'',reason,...(/Media host blocked: ([a-z0-9.-]+)/i.test(error.message)?{blockedHost:error.message.match(/Media host blocked: ([a-z0-9.-]+)/i)[1]}:{}),at:new Date().toISOString()};
      recentFailures.delete(u.hostname+':'+channel);recentFailures.set(u.hostname+':'+channel,info);while(recentFailures.size>32)recentFailures.delete(recentFailures.keys().next().value);throw error;
    } finally { pending.delete(url); active--; }
  }
  function rewrite(text, source, expires) {
    const proxy = value => {
      const url = mediaTarget(new URL(value, source).href);
      return link({ url: url.href, expires, playlist: /\.m3u8$/i.test(url.pathname) });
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
  return async function handle(req, res) {
    const route = new URL(req.url, 'http://relay.internal');
    const origin = req.headers.origin;
    const cors = origin && allowedOrigins.includes(origin) ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Content-Type, Authorization, Range', 'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS', 'Access-Control-Expose-Headers': 'Content-Length, Content-Range', Vary: 'Origin' } : {};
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
        const url = mediaTarget(data.url, true);
        const expires = Math.min(now() + Math.max(60, Math.min(3600, Number(ttlSeconds) || 600)) * 1000, Number(data.expiresAt) || Infinity);
        if (expires <= now()) throw fail('Access has expired', 403);
        if (data.validate !== false) {
          const upstream = await get(url.href);
          if (!upstream.playlist) throw fail('Source is not an HLS playlist', 502);
          rewrite(upstream.body.toString('utf8'), upstream.url||url.href, expires);
        }
        return send(res, 200, JSON.stringify({ path: link({ url: url.href, expires, playlist: true }), expiresAt: expires }), { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      }
      const match = route.pathname.match(/^\/hls\/([\w-]+)\/(?:index\.m3u8|media\.ts)$/);
      if (!match || !['GET','HEAD'].includes(req.method)) return send(res, 404, 'Not found', cors);
      const session = open(match[1]);
      if (!session) return send(res, 401, 'Playback link expired or invalid', { ...cors, 'Cache-Control': 'no-store' });
      const upstream = await get(mediaTarget(session.url).href);
      const playlist = upstream.playlist;
      let body = playlist ? Buffer.from(rewrite(upstream.body.toString('utf8'), upstream.url||session.url, session.expires)) : upstream.body;
      // Warm only segments from a playlist a viewer is actively requesting.
      // Pending downloads are shared with playback; never delay the playlist.
      if (prefetchSegments && playlist && req.method === 'GET' && upstream.body.includes(Buffer.from('#EXTINF:'))) {
        const segments = upstream.body.toString('utf8').split(/\r?\n/).map(line=>line.trim()).filter(line=>line && !line.startsWith('#')).slice(-2);
        for (const segment of segments) {
          try { void get(mediaTarget(new URL(segment,upstream.url||session.url).href).href).catch(()=>{}); } catch {}
        }
      }
      const headers = { ...cors, 'Content-Type': playlist ? 'application/vnd.apple.mpegurl' : upstream.type, 'Cache-Control': playlist ? 'no-store' : `private, max-age=${Math.max(0, Math.min(300, Math.floor((session.expires - now()) / 1000)))}` };
      let status = 200;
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
      return send(res, status, body, headers);
    } catch (error) {
      // No source URLs, signed queries or API secrets in public errors or logs.
      const status = error.status || 502;
      return send(res, status, error.status ? error.message : 'Relay request failed', { ...cors, 'Cache-Control': 'no-store', ...(status === 503 ? { 'Retry-After': '2' } : {}) });
    }
  };
}
