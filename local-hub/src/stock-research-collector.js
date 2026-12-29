const { createResearchHttp } = require('./stock-research-http.js');
const { normalizeEvidence, instant } = require('./stock-research-evidence.js');
function invalid() { const error = new Error('RESEARCH_INVALID_PAYLOAD'); error.code = error.message; return error; }
function json(response) { try { return JSON.parse(response.body); } catch { throw invalid(); } }
function sourceState(accepted, rejected) { return { status: rejected ? (accepted ? 'partial' : 'error') : (accepted ? 'ok' : 'empty'), accepted, rejected }; }
function safeFailure(error) {
  // Do not trust exception messages/codes from injected providers; fixed public allow-list only.
  const allowed = new Set(['RESEARCH_DISABLED', 'RESEARCH_SEC_CONTACT_REQUIRED', 'RESEARCH_FINNHUB_PERMISSION_REQUIRED', 'RESEARCH_INVALID_PAYLOAD', 'RESEARCH_HTTP_403', 'RESEARCH_HTTP_429', 'RESEARCH_TIMEOUT', 'RESEARCH_SIZE_LIMIT', 'RESEARCH_DNS_DENIED', 'RESEARCH_REDIRECT_DENIED', 'RESEARCH_BACKOFF_LIMIT']);
  return { status: 'error', accepted: 0, rejected: 0, code: allowed.has(error?.code) ? error.code : 'RESEARCH_SOURCE_FAILED' };
}
function filingExcerpt(body) {
  if (typeof body !== 'string' || Buffer.byteLength(body) > 2 * 1024 * 1024) throw invalid();
  // Deliberately a bounded text excerpt, NOT a financial-statement or XBRL parser.
  const plain = body.replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|head|ix:header)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:#x([\da-f]+)|#(\d+)|amp|lt|gt|quot|apos|nbsp);/gi, (entity, hex, decimal) => {
      if (hex || decimal) { const code = parseInt(hex || decimal, hex ? 16 : 10); return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' '; }
      return { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ' }[entity.toLowerCase()];
    }).replace(/\s+/g, ' ').trim();
  if (plain.length < 80) throw invalid();
  return plain.slice(0, 6000);
}

function filingCandidates(payload, target, instrument, cutoff) {
  if (!/^\d{10}$/.test(instrument.cik) || /^0+$/.test(instrument.cik) || String(payload?.cik).padStart(10, '0') !== instrument.cik || !Array.isArray(payload.tickers) || !payload.tickers.includes(target.symbol) || payload.entityType !== 'operating') throw invalid();
  const recent = payload?.filings?.recent;
  const keys = ['form', 'accessionNumber', 'filingDate', 'reportDate', 'acceptanceDateTime', 'primaryDocument'];
  if (!recent || !keys.every((key) => Array.isArray(recent[key])) || recent.form.length > 1000 || !keys.every((key) => recent[key].length === recent.form.length)) throw invalid();
  const rows = []; let rejected = 0;
  for (let i = 0; i < recent.form.length; i++) {
    const form = recent.form[i];
    if (!/^(?:10-K|10-Q|8-K|20-F|6-K)(?:\/A)?$/.test(form)) continue;
    try {
      const accession = recent.accessionNumber[i]; const document = recent.primaryDocument[i];
      if (!/^\d{10}-\d{2}-\d{6}$/.test(accession) || !/^[a-zA-Z0-9_-]+\.(?:htm|html|txt)$/.test(document)) throw invalid();
      const filingDate = instant(`${recent.filingDate[i]}T00:00:00Z`).slice(0, 10);
      // Unknown acceptance time: end of filing date is conservative, never midnight look-ahead.
      const publishedAt = instant(recent.acceptanceDateTime[i] || `${filingDate}T23:59:59.999Z`);
      if (publishedAt > cutoff) throw invalid();
      const reportDate = recent.reportDate[i] ? instant(`${recent.reportDate[i]}T00:00:00Z`).slice(0, 10) : null;
      if (reportDate && reportDate > publishedAt.slice(0, 10)) throw invalid();
      const originalUrl = `https://www.sec.gov/Archives/edgar/data/${Number(instrument.cik)}/${accession.replaceAll('-', '')}/${document}`;
      if (!rows.some((row) => row.originalUrl === originalUrl)) rows.push({ form, accession, reportDate, originalUrl, publishedAt, publicationPrecision: recent.acceptanceDateTime[i] ? 'instant' : 'date-conservative' });
    } catch { rejected++; }
  }
  return { rows: rows.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).slice(0, 3), rejected, eligible: rows.length, received: recent.form.length, limited: rows.length > 3 };
}

function createResearchCollector({ enabled = false, http = createResearchHttp(), now = Date.now } = {}) {
  return async (input, { dataCutoff, instrument, marketSnapshots = {}, calendarSnapshots = [] } = {}) => {
    const target = { market: input?.market, symbol: input?.symbol, assetType: input?.assetType };
    const result = { target, dataCutoff, evidence: [], sources: {} };
    if (enabled !== true) return { ...result, status: 'disabled' };
    if (target.market !== 'US' || target.assetType !== 'stock' || !/^[A-Z][A-Z0-9.-]{0,14}$/.test(target.symbol) || instrument?.type !== 'company' || instrument.symbol !== target.symbol) return { ...result, status: 'unsupported' };
    result.dataCutoff = instant(dataCutoff);
    if (Date.parse(result.dataCutoff) > Number(now())) { const error = new Error('RESEARCH_FUTURE_CUTOFF'); error.code = error.message; throw error; }
    const seen = new Set();
    const add = (raw) => {
      const item = normalizeEvidence(raw, { dataCutoff: result.dataCutoff });
      if (seen.has(item.sourceId)) return false;
      seen.add(item.sourceId); result.evidence.push(item); return true;
    };
    try {
      const from = new Date(Date.parse(result.dataCutoff) - 14 * 86400000).toISOString().slice(0, 10);
      const url = `https://finnhub.io/api/v1/company-news?symbol=${encodeURIComponent(target.symbol)}&from=${from}&to=${result.dataCutoff.slice(0, 10)}`;
      const response = await http(url); const rows = json(response);
      if (!Array.isArray(rows)) throw invalid();
      let accepted = 0; let rejected = 0; let scanned = 0;
      for (const row of rows.slice(0, 100).sort((a, b) => (b?.datetime || 0) - (a?.datetime || 0))) {
        if (accepted >= 8) break;
        scanned++;
        try {
          if (typeof row.datetime !== 'number' || !Number.isFinite(row.datetime) || row.datetime <= 0 || (row.related && !String(row.related).split(',').map((value) => value.trim()).includes(target.symbol))) throw invalid();
          const publishedAt = new Date(row.datetime * 1000).toISOString();
          if (publishedAt < `${from}T00:00:00.000Z`) throw invalid();
          if (add({ provider: 'finnhub-news', originalUrl: row.url, publishedAt, fetchedAt: response.fetchedAt, dataAsOf: publishedAt, contentLevel: 'summary', title: row.headline, content: row.summary })) accepted++;
        } catch { rejected++; }
      }
      result.sources.news = { ...sourceState(accepted, rejected), received: rows.length, scanned, limited: rows.length > scanned };
    } catch (error) { result.sources.news = safeFailure(error); }
    try {
      if (!/^\d{10}$/.test(instrument.cik) || /^0+$/.test(instrument.cik)) throw invalid();
      const response = await http(`https://data.sec.gov/submissions/CIK${instrument.cik}.json`);
      const candidates = filingCandidates(json(response), target, instrument, result.dataCutoff);
      let accepted = 0; let rejected = candidates.rejected;
      for (const row of candidates.rows) {
        try {
          const document = await http(row.originalUrl);
          if (add({ ...row, provider: 'sec-filing', contentLevel: 'excerpt', fetchedAt: document.fetchedAt, dataAsOf: row.publishedAt, title: `${row.form} ${row.reportDate || '报告期未知'}`, content: filingExcerpt(document.body), extraction: 'bounded-text-excerpt' })) accepted++;
        } catch { rejected++; }
      }
      result.sources.filings = { ...sourceState(accepted, rejected), received: candidates.received, eligible: candidates.eligible, limited: candidates.limited };
    } catch (error) { result.sources.filings = safeFailure(error); }
    // Only explicit public snapshots; never call existing quote/settings getters here.
    for (const kind of ['quote', 'valuation']) {
      const snapshot = marketSnapshots?.[kind];
      if (!snapshot) { result.sources[kind] = { status: 'unavailable', code: 'RESEARCH_SNAPSHOT_MISSING', accepted: 0, rejected: 0 }; continue; }
      try {
        if (snapshot.symbol !== target.symbol) throw invalid();
        const positive = (value) => typeof value === 'number' && Number.isFinite(value) && value > 0;
        let content; let dataAsOf;
        if (kind === 'quote') {
          if (!positive(snapshot.currentPrice) || snapshot.currency !== 'USD') throw invalid();
          content = { symbol: target.symbol, currency: 'USD', currentPrice: snapshot.currentPrice };
          dataAsOf = snapshot.quotedAt;
        } else {
          if (![snapshot.trailingPE, snapshot.forwardPE].every((value) => value === null || positive(value)) || ![snapshot.trailingPE, snapshot.forwardPE].some(positive)) throw invalid();
          content = { symbol: target.symbol, trailingPE: snapshot.trailingPE, forwardPE: snapshot.forwardPE };
          dataAsOf = snapshot.asOf;
        }
        add({ provider: 'market-snapshot', contentLevel: 'snapshot', originalUrl: snapshot.sourceUrl, title: kind === 'quote' ? '公开报价快照' : '公开估值快照', content: JSON.stringify(content), publishedAt: null, dataAsOf, fetchedAt: snapshot.fetchedAt });
        result.sources[kind] = sourceState(1, 0);
      } catch { result.sources[kind] = sourceState(0, 1); }
    }
    if (!Array.isArray(calendarSnapshots) || !calendarSnapshots.length) result.sources.calendar = { status: 'unavailable', code: 'RESEARCH_SNAPSHOT_MISSING', accepted: 0, rejected: 0 };
    else {
      let accepted = 0; let rejected = 0;
      for (const event of calendarSnapshots.slice(0, 20)) {
        try {
          if (!['macro', 'earnings'].includes(event?.kind) || (event.kind === 'earnings' && event.symbol !== target.symbol)) throw invalid();
          if (add({ provider: event.kind === 'macro' ? 'macro-calendar' : 'earnings-calendar', contentLevel: 'schedule', originalUrl: event.sourceUrl, title: event.title, content: event.title, publishedAt: event.publishedAt, dataAsOf: event.knownAt, fetchedAt: event.fetchedAt, eventAt: event.eventAt, timeZone: event.timeZone })) accepted++;
        } catch { rejected++; }
      }
      result.sources.calendar = sourceState(accepted, rejected);
    }
    return { ...result, status: result.evidence.length ? (Object.values(result.sources).every((source) => source.status === 'ok' || source.status === 'empty') ? 'ok' : 'partial') : 'insufficient' };
  };
}
module.exports = { createResearchCollector };
