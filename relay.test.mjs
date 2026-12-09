import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createRelay, createCncProxyAllocator, downloadCncProxyList, readCncProxyEntries, mediaTarget, publicAddress, resolvePublicAddresses } from './relay.mjs';
const source = 'https://vps-65a08dc7.vps.ovh.ca/svt/hls/324993.m3u8?t=test';
const apiKey = 'operator-secret-test-abcdefghijklmnopqrstuvwxyz';
const secret = 'relay-encryption-test-abcdefghijklmnopqrstuvwxyz';
async function call(handler, path, { method = 'GET', body, headers = {} } = {}) {
  const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
  Object.assign(req, { url: path, method, headers: { host: 'relay.test', ...headers } });
  const result = {};
  const res = { writeHead(status, responseHeaders) { result.status = status; result.headers = responseHeaders; }, end(bytes) { result.body = Buffer.from(bytes || ''); } };
  await handler(req, res); return result;
}
const session = handler => call(handler, '/api/sessions', { method: 'POST', headers: { authorization: `Bearer ${apiKey}` }, body: { url: source } });
test('startup can load a Webshare pool from one private download URL', async () => {
  const url = 'https://proxy.webshare.io/api/v2/proxy/list/download/test-token/-/any/username/direct/-/?plan_id=1';
  const text = await downloadCncProxyList(url, async (target, options) => {
    assert.equal(target.href, url);
    assert.equal(options.redirect, 'error');
    return new Response('45.38.107.97:80:user:pass\n198.23.243.226:80:user:pass');
  });
  assert.deepEqual(readCncProxyEntries(undefined, text).map(({host})=>host), ['45.38.107.97', '198.23.243.226']);
  await assert.rejects(downloadCncProxyList(url.replace('proxy.webshare.io', 'example.com')), /Webshare proxy list download URL/);
  await assert.rejects(downloadCncProxyList(url, async () => {throw Error(url);}),
    error=>error.message==='Could not download the private Webshare proxy list');
});
test('production allocates CNC proxies on playback with three active streams per IP', async () => {
  let time = 0;
  const proxies = [{}, {}];
  const requests = [];
  const handler = createRelay({
    secret, apiKey, now: () => time, cncProxies: proxies, prefetchSegments: false,
    allocateCncProxy: createCncProxyAllocator(proxies.length, {now: () => time}),
    fetcher: async (url, _depth, {dispatcher}) => {
      requests.push(dispatcher);
      if (url.endsWith('/4.m3u8')) throw Object.assign(Error('Upstream returned HTTP 429'), {status: 429});
      return {url, body: Buffer.from('#EXTM3U\n'), type: 'application/vnd.apple.mpegurl'};
    },
  });
  const tickets = await Promise.all(Array.from({length: 7}, async (_, n) => (
    await handler.createSession({url: `https://sxcce.dpdns.org/live/${n + 1}.m3u8`})
  ).path));
  await call(handler, tickets[6], {method: 'HEAD'});
  assert.equal(requests.length, 0);
  for (const ticket of tickets.slice(0, 3)) assert.equal((await call(handler, ticket)).status, 200);
  assert.equal((await call(handler, tickets[3])).status, 429);
  assert.equal((await call(handler, tickets[3])).status, 429);
  for (const ticket of tickets.slice(4, 6)) assert.equal((await call(handler, ticket)).status, 200);
  assert.equal((await call(handler, tickets[6])).status, 503);
  assert.deepEqual(requests, [...Array(3).fill(proxies[0]), ...Array(4).fill(proxies[1])]);
  time += 60001;
  assert.equal((await call(handler, tickets[6])).status, 200);
  assert.equal(requests.at(-1), proxies[0]);
});
test('released feed probes advance after three checks and respect active playback slots',()=>{
  const allocate=createCncProxyAllocator(3);
  const probe=id=>{const lease=allocate(id,{probe:true});lease.release();return lease.index;};
  assert.deepEqual(Array.from({length:7},(_,i)=>probe('probe-'+i)),[0,0,0,1,1,1,2]);
  assert.deepEqual(allocate.activeStreams(),[]);
  const playing=Array.from({length:3},(_,i)=>allocate('playing-'+i));
  assert(playing.every(lease=>lease.index===0));
  assert.equal(probe('next-0'),2);
  assert.equal(probe('next-1'),2);
  assert.equal(probe('next-2'),1);
  playing.forEach(lease=>lease.release());
});
test('CNC relay assigns five channels per proxy and keeps their media on that proxy', async () => {
  const proxies = [{}, {}];
  const segmentUrl = 'https://1.c22s.cc/hlsr/a/b/c/1/d/1_2.ts';
  const requests = [];
  const handler = createRelay({
    secret, apiKey, cncProxies: proxies, prefetchSegments: false,
    fetcher: async (url, _depth, {dispatcher}) => {
      requests.push({url, dispatcher});
      return url === segmentUrl
        ? {url, body: Buffer.from([0x47]), type: 'video/mp2t'}
        : {url, body: Buffer.from(`#EXTM3U\n#EXTINF:4,\n${segmentUrl}\n`), type: 'application/vnd.apple.mpegurl'};
    },
  });
  const tickets = [];
  for (let channel = 1; channel <= 10; channel++) {
    const reply = await call(handler, '/api/sessions', {
      method: 'POST', headers: {authorization: `Bearer ${apiKey}`},
      body: {url: `https://sxcce.dpdns.org/live/${channel}.m3u8`, validate: false},
    });
    assert.equal(reply.status, 200);
    tickets.push(JSON.parse(reply.body).path);
  }
  await Promise.all(tickets.map(async ticket => {
    const playlist = await call(handler, ticket);
    const segment = playlist.body.toString().split('\n').find(line => line.startsWith('/hls/'));
    assert.equal((await call(handler, segment)).status, 200);
  }));
  assert.deepEqual(requests.filter(request => request.url !== segmentUrl).map(request => request.dispatcher),
    [...Array(5).fill(proxies[0]), ...Array(5).fill(proxies[1])]);
  assert.deepEqual(requests.filter(request => request.url === segmentUrl).map(request => request.dispatcher), proxies);
  const selected = await call(handler, '/api/sessions', {
    method: 'POST', headers: {authorization: `Bearer ${apiKey}`},
    body: {url: 'https://sxcce.dpdns.org/live/1.m3u8', proxyIndex: 1, validate: false},
  });
  const playlist = await call(handler, JSON.parse(selected.body).path);
  assert.equal(playlist.status, 200);
  assert.equal(requests.at(-1).dispatcher, proxies[1]);
  const invalid = await call(handler, '/api/sessions', {
    method: 'POST', headers: {authorization: `Bearer ${apiKey}`},
    body: {url: 'https://sxcce.dpdns.org/live/1.m3u8', proxyIndex: 2, validate: false},
  });
  assert.equal(invalid.status, 400);
});
test('site integration creates a session without scanning media and caps it at entitlement expiry', async () => {
  const handler = createRelay({secret,apiKey,now:()=>1000,fetcher:()=>{throw new Error('Must not scan media');}});
  const response = await call(handler,'/api/sessions',{method:'POST',headers:{authorization:`Bearer ${apiKey}`},body:{url:source,validate:false,expiresAt:91000}});
  assert.equal(response.status,200); assert.equal(JSON.parse(response.body).expiresAt,91000);
  const expired = await call(handler,'/api/sessions',{method:'POST',headers:{authorization:`Bearer ${apiKey}`},body:{url:source,validate:false,expiresAt:999}});
  assert.equal(expired.status,403);
});
test('local picker accepts only direct CNCverse sources and relays their public CDN segments', async () => {
  const sourceUrl = 'https://sxcce.dpdns.org/live/123.m3u8';
  const segmentUrl = 'https://cdn.example.net/video/segment.ts?token=abc';
  const dispatcher = {};
  const requests = [];
  const handler = createRelay({
    secret, apiKey, cncProxies: [dispatcher], localTestMedia: true, prefetchSegments: false,
    fetcher: async (url, _depth, options) => {
      assert.deepEqual(options, {dispatcher, localTestMedia: true});
      requests.push(url);
      return url === sourceUrl
        ? {url, body: Buffer.from(`#EXTM3U\n#EXTINF:4,\n${segmentUrl}\n`), type: 'application/vnd.apple.mpegurl'}
        : {url, body: Buffer.from([0x47]), type: 'video/mp2t'};
    },
  });
  const open = (url, proxyIndex) => call(handler, '/api/sessions', {
    method: 'POST', headers: {authorization: `Bearer ${apiKey}`},
    body: {url, proxyIndex, validate: false},
  });
  assert.equal((await open('http://127.0.0.1/playlist', 0)).status, 400);
  assert.equal((await open('https://media.example.org/live/index.m3u8', 0)).status, 400);
  assert.equal((await open(sourceUrl + '?other=1', 0)).status, 400);
  assert.equal((await open(sourceUrl)).status, 400);
  const ticket = await open(sourceUrl, 0);
  assert.equal(ticket.status, 200);
  const playlist = await call(handler, JSON.parse(ticket.body).path);
  const segment = playlist.body.toString().split('\n').find(line => line.startsWith('/hls/'));
  assert.equal((await call(handler, segment)).status, 200);
  assert.deepEqual(requests, [sourceUrl, segmentUrl]);
});
test('requires authentication, limits root sources and blocks private network targets', async () => {
  let calls = 0;
  const handler = createRelay({ secret, apiKey, fetcher: async () => { calls++; throw new Error('Must not fetch'); } });
  assert.equal((await call(handler, '/api/sessions', { method: 'POST', body: { url: source } })).status, 401);
  assert.equal((await call(handler, '/api/sessions', { method: 'POST', headers: { authorization: `Bearer ${apiKey}` }, body: { url: 'https://example.com/a.m3u8' } })).status, 400);
  assert.equal(calls, 0);
  for (const address of ['127.0.0.1','10.0.0.1','169.254.169.254','192.168.0.1','100.64.0.1','::1','::ffff:127.0.0.1','2001:db8::1','224.0.0.1']) assert.equal(publicAddress(address), false, address);
  assert.equal(publicAddress('185.245.1.73'), true);
  assert.equal(publicAddress('2606:4700:4700::1111'), true);
  for (const target of ['http://127.1/a.ts','http://169.254.169.254/latest','http://10.0.0.1/a.ts','https://evil.test/a.m3u8']) assert.throws(() => mediaTarget(target));
});
test('rewrites segments and keys, coalesces and shares cached media, preserves byte ranges and expiry', async () => {
  let time = 1000, segmentFetches = 0;
  const segment = Buffer.from([0x47,1,2,3,4,5,6,7]);
  const handler = createRelay({ secret, apiKey, now: () => time, prefetchSegments: false, fetcher: async url => {
    if (url === source) return { body: Buffer.from('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="http://185.245.1.73/hls/key.key"\n#EXTINF:6,\nhttp://185.245.1.73/hls/id/1.ts\n'), type: 'application/vnd.apple.mpegurl' };
    segmentFetches++; await new Promise(resolve => setTimeout(resolve, 5)); return { body: segment, type: 'video/mp2t' };
  } });
  const created = await session(handler); assert.equal(created.status, 200);
  const path = JSON.parse(created.body).path;
  const playlist = await call(handler, path), text = playlist.body.toString();
  assert.equal(playlist.status, 200);
  assert.equal(text.includes('185.245.1.73'), false);
  assert.equal(text.includes('http://'), false);
  const keyPath = text.match(/URI="([^"]+)"/)[1]; assert.ok(keyPath.startsWith('/hls/'));
  const media = text.split('\n').find(line => line.startsWith('/hls/'));
  const [a,b] = await Promise.all([call(handler, media), call(handler, media)]);
  assert.equal(a.status, 200); assert.deepEqual(b.body, segment); assert.equal(segmentFetches, 1);
  assert.deepEqual([a.headers['X-Testscore-Cache'],b.headers['X-Testscore-Cache']].sort(),['COALESCED','MISS']);
  const range = await call(handler, media, { headers: { range: 'bytes=2-4' } });
  assert.equal(range.status, 206); assert.deepEqual(range.body, segment.subarray(2,5));
  assert.equal(range.headers['Content-Range'], 'bytes 2-4/8'); assert.equal(segmentFetches, 1);
  assert.equal(range.headers['X-Testscore-Cache'],'HIT');
  const second = JSON.parse((await session(handler)).body).path;
  assert.equal(second, path, 'stable links within a session avoid segment identity churn');
  assert.equal((await call(handler, media.replace(/\/hls\//, '/hls/bad'))).status, 401);
  time += 600001; assert.equal((await call(handler, media)).status, 401);
});
test('rolling cache shares media until the last playlist observation plus grace', async () => {
  let time = 1000, segmentNumber = 1, mediaFetches = 0;
  const handler = createRelay({ secret, apiKey, now: () => time, segmentGraceMs: 30000, prefetchSegments: false,
    fetcher: async url => url === source
      ? { body: Buffer.from('#EXTM3U\n#EXTINF:10,\nhttp://185.245.1.73/hls/id/' + segmentNumber + '.ts\n'), type: 'application/vnd.apple.mpegurl' }
      : { body: Buffer.from(String(++mediaFetches)), type: 'video/mp2t' } });
  const path = JSON.parse((await session(handler)).body).path;
  const playlist = await call(handler, path);
  const media = playlist.body.toString().split('\n').find(line => line.startsWith('/hls/'));
  await Promise.all([call(handler, media), call(handler, media)]);
  assert.equal(mediaFetches, 1);
  time += 25000;
  await call(handler, path);
  segmentNumber = 2;
  time += 20000;
  await call(handler, path);
  await call(handler, media);
  assert.equal(mediaFetches, 1);
  time += 10001;
  await call(handler, media);
  assert.equal(mediaFetches, 2);
});
test('private playlist children and upstream failures do not become playable sessions', async () => {
  const privateHandler = createRelay({ secret, apiKey, fetcher: async () => ({ body: Buffer.from('#EXTM3U\nhttp://169.254.169.254/secret.ts'), type: 'application/vnd.apple.mpegurl' }) });
  assert.equal((await session(privateHandler)).status, 502);
  const rejected = createRelay({ secret, apiKey, fetcher: async () => { throw Object.assign(new Error('Upstream returned HTTP 403'), { status: 403 }); } });
  const response = await session(rejected);
  assert.equal(response.status, 403); assert.equal(response.body.toString(), 'Upstream returned HTTP 403');
});
test('variants, alternate audio, init maps and suffix ranges use the signed relay', async () => {
  const handler = createRelay({ secret, apiKey, fetcher: async url => url === source
    ? { body: Buffer.from('#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,URI="audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1000000\nvariant.m3u8\n'), type: 'application/vnd.apple.mpegurl' }
    : url.endsWith('variant.m3u8') ? { body: Buffer.from('#EXTM3U\n#EXT-X-MAP:URI="http://185.245.1.73/hls/init.mp4"\nhttp://185.245.1.73/hls/seg.m4s'), type: 'application/vnd.apple.mpegurl' }
    : { body: Buffer.from('12345678'), type: 'video/mp4' } });
  const path = JSON.parse((await session(handler)).body).path;
  const root = (await call(handler, path)).body.toString();
  assert.ok(root.match(/URI="\/hls\//));
  const variant = root.split('\n').find(line => line.startsWith('/hls/'));
  const playlist = (await call(handler, variant)).body.toString();
  assert.ok(playlist.includes('#EXT-X-MAP:URI="/hls/'));
  const media = playlist.split('\n').find(line => line.startsWith('/hls/'));
  const range = await call(handler, media, { headers: { range: 'bytes=-3' } });
  assert.equal(range.status, 206); assert.equal(range.body.toString(), '678');
  assert.equal((await call(handler, media, { headers: { range: 'bytes=999-' } })).status, 416);
});

test('active playlists prefetch recent segments without blocking and viewers share each download', async () => {
  const calls=[]; let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const handler=createRelay({secret,apiKey,fetcher:async url=>{
    if(url===source)return {body:Buffer.from('#EXTM3U\n#EXTINF:10,\nold.ts\n#EXTINF:10,\nrecent.ts\n#EXTINF:10,\nnew.ts\n'),type:'application/vnd.apple.mpegurl'};
    calls.push(url);await gate;return {body:Buffer.from('complete-segment'),type:'video/mp2t'};
  }});
  const created=await call(handler,'/api/sessions',{method:'POST',headers:{authorization:`Bearer ${apiKey}`},body:{url:source,validate:false}});
  assert.equal(calls.length,0,'issuing a session must not start ingest');
  const playlist=await call(handler,JSON.parse(created.body).path);
  assert.equal(playlist.status,200,'playlist returns while segments are still downloading');
  assert.equal(calls.length,2);assert.ok(calls.every(url=>!url.endsWith('old.ts')));
  const path=playlist.body.toString().split('\n').filter(line=>line.startsWith('/hls/')).at(-1);
  const viewers=Promise.all([call(handler,path),call(handler,path)]);
  release();const replies=await viewers;
  assert.equal(calls.length,2,'both viewers use the existing prefetch');
  assert.ok(replies.every(reply=>reply.status===200&&reply.body.toString()==='complete-segment'));
});

test('shared ingest supports 24 simultaneous playlists without extra prefetch requests',async()=>{
 let release,calls=0;const gate=new Promise(resolve=>{release=resolve;});
 const handler=createRelay({secret,apiKey,prefetchSegments:false,fetcher:async()=>{calls++;await gate;return {body:Buffer.from('#EXTM3U\n#EXTINF:4,\nhttp://185.245.1.73/segment.ts\n'),type:'application/vnd.apple.mpegurl'};}});
 const paths=await Promise.all(Array.from({length:24},async(_,i)=>{const response=await call(handler,'/api/sessions',{method:'POST',headers:{authorization:`Bearer ${apiKey}`},body:{url:`https://sxcce.dpdns.org/live/${i+1}.m3u8`,validate:false}});return JSON.parse(response.body).path;}));
 const work=paths.map(path=>call(handler,path));release();const results=await Promise.all(work);
 assert(results.every(response=>response.status===200));assert.equal(calls,24);
});

test('relative HLS segments resolve against the final redirected playlist URL',async()=>{
 const final='http://185.245.1.73/resolved/master.m3u8';const fetched=[];
 const handler=createRelay({secret,apiKey,prefetchSegments:false,fetcher:async url=>{fetched.push(url);return url===source?{url:final,body:Buffer.from('#EXTM3U\n#EXTINF:4,\nsegment.ts\n'),type:'application/vnd.apple.mpegurl'}:{body:Buffer.from('video'),type:'video/mp2t'};}});
 const created=await session(handler);const manifest=await call(handler,JSON.parse(created.body).path);
 const child=manifest.body.toString().split('\n').find(line=>line&&!line.startsWith('#'));
 assert.equal((await call(handler,child)).status,200);assert.equal(fetched.at(-1),'http://185.245.1.73/resolved/segment.ts');
});

test('DNS fallback handles resolver failures while rejecting private destinations',async()=>{
 const missing=async()=>{throw Object.assign(Error('missing'),{code:'ENOTFOUND'});};
 assert.deepEqual(await resolvePublicAddresses('sxcce.dpdns.org',{resolver:missing,fallback:async()=>[{address:'1.1.1.1',family:4}]}),[{address:'1.1.1.1',family:4}]);
 await assert.rejects(resolvePublicAddresses('sxcce.dpdns.org',{resolver:missing,fallback:async()=>[{address:'127.0.0.1',family:4}]}),/blocked/);
 await assert.rejects(resolvePublicAddresses('sxcce.dpdns.org',{resolver:async()=>[{address:'10.0.0.1',family:4}],fallback:async()=>{throw Error('must not bypass blocked DNS');}}),/blocked/);
});

test('CNC CDN hosts are allowed only for provider segment paths',()=>{
 for(const host of ['8904163.c22s.cc','8185086.m08vn.cc']){
  const segment=`https://${host}/hlsr/token/a/b/3071/token/3071_100.ts`;
  assert.equal(mediaTarget(segment).hostname,host);
  for(const bad of [segment.replace(host,host+'.evil.test'),segment.replace('/3071_100.ts','/other.ts'),segment+'?redirect=1',`https://${host}/admin`])assert.throws(()=>mediaTarget(bad));
 }
});
test('an upstream 403 removes the failed source from playability screening, not an unrelated channel',async()=>{
 const blocked='https://sxcce.dpdns.org/live/1527817.m3u8',failures=[];const handler=createRelay({secret,apiKey,localTestMedia:true,allocateCncProxy:()=>({index:0,release(){}}),cncProxies:[{}],onMediaFailure:url=>failures.push(url),fetcher:async()=>{throw Object.assign(Error('Upstream forbidden'),{status:403});}});
 const created=await call(handler,'/api/sessions',{method:'POST',headers:{authorization:`Bearer ${apiKey}`},body:{url:blocked,validate:false}});assert.equal(created.status,200);const result=await call(handler,JSON.parse(created.body).path);assert.equal(result.status,403);assert.deepEqual(failures,[blocked]);
});
