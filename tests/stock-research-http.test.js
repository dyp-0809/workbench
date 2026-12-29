const test = require('node:test');
const assert = require('node:assert/strict');
const shared = require('../local-hub/src/public-web-capture.js');
const researchHttp = () => require('../local-hub/src/stock-research-http.js');
const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
const secUrl = 'https://data.sec.gov/submissions/CIK0000320193.json';
const ok = (body = '{}', headers = {}) => ({ status: 200, headers: { 'content-type': 'application/json', ...headers }, body });
const fixtureOptions = { enabled: true, secUserAgent: 'Fixture Test contact@example.invalid', hostnameResolver: publicDns, minIntervalMs: 0 };
test('只允许固定HTTPS端点，拒绝私网DNS、所有重定向、压缩/异常类型与超大响应', async () => {
  const { createResearchHttp } = researchHttp();
  let calls = 0;
  const request = createResearchHttp({ ...fixtureOptions, transport: async () => { calls++; return ok(); } });
  for (const url of ['https://evil.example/x', 'http://data.sec.gov/submissions/CIK0000320193.json',
    'https://data.sec.gov:444/submissions/CIK0000320193.json', 'https://www.sec.gov/secret',
    'https://finnhub.io/api/v1/company-news?token=secret', 'https://data.sec.gov/submissions/CIK0000320193.json?token=x',
    'http://127.0.0.1/', 'https://data.sec.gov.evil.example/x', 'https://user:pass@data.sec.gov/submissions/CIK0000320193.json']) {
    await assert.rejects(request(url), /RESEARCH_/);
  }
  assert.equal(calls, 0);
  await assert.rejects(createResearchHttp({ ...fixtureOptions, hostnameResolver: async () => [{ address: '10.0.0.1', family: 4 }], transport: async () => { calls++; return ok(); } })(secUrl), /RESEARCH_/);
  assert.equal(calls, 0);
  for (const response of [
    { status: 302, headers: { location: 'https://www.sec.gov/Archives/edgar/data/1/000000000126000001/a.htm' }, body: '' },
    ok('{}', { 'content-encoding': 'gzip' }), ok('{}', { 'content-type': 'image/png' }),
    ok('{}', { 'content-length': '100' }), ok('x'.repeat(65))
  ]) await assert.rejects(createResearchHttp({ ...fixtureOptions, maxBytes: 64, transport: async () => response })(secUrl), /RESEARCH_/);
  let options;
  await createResearchHttp({ ...fixtureOptions, transport: async (_url, opts) => { options = opts; return ok(); } })(secUrl);
  assert.deepEqual(options.addresses, await publicDns());
  assert.equal(options.headers['Accept-Encoding'], 'identity');
});
test('默认关闭且无联系标识/权限时不执行DNS或网络；凭证不用URL传送', async () => {
  const { createResearchHttp } = researchHttp();
  let calls = 0;
  const deps = { hostnameResolver: async () => { calls++; return publicDns(); }, transport: async () => { calls++; return ok(); } };
  await assert.rejects(createResearchHttp(deps)(secUrl), /RESEARCH_DISABLED/);
  await assert.rejects(createResearchHttp({ ...deps, enabled: true })(secUrl), /RESEARCH_SEC_CONTACT_REQUIRED/);
  await assert.rejects(createResearchHttp({ ...deps, enabled: true })('https://finnhub.io/api/v1/company-news?symbol=AAPL&from=2026-10-01&to=2026-10-15'), /RESEARCH_FINNHUB_PERMISSION_REQUIRED/);
  assert.equal(calls, 0);
  let observed;
  const request = createResearchHttp({ ...deps, enabled: true, finnhub: { apiKey: 'fixture-token', newsAllowed: true }, transport: async (url, opts) => { observed = { url: url.toString(), opts }; return ok('[]'); } });
  await request('https://finnhub.io/api/v1/company-news?symbol=AAPL&from=2026-10-01&to=2026-10-15');
  assert.equal(observed.opts.headers['X-Finnhub-Token'], 'fixture-token');
  assert.equal(observed.url.includes('fixture-token'), false);
});
test('串行限速、有限429退避与成功缓存，缓存不推进抓取时间且隔离调用者修改', async () => {
  const { createResearchHttp } = researchHttp();
  let clock = Date.parse('2026-10-15T20:00:00Z');
  const starts = []; const waits = []; let count = 0;
  const request = createResearchHttp({ ...fixtureOptions, minIntervalMs: 1100, now: () => clock,
    sleep: async (ms) => { waits.push(ms); clock += ms; }, cacheTtlMs: 10000, maxCacheEntries: 1,
    transport: async () => { starts.push(clock); return ++count === 1 ? { status: 429, headers: { 'retry-after': '2' }, body: '' } : ok(); }
  });
  const [a, b] = await Promise.all([request(secUrl), request(secUrl)]);
  assert.equal(count, 2); assert.deepEqual(waits, [2000]);
  assert.equal(starts[1] - starts[0], 2000);
  a.body = 'mutated'; clock += 100;
  assert.equal((await request(secUrl)).body, '{}');
  assert.equal(b.fetchedAt, '2026-10-15T20:00:02.000Z');
  await request(secUrl.replace('320193', '789019'));
  assert.equal(starts[2] - starts[1], 1100);
  await request(secUrl); assert.equal(count, 4); // bounded cache evicted first key
  clock += 10001; await request(secUrl); assert.equal(count, 5);
  let failures = 0;
  const retry = createResearchHttp({ ...fixtureOptions, now: () => clock, sleep: async (ms) => { clock += ms; }, transport: async () => { failures++; return { status: 429, headers: {}, body: '' }; } });
  await assert.rejects(retry(secUrl), /RESEARCH_HTTP_429/); assert.equal(failures, 3);
  await assert.rejects(retry(secUrl), /RESEARCH_HTTP_429/); assert.equal(failures, 6); // failures never cached
});

test('总期限包含DNS/网络与退避，超长Retry-After不提前重试，异常不泄漏密钥', async () => {
  const { createResearchHttp } = researchHttp();
  for (const deps of [
    { hostnameResolver: async () => new Promise(() => {}), transport: async () => ok() },
    { transport: async () => new Promise(() => {}) }
  ]) await assert.rejects(createResearchHttp({ ...fixtureOptions, timeoutMs: 15, ...deps })(secUrl), /RESEARCH_TIMEOUT/);
  let calls = 0;
  for (const retryAfter of ['999', '9'.repeat(400)]) {
    await assert.rejects(createResearchHttp({ ...fixtureOptions, timeoutMs: 5000, sleep: async () => {}, transport: async () => { calls++; return { status: 429, headers: { 'retry-after': retryAfter }, body: '' }; } })(secUrl), /RESEARCH_BACKOFF_LIMIT/);
  }
  assert.equal(calls, 2);
  await assert.rejects(createResearchHttp({ ...fixtureOptions, transport: async () => { throw new Error('credential=fixture-secret'); } })(secUrl), (error) => error.message === 'RESEARCH_NETWORK_ERROR');
});

test('拒绝无界配置和队列过载；已超时工作晚返回不得污染缓存', async () => {
  const { createResearchHttp } = researchHttp();
  for (const options of [{ timeoutMs: Infinity }, { maxBytes: -1 }, { maxCacheEntries: -1 }, { maxCacheEntries: Infinity }, { cacheTtlMs: NaN }, { minIntervalMs: -1 }]) assert.throws(() => createResearchHttp(options), /RESEARCH_INVALID_OPTIONS/);
  let finish; let count = 0;
  const request = createResearchHttp({ ...fixtureOptions, timeoutMs: 15, transport: async () => { count++; return count === 1 ? new Promise((resolve) => { finish = resolve; }) : ok('{"value":"new"}'); } });
  await assert.rejects(request(secUrl), /RESEARCH_TIMEOUT/);
  finish(ok('{"value":"late"}')); await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await request(secUrl)).body, '{"value":"new"}'); assert.equal(count, 2);
  const pending = createResearchHttp({ ...fixtureOptions, timeoutMs: 15, transport: async () => new Promise(() => {}) });
  const tasks = Array.from({ length: 33 }, (_, index) => pending(secUrl.replace('320193', String(320193 + index))));
  const settled = await Promise.allSettled(tasks);
  assert.equal(settled[32].reason.code, 'RESEARCH_QUEUE_FULL');
});

test('JSON错误响应不缓存，手动重试能取得修复后的有效材料', async () => {
  const { createResearchHttp } = researchHttp();
  for (const bad of ['{broken', '{"error":"fixture permission denied"}']) {
    let calls = 0;
    const request = createResearchHttp({ ...fixtureOptions, transport: async () => ok(++calls === 1 ? bad : '{}') });
    await assert.rejects(request(secUrl), /RESEARCH_INVALID_PAYLOAD/);
    assert.equal((await request(secUrl)).body, '{}'); assert.equal(calls, 2);
  }
});

test('原生传输固定DNS地址/SNI且流式限量、取消与截断失败，不跟随重定向', async () => {
  const { createResearchTransport } = researchHttp();
  const { EventEmitter } = require('node:events');
  const { Readable } = require('node:stream');
  for (const mode of ['ok', 'oversize', 'declared', 'abort', 'redirect', 'truncated']) {
    let options; let destroyed = false;
    const controller = new AbortController();
    const request = (_url, opts, callback) => {
      options = opts;
      const req = new EventEmitter();
      req.destroy = () => { destroyed = true; };
      req.end = () => queueMicrotask(() => {
        if (mode === 'abort') { controller.abort(); return; }
        const res = Readable.from(mode === 'oversize' ? [Buffer.alloc(20), Buffer.alloc(60)] : [Buffer.from('{}')]);
        res.headers = { 'content-type': 'application/json', ...(mode === 'declared' ? { 'content-length': '10000' } : {}) };
        res.statusCode = mode === 'redirect' ? 302 : 200;
        callback(res);
        if (mode === 'truncated') { res.emit('aborted'); }
      });
      return req;
    };
    const promise = createResearchTransport({ request })(new URL(secUrl), { addresses: await publicDns(), headers: {}, maxBytes: 64, signal: controller.signal });
    if (['oversize', 'declared', 'abort', 'truncated'].includes(mode)) await assert.rejects(promise, /RESEARCH_/);
    else assert.equal((await promise).status, mode === 'redirect' ? 302 : 200);
    assert.equal(options.servername, 'data.sec.gov');
    assert.equal(options.agent, false);
    await new Promise((resolve) => options.lookup('data.sec.gov', {}, (_err, address, family) => { assert.equal(address, '93.184.216.34'); assert.equal(family, 4); resolve(); }));
    if (mode === 'abort') assert.equal(destroyed, true);
  }
});

test('研究复用公开URL与DNS安全primitive，旧采集入口保持可用', async () => {
  assert.equal(typeof shared.parsePublicUrl, 'function');
  assert.equal(typeof shared.resolvePublicAddresses, 'function');
  assert.equal(typeof shared.headerValue, 'function');
  assert.equal(typeof shared.createPublicWebCapture, 'function');
  assert.throws(() => shared.parsePublicUrl('http://[::ffff:127.0.0.1]/'));
  await assert.rejects(shared.resolvePublicAddresses(new URL('https://www.sec.gov/'), async () => [
    { address: '93.184.216.34', family: 4 }, { address: '10.1.1.1', family: 4 }
  ]));
});
