const dns = require('node:dns');
const { parsePublicUrl, resolvePublicAddresses, headerValue } = require('./public-web-capture.js');
function fail(code) { const error = new Error(code); error.code = code; return error; }

function endpoint(value) {
  let url;
  try { url = parsePublicUrl(value); } catch { throw fail('RESEARCH_INVALID_URL'); }
  if (url.protocol !== 'https:' || url.port || url.hash) throw fail('RESEARCH_INVALID_URL');
  if (url.hostname === 'data.sec.gov' && /^\/submissions\/CIK\d{10}\.json$/.test(url.pathname) && !url.search) return { url, kind: 'sec-json' };
  if (url.hostname === 'www.sec.gov' && /^\/Archives\/edgar\/data\/\d{1,10}\/\d{18}\/[a-zA-Z0-9_-]+\.(?:htm|html|txt)$/.test(url.pathname) && !url.search) return { url, kind: 'sec-text' };
  if (url.hostname === 'finnhub.io' && url.pathname === '/api/v1/company-news') {
    const params = [...url.searchParams.keys()];
    if (params.length === 3 && new Set(params).size === 3 && params.every((key) => ['symbol', 'from', 'to'].includes(key)) && /^[A-Z][A-Z0-9.-]{0,14}$/.test(url.searchParams.get('symbol')) && ['from', 'to'].every((key) => /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get(key)))) return { url, kind: 'news' };
  }
  throw fail('RESEARCH_ENDPOINT_DENIED');
}

function validateResponse(response, kind, maxBytes) {
  const status = Number(response?.status);
  if (status >= 300 && status < 400) throw fail('RESEARCH_REDIRECT_DENIED');
  if (status !== 200) throw fail(`RESEARCH_HTTP_${Number.isInteger(status) ? status : 'INVALID'}`);
  const encoding = headerValue(response.headers, 'content-encoding');
  if (encoding && encoding !== 'identity') throw fail('RESEARCH_ENCODING_DENIED');
  const type = String(headerValue(response.headers, 'content-type') || '').split(';')[0].trim().toLowerCase();
  if (!(kind === 'sec-text' ? ['text/html', 'text/plain', 'application/xhtml+xml'] : ['application/json']).includes(type)) throw fail('RESEARCH_CONTENT_TYPE');
  const body = Buffer.isBuffer(response.body) ? response.body.toString('utf8') : response.body;
  if (typeof body !== 'string' || Buffer.byteLength(body) > maxBytes || Number(headerValue(response.headers, 'content-length')) > maxBytes) throw fail('RESEARCH_SIZE_LIMIT');
  if (kind !== 'sec-text') {
    try {
      const payload = JSON.parse(body);
      if (!payload || typeof payload !== 'object' || Object.hasOwn(payload, 'error')) throw new Error();
    } catch { throw fail('RESEARCH_INVALID_PAYLOAD'); }
  }
  return body;
}

// https.request never follows redirects. lookup is pinned to the validated DNS set.
function createResearchTransport({ request = require('node:https').request } = {}) {
  return (url, { addresses, headers, maxBytes, signal }) => new Promise((resolve, reject) => {
    let req; let res; let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      if (error) { res?.destroy(); req?.destroy(); reject(error); } else resolve(value);
    };
    const abort = () => finish(fail('RESEARCH_TIMEOUT'));
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    try {
      req = request(url, {
        method: 'GET', headers, agent: false, autoSelectFamily: false, servername: url.hostname,
        lookup: (_hostname, options, callback) => options?.all ? callback(null, addresses) : callback(null, addresses[0].address, addresses[0].family)
      }, (response) => {
        res = response;
        res.once('error', () => finish(fail('RESEARCH_NETWORK_ERROR')));
        res.once('aborted', () => finish(fail('RESEARCH_TRUNCATED')));
        if (settled) { res.destroy(); return; }
        if (Number(headerValue(res.headers, 'content-length')) > maxBytes) { finish(fail('RESEARCH_SIZE_LIMIT')); return; }
        const chunks = []; let bytes = 0;
        res.on('data', (chunk) => {
          bytes += Buffer.byteLength(chunk);
          if (bytes > maxBytes) { finish(fail('RESEARCH_SIZE_LIMIT')); return; }
          chunks.push(Buffer.from(chunk));
        });
        res.once('end', () => finish(null, { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
        res.once('close', () => { if (!res.readableEnded) finish(fail('RESEARCH_TRUNCATED')); });
      });
      req.once('error', () => finish(fail('RESEARCH_NETWORK_ERROR')));
      req.end();
    } catch { finish(fail('RESEARCH_NETWORK_ERROR')); }
  });
}

function createResearchHttp({ enabled = false, secUserAgent = '', finnhub = {}, hostnameResolver = (hostname) => dns.promises.lookup(hostname, { all: true, verbatim: true }), transport = createResearchTransport(),
  maxBytes = 2 * 1024 * 1024, timeoutMs = 15000, minIntervalMs = 1100,
  cacheTtlMs = 15 * 60 * 1000, maxCacheEntries = 64, now = Date.now,
  sleep = (ms, signal) => require('node:timers/promises').setTimeout(ms, undefined, { signal })
} = {}) {
  for (const [value, minimum, maximum] of [[maxBytes, 1, 2 * 1024 * 1024], [timeoutMs, 1, 30000], [minIntervalMs, 0, 60000], [cacheTtlMs, 0, 3600000], [maxCacheEntries, 0, 128]]) {
    if (!Number.isInteger(value) || value < minimum || value > maximum) throw fail('RESEARCH_INVALID_OPTIONS');
  }
  // One instance owns its key, rate gate and cache; replace the instance on credential changes.
  finnhub = { apiKey: finnhub?.apiKey, newsAllowed: finnhub?.newsAllowed };
  let tail = Promise.resolve(); let queued = 0; let lastStart = -Infinity;
  const cache = new Map();
  return async (value) => {
    if (enabled !== true) throw fail('RESEARCH_DISABLED');
    const { url, kind } = endpoint(value);
    const headers = { Accept: kind === 'sec-text' ? 'text/html,text/plain' : 'application/json', 'Accept-Encoding': 'identity' };
    if (kind.startsWith('sec-')) {
      if (typeof secUserAgent !== 'string' || !/\S+@\S+\.\S+/.test(secUserAgent) || /[\r\n]/.test(secUserAgent)) throw fail('RESEARCH_SEC_CONTACT_REQUIRED');
      headers['User-Agent'] = secUserAgent;
    } else {
      if (typeof finnhub.apiKey !== 'string' || !finnhub.apiKey.trim() || finnhub.newsAllowed !== true || /[\r\n]/.test(finnhub.apiKey)) throw fail('RESEARCH_FINNHUB_PERMISSION_REQUIRED');
      headers['X-Finnhub-Token'] = finnhub.apiKey;
    }
    if (queued >= 32) throw fail('RESEARCH_QUEUE_FULL');
    queued++;
    const task = tail.then(async () => {
      const key = url.toString();
      const cached = cache.get(key);
      if (cached && cached.expiresAt > now()) return { ...cached.value };
      cache.delete(key);
      const controller = new AbortController();
      let timer;
      const expiresAt = now() + timeoutMs;
      const wait = async (ms) => {
        if (ms >= expiresAt - now()) throw fail('RESEARCH_BACKOFF_LIMIT');
        if (ms > 0) await sleep(ms, controller.signal);
        controller.signal.throwIfAborted();
      };
      const expired = new Promise((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(fail('RESEARCH_TIMEOUT')); }, timeoutMs);
      });
      const work = async () => {
        for (let attempt = 0; attempt < 3; attempt++) {
          await wait(Math.max(0, lastStart + minIntervalMs - now()));
          let addresses;
          try { addresses = await resolvePublicAddresses(url, hostnameResolver); } catch { throw fail('RESEARCH_DNS_DENIED'); }
          controller.signal.throwIfAborted();
          lastStart = now();
          let response;
          try { response = await transport(url, { headers, addresses, maxBytes, signal: controller.signal }); }
          catch { throw fail('RESEARCH_NETWORK_ERROR'); }
          controller.signal.throwIfAborted();
          if (Number(response?.status) === 429 && attempt < 2) {
            const retryAfter = String(headerValue(response.headers, 'retry-after') || '');
            const numericDelay = /^\d+(?:\.\d+)?$/.test(retryAfter);
            const delay = numericDelay ? Number(retryAfter) * 1000 : Math.max(0, Date.parse(retryAfter) - now());
            if (numericDelay && !Number.isFinite(delay)) throw fail('RESEARCH_BACKOFF_LIMIT');
            await wait(Math.max(1000 * (2 ** attempt), Number.isFinite(delay) ? delay : 0));
            continue;
          }
          const result = { body: validateResponse(response, kind, maxBytes), fetchedAt: new Date(now()).toISOString(), finalUrl: key };
          cache.set(key, { expiresAt: now() + cacheTtlMs, value: result });
          while (cache.size > maxCacheEntries) cache.delete(cache.keys().next().value);
          return { ...result };
        }
      };
      try { return await Promise.race([work(), expired]); } finally { clearTimeout(timer); controller.abort(); }
    });
    tail = task.catch(() => {}).finally(() => { queued--; });
    return task;
  };
}
module.exports = { createResearchHttp, createResearchTransport };
