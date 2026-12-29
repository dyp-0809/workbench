const { isDeepStrictEqual } = require('node:util');
const { createResearchStore, researchTarget, failure, safeMetadata, RESEARCH_TABLES } = require('./stock-research-store.js');
const { prepareResearchInput } = require('./stock-research-report.js');
const { normalizeResearchBackup } = require('./stock-research-backup.js');

function createStockResearch({ db, config = {}, now = Date.now } = {}) {
  const enabled = config.enabled === true;
  const collect = config.collect;
  const generate = config.generate;
  const activeRuns = new Set();
  const store = createResearchStore({ db, now, allowMigration: enabled && config.allowMigration === true });
  // Separate explicit operator action after verifying no other worker is alive.
  if (enabled && config.recoverInterruptedRuns === true && store.ready()) store.recoverInterruptedRuns();
  function targets() {
    const unique = new Map();
    for (const row of db.prepare("SELECT market,symbol,asset_type FROM stock.stock_positions WHERE market='US' AND asset_type='stock' AND quantity>0 ORDER BY created_at,rowid").all()) {
      try {
        const target = researchTarget({ market: row.market, symbol: row.symbol, assetType: row.asset_type });
        unique.set(target.symbol, target);
      } catch { /* Unsupported legacy identities are not research candidates. */ }
    }
    return [...unique.values()];
  }
  function requestTarget(input) {
    if (!input || Array.isArray(input) || Object.keys(input).length !== 3 || Object.keys(input).some(key => !['market','symbol','assetType'].includes(key))) throw failure('RESEARCH_INVALID_REQUEST');
    return researchTarget(input);
  }
  async function run(input) {
    if (!enabled) throw failure('RESEARCH_DISABLED');
    if (!store.ready()) throw failure('RESEARCH_STORAGE_DISABLED');
    if (typeof collect !== 'function' || typeof generate !== 'function') throw failure('RESEARCH_NOT_CONFIGURED');
    const target = requestTarget(input);
    if (!targets().some(item => item.symbol === target.symbol)) throw failure('RESEARCH_NOT_HELD');
    const started = store.start(target);
    activeRuns.add(started.id);
    try {
      const dataCutoff = started.startedAt;
      // No credentials, position records, notes or client-supplied material cross this boundary.
      const collection = await collect({ ...target }, { dataCutoff });
      if (!isDeepStrictEqual(collection?.target, target) || collection?.dataCutoff !== dataCutoff) throw failure('RESEARCH_INVALID_EVIDENCE');
      const prepared = prepareResearchInput(collection, { now });
      const snapshot = { target: prepared.target, evidence: prepared.evidence, sources: prepared.sources, dataCutoff: prepared.dataCutoff, status: collection.status };
      store.recordCollection(started.id, snapshot);
      const report = await generate(structuredClone(snapshot));
      // Defend against an injected generator returning another run's evidence or identity.
      for (const key of ['target','evidence','sources','dataCutoff']) if (!isDeepStrictEqual(report?.[key], snapshot[key])) throw Object.assign(failure('RESEARCH_INVALID_REPORT'), safeMetadata(report));
      let saved;
      try { saved = store.succeed(started.id, report); } catch (cause) {
        const validationCodes = new Set(['RESEARCH_INVALID_REPORT','RESEARCH_INVALID_EVIDENCE','RESEARCH_INVALID_CITATION','RESEARCH_INSUFFICIENT_EVIDENCE','RESEARCH_UNSUPPORTED_CONCLUSION','RESEARCH_INVALID_EVENT']);
        throw Object.assign(failure(validationCodes.has(cause?.code) ? cause.code : 'RESEARCH_STORAGE_FAILED'), safeMetadata(report));
      }
      return { run: store.getRun(started.id), report: saved };
    } catch (cause) {
      const failed = store.fail(started.id, cause);
      throw Object.assign(failure(failed.errorCode), { run: failed });
    } finally {
      activeRuns.delete(started.id);
    }
  }
  async function handle({ request, pathname, url, response, sendJson, parseRequest }) {
    try {
      if (request.method === 'GET' && pathname === '/v1/stock-research') {
        return sendJson(response, 200, { enabled, ready: store.ready(), configured: typeof collect === 'function' && typeof generate === 'function', targets: targets().map(target => ({ target, latestReport: store.listReports(target)[0] || null, latestRun: store.listRuns(target)[0] || null })) });
      }
      if (request.method === 'GET' && pathname === '/v1/stock-research/reports') {
        const target = requestTarget(Object.fromEntries(url.searchParams));
        return sendJson(response, 200, { reports: store.listReports(target), runs: store.listRuns(target), limit: 50 });
      }
      const reportMatch = pathname.match(/^\/v1\/stock-research\/reports\/([0-9a-f-]{36})$/);
      if (request.method === 'GET' && reportMatch) {
        const report = store.getReport(reportMatch[1]);
        return report ? sendJson(response, 200, { report }) : sendJson(response, 404, { error: '报告不存在。', code: 'RESEARCH_NOT_FOUND' });
      }
      if (request.method === 'POST' && pathname === '/v1/stock-research/generate') {
        let allowedOrigin = !request.headers.origin;
        if (request.headers.origin) {
          try { allowedOrigin = new URL(request.headers.origin).host === request.headers.host && /^https?:$/.test(new URL(request.headers.origin).protocol); } catch { allowedOrigin = false; }
        }
        if (!allowedOrigin || !/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '') || request.headers['sec-fetch-site'] === 'cross-site') return sendJson(response, 403, { error: '研究请求来源或格式不允许。', code: 'RESEARCH_REQUEST_DENIED' });
        return sendJson(response, 201, await run(await parseRequest(request)));
      }
      return sendJson(response, 404, { error: '研究接口不存在。', code: 'RESEARCH_NOT_FOUND' });
    } catch (cause) {
      const codes = new Set(['RESEARCH_DISABLED','RESEARCH_STORAGE_DISABLED','RESEARCH_NOT_CONFIGURED','RESEARCH_INVALID_REQUEST','RESEARCH_UNSUPPORTED','RESEARCH_NOT_HELD','RESEARCH_ALREADY_RUNNING']);
      const code = cause.run ? cause.run.errorCode : codes.has(cause?.code) ? cause.code : 'RESEARCH_REQUEST_FAILED';
      const status = ['RESEARCH_DISABLED','RESEARCH_STORAGE_DISABLED','RESEARCH_NOT_CONFIGURED'].includes(code) ? 503 : code === 'RESEARCH_ALREADY_RUNNING' ? 409 : code === 'RESEARCH_NOT_HELD' ? 404 : cause.run ? 502 : 400;
      return sendJson(response, status, { error: '研究请求未完成，请检查状态后手动重试。', code, ...(cause.run ? { run: cause.run } : {}) });
    }
  }
  function prepareRestore(stockTables) {
    assertIdle();
    const present = RESEARCH_TABLES.filter(table => Object.hasOwn(stockTables, table));
    if (present.length && !store.ready()) throw failure('RESEARCH_STORAGE_DISABLED');
    if (!store.ready()) return stockTables;
    if (present.length && present.length !== RESEARCH_TABLES.length) throw failure('RESEARCH_INVALID_BACKUP');
    // Legacy stock snapshots cannot leave newer research attached to restored holdings.
    if (!present.length && Object.hasOwn(stockTables, 'stock_positions')) return { ...stockTables, ...Object.fromEntries(RESEARCH_TABLES.map(table => [table, []])) };
    if (present.length) return { ...stockTables, ...normalizeResearchBackup(stockTables, { now }) };
    return stockTables;
  }
  function assertIdle() { if (activeRuns.size) throw failure('RESEARCH_ALREADY_RUNNING'); }
  return { handle, prepareRestore, assertIdle };
}
module.exports = { createStockResearch };
