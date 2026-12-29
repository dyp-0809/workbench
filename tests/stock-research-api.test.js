const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { createContentHub } = require('../local-hub/src/content-hub.js');
const { createResearchCollector } = require('../local-hub/src/stock-research-collector.js');
const { createResearchGenerator } = require('../local-hub/src/stock-research-generator.js');
const { encryptBackup, decryptBackup } = require('../local-hub/src/backup.js');
const instant = '2026-10-15T20:00:05.000Z';
const target = { market: 'US', symbol: 'AAPL', assetType: 'stock' };
const clock = () => Date.parse(instant);
async function fixture(t, stockResearch, directory) {
  const dataDirectory = directory || fs.mkdtempSync(path.join(os.tmpdir(), 'research-api-'));
  const fixtureQuote = async () => ({ currentPrice: 101, quotedAt: instant });
  const hub = createContentHub({ dataDirectory, skillsDirectory: path.join(dataDirectory,'skills'), now: () => new Date(instant), stockResearch, quoteFetcher: fixtureQuote, cnQuoteFetcher: fixtureQuote, cryptoQuoteFetcher: fixtureQuote });
  const address = await hub.listen(0); let closed = false;
  const close = async () => { if (!closed) { closed = true; await hub.close(); } };
  t.after(close);
  const request = async (url, body, options = {}) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${url}`, { ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), ...options });
    return { status: response.status, payload: await response.json() };
  };
  return { request, close, dataDirectory };
}
async function hold(request, changes = {}) {
  const result = await request('/v1/stock-positions', { ...target, name: 'Fixture held company', quantity: 7, costPrice: 100, currentPrice: 101, notes: 'PRIVATE_POSITION', ...changes });
  assert.equal(result.status, 201);
  return result.payload.position;
}
function config(overrides = {}) {
  return { enabled: true, allowMigration: true,
    collect: async (identity, options) => createResearchCollector({ enabled: true, now: clock, http: async () => { throw new Error('fixture-source-unavailable'); } })(identity, { ...options, instrument: { type: 'company', symbol: identity.symbol } }),
    generate: createResearchGenerator({ enabled: true, now: clock }), ...overrides };
}

test('普通启动与非严格开关不开研究表/不调用来源；只读空态，POST拒绝', async t => {
  for (const stockResearch of [undefined, config({ enabled: false }), config({ enabled: 'true' })]) {
    const { request, dataDirectory } = await fixture(t, stockResearch);
    const list = await request('/v1/stock-research');
    assert.equal(list.status, 200);
    assert.equal(list.payload.enabled, false); assert.equal(list.payload.ready, false);
    assert.deepEqual(list.payload.targets, []);
    assert.equal((await request('/v1/stock-research/generate', target)).status, 503);
    const db = new Database(path.join(dataDirectory, 'stock.sqlite'), { readonly: true });
    assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE name LIKE 'stock_research_%'").get().n, 0); db.close();
  }
});

test('GET仅读已存结果；POST仅显式单个已持仓美股、同身份合并、无私密字段外发，禁用重开仍能读历史', async t => {
  let collects = 0; let generations = 0;
  const defaults = config();
  const { request, close, dataDirectory } = await fixture(t, config({
    collect: async (identity, options) => { collects++; assert.deepEqual(identity, target); assert.deepEqual(Object.keys(options), ['dataCutoff']); return defaults.collect(identity, options); },
    generate: async collection => { generations++; assert.equal(JSON.stringify(collection).includes('PRIVATE_POSITION'), false); return defaults.generate(collection); }
  }));
  await hold(request); await hold(request, { quantity: 3 });
  await hold(request, { symbol: 'BTC', assetType: 'crypto' });
  await hold(request, { symbol: '00700', market: 'HK' });
  const before = await request('/v1/stock-research');
  assert.equal(before.payload.targets.length, 1); assert.deepEqual(before.payload.targets[0].target, target);
  assert.equal(before.payload.targets[0].latestReport, null);
  assert.equal(collects, 0); assert.equal(generations, 0);
  for (const input of [{ ...target, evidence: [] }, { ...target, quantity: 7 }, { ...target, dataCutoff: instant }, { ...target, symbol: 'aapl' }, { ...target, symbol: 'MSFT' }, { ...target, assetType: 'crypto' }]) {
    const rejected = await request('/v1/stock-research/generate', input);
    assert.ok([400,404].includes(rejected.status), JSON.stringify(rejected));
  }
  assert.equal(collects, 0);
  const result = await request('/v1/stock-research/generate', target);
  assert.equal(result.status, 201); assert.equal(result.payload.report.stance, 'insufficient');
  assert.equal(result.payload.run.status, 'succeeded'); assert.equal(collects, 1); assert.equal(generations, 1);
  const id = result.payload.report.id;
  const detail = await request(`/v1/stock-research/reports/${id}`);
  assert.deepEqual(detail.payload.report, result.payload.report);
  const history = await request('/v1/stock-research/reports?market=US&symbol=AAPL&assetType=stock');
  assert.equal(history.status, 200); assert.equal(history.payload.reports[0].id, id);
  assert.equal(history.payload.limit, 50);
  assert.equal(history.payload.runs[0].id, result.payload.run.id);
  assert.equal(collects, 1); assert.equal(generations, 1);
  await close();
  const reopened = await fixture(t, undefined, dataDirectory);
  const saved = await reopened.request(`/v1/stock-research/reports/${id}`);
  assert.deepEqual(saved.payload.report, detail.payload.report);
  assert.equal((await reopened.request('/v1/stock-research')).payload.enabled, false);
  assert.equal((await reopened.request('/v1/stock-research/generate', target)).status, 503);
});

function publicFixtureConfig(requestModel) {
  const collector = createResearchCollector({ enabled: true, now: clock, http: async url => {
    if (!url.includes('company-news')) throw new Error('fixture unavailable');
    return { fetchedAt: instant, body: JSON.stringify([{ datetime: Date.parse('2026-10-15T18:00:00Z') / 1000, headline: 'Fixture only, not actual news', summary: 'Fixture margins grew.', url: 'https://news.example/fixture', related: 'AAPL' }]) };
  } });
  return config({ collect: (identity, options) => collector(identity, { ...options, instrument: { symbol: identity.symbol, type: 'company' } }), generate: createResearchGenerator({ enabled: true, now: clock, requestModel: async request => {
    const data = JSON.parse(request.messages[1].content); const id = data.evidence[0].sourceId;
    const claim = { text: 'Fixture inference, not actual research.', sourceIds: [id] };
    return requestModel ? requestModel(request, claim) : { model: 'fixture-model-v1', usage: { total_tokens: 17 }, content: JSON.stringify({ stance: 'bullish', horizon: 'weeks', conclusion: claim, supportingEvidence: [claim], opposingEvidence: [], invalidationConditions: [claim], nextEvents: [], gaps: [] }) };
  } }) });
}

test('运行中GET可见且同身份防重复；模型失败不覆盖成功，手动重试保存新快照，公开引用可读', async t => {
  let release; let busy = false; let mode = 'good'; let calls = 0;
  const defaults = publicFixtureConfig();
  const settings = publicFixtureConfig(async (request, claim) => {
    calls++;
    if (busy) await new Promise(resolve => { release = resolve; });
    if (mode === 'bad') return { model: 'fixture-model-v1', usage: { total_tokens: 9 }, content: 'SECRET_INVALID_JSON' };
    return { model: 'fixture-model-v1', usage: { total_tokens: 17 }, content: JSON.stringify({ stance: 'bullish', horizon: 'weeks', conclusion: claim, supportingEvidence: [claim], opposingEvidence: [], invalidationConditions: [claim], nextEvents: [], gaps: [] }) };
  });
  const { request, dataDirectory } = await fixture(t, settings);
  await hold(request);
  const first = await request('/v1/stock-research/generate', target);
  assert.equal(first.status, 201); assert.equal(first.payload.report.model, 'fixture-model-v1');
  assert.equal(first.payload.report.evidence[0].originalUrl, 'https://news.example/fixture');
  assert.equal(first.payload.report.templateVersion, 'stock-research-v1');
  const id = first.payload.report.id;
  const backup = await request('/v1/backups/export', { password: 'fixture-password-123' });
  busy = true; mode = 'bad';
  const pending = request('/v1/stock-research/generate', target);
  t.after(() => release?.());
  for (let i=0; i<100 && !release; i++) await new Promise(resolve => setTimeout(resolve, 2));
  assert.equal(typeof release, 'function');
  const active = await request('/v1/stock-research');
  assert.equal(active.payload.targets[0].latestRun.status, 'running');
  assert.equal(active.payload.targets[0].latestReport.id, id);
  assert.equal((await request('/v1/stock-research/generate', target)).status, 409);
  const restoreDuringRun = await request('/v1/backups/restore', { confirmation: 'RESTORE', archive: backup.payload.archive, password: 'fixture-password-123' });
  const exportDuringRun = await request('/v1/backups/export', { password: 'fixture-password-123' });
  release(); const failed = await pending;
  assert.equal(restoreDuringRun.status, 400); assert.equal(restoreDuringRun.payload.error, 'RESEARCH_ALREADY_RUNNING');
  assert.equal(exportDuringRun.status, 400); assert.equal(exportDuringRun.payload.error, 'RESEARCH_ALREADY_RUNNING');
  assert.equal(failed.status, 502); assert.equal(failed.payload.code, 'RESEARCH_INVALID_MODEL_OUTPUT');
  assert.equal(failed.payload.run.status, 'failed'); assert.equal(failed.payload.run.usage.total_tokens, 9);
  assert.equal(failed.payload.run.dataCutoff, instant); assert.equal(failed.payload.run.templateVersion, 'stock-research-v1');
  assert.equal(failed.payload.run.sources.news.status, 'ok');
  assert.equal(failed.payload.run.sources.filings.status, 'error');
  assert.equal(JSON.stringify(failed).includes('SECRET'), false);
  assert.deepEqual((await request(`/v1/stock-research/reports/${id}`)).payload.report, first.payload.report);
  busy = false; mode = 'good';
  const retry = await request('/v1/stock-research/generate', target);
  assert.equal(retry.status, 201); assert.notEqual(retry.payload.report.id, id); assert.equal(calls, 3);
  const history = await request('/v1/stock-research/reports?market=US&symbol=AAPL&assetType=stock');
  assert.equal(history.payload.reports.length, 2); assert.equal(history.payload.runs.length, 3);
  const db = new Database(path.join(dataDirectory, 'stock.sqlite'), { readonly: true });
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM stock_research_runs').all()).includes('SECRET'), false); db.close();
  assert.equal(typeof defaults.collect, 'function');
});

test('普通重开不改遗留运行；显式确认独占恢复才标中断失败，永不自动重新生成', async t => {
  let calls = 0;
  const first = await fixture(t, config()); await hold(first.request); await first.close();
  const db = new Database(path.join(first.dataDirectory, 'workbench.sqlite'));
  db.prepare('ATTACH DATABASE ? AS stock').run(path.join(first.dataDirectory,'stock.sqlite'));
  const { createResearchStore } = require('../local-hub/src/stock-research-store.js');
  const run = createResearchStore({ db, now: clock }).start(target); db.close();
  const readonly = await fixture(t, undefined, first.dataDirectory);
  assert.equal((await readonly.request('/v1/stock-research')).payload.targets[0].latestRun.status, 'running');
  await readonly.close();
  const resumed = await fixture(t, config({ recoverInterruptedRuns: true, collect: async () => { calls++; throw new Error('not called'); } }), first.dataDirectory);
  const state = (await resumed.request('/v1/stock-research')).payload.targets[0];
  assert.equal(state.latestRun.id, run.id); assert.equal(state.latestRun.status, 'failed');
  assert.equal(state.latestRun.errorCode, 'RESEARCH_RUN_INTERRUPTED'); assert.equal(calls, 0);
});

test('服务端快照绑定：错标的采集/生成拒绝保存，不信任注入返回的任意证据与私密附加字段', async t => {
  const defaults = config();
  for (const stage of ['collect','generate']) {
    const settings = stage === 'collect' ? config({ collect: async (identity, options) => ({ ...await defaults.collect(identity,options), target: { ...identity, symbol: 'MSFT' } }) }) : config({ generate: async collection => ({ ...await defaults.generate(collection), target: { ...target, symbol: 'MSFT' }, model: 'fixture-model', usage: { total_tokens: 19 }, raw: 'SECRET_DROP' }) });
    const { request } = await fixture(t, settings); await hold(request);
    const result = await request('/v1/stock-research/generate', target);
    assert.equal(result.status, 502); assert.equal(result.payload.code, stage === 'collect' ? 'RESEARCH_INVALID_EVIDENCE' : 'RESEARCH_INVALID_REPORT');
    if (stage === 'generate') assert.equal(result.payload.run.usage.total_tokens, 19);
    assert.equal(JSON.stringify(result).includes('SECRET_DROP'), false);
    assert.deepEqual((await request('/v1/stock-research/reports?market=US&symbol=AAPL&assetType=stock')).payload.reports, []);
  }
});

test('事务写入失败仍保留供应商usage和旧报告，不暴露SQLite错误或模型原文', async t => {
  const { request, dataDirectory } = await fixture(t, publicFixtureConfig());
  await hold(request);
  const first = await request('/v1/stock-research/generate', target);
  const db = new Database(path.join(dataDirectory, 'stock.sqlite'));
  db.exec("CREATE TRIGGER fixture_abort BEFORE INSERT ON stock_research_evidence BEGIN SELECT RAISE(ABORT, 'SECRET_SQL_ERROR'); END");
  const failed = await request('/v1/stock-research/generate', target);
  assert.equal(failed.status, 502); assert.equal(failed.payload.code, 'RESEARCH_STORAGE_FAILED');
  assert.equal(failed.payload.run.model, 'fixture-model-v1'); assert.equal(failed.payload.run.usage.total_tokens, 17);
  assert.equal(JSON.stringify(failed).includes('SECRET'), false);
  assert.deepEqual((await request(`/v1/stock-research/reports/${first.payload.report.id}`)).payload.report, first.payload.report);
  assert.equal(db.prepare('SELECT count(*) n FROM stock_research_reports').get().n, 1);
  db.close();
});

test('新研究表备份恢复完整快照；旧备份恢复清空后来研究以免混配，默认库拒绝静默丢弃研究', async t => {
  const { request } = await fixture(t, publicFixtureConfig());
  await hold(request);
  const old = await request('/v1/backups/export', { password: 'fixture-password-123' });
  const first = await request('/v1/stock-research/generate', target);
  assert.equal(first.status, 201);
  const saved = await request('/v1/backups/export', { password: 'fixture-password-123' });
  const second = await request('/v1/stock-research/generate', target);
  assert.equal(second.status, 201);
  const restored = await request('/v1/backups/restore', { confirmation: 'RESTORE', archive: saved.payload.archive, password: 'fixture-password-123' });
  assert.equal(restored.status, 200, JSON.stringify(restored.payload));
  assert.deepEqual((await request(`/v1/stock-research/reports/${first.payload.report.id}`)).payload.report, first.payload.report);
  assert.equal((await request(`/v1/stock-research/reports/${second.payload.report.id}`)).status, 404);
  const blank = await fixture(t, undefined);
  const denied = await blank.request('/v1/backups/restore', { confirmation: 'RESTORE', archive: saved.payload.archive, password: 'fixture-password-123' });
  assert.equal(denied.status, 400); assert.equal(denied.payload.error, 'RESEARCH_STORAGE_DISABLED');
  const legacy = await fixture(t, undefined);
  await hold(legacy.request);
  const legacyBackup = await legacy.request('/v1/backups/export', { password: 'fixture-password-123' });
  assert.equal((await request('/v1/backups/restore', { confirmation: 'RESTORE', archive: legacyBackup.payload.archive, password: 'fixture-password-123' })).status, 200);
  const history = await request('/v1/stock-research/reports?market=US&symbol=AAPL&assetType=stock');
  assert.deepEqual(history.payload.reports, []); assert.deepEqual(history.payload.runs, []);
  assert.equal(old.status, 201);
});

test('研究备份恢复先校验结构/引用/关联，坏快照原子拒绝不改现存报告；恢复中断运行标失败而非自动重跑', async t => {
  const { request } = await fixture(t, publicFixtureConfig());
  await hold(request);
  const original = await request('/v1/stock-research/generate', target);
  const backup = await request('/v1/backups/export', { password: 'fixture-password-123' });
  const snapshot = decryptBackup(backup.payload.archive, 'fixture-password-123');
  const variants = [
    data => { data.stockTables.stock_research_evidence[0].report_id = '00000000-0000-0000-0000-000000000000'; },
    data => { const row = data.stockTables.stock_research_reports[0]; const payload = JSON.parse(row.payload); payload.conclusion.sourceIds = ['unknown']; row.payload = JSON.stringify(payload); },
    data => { delete data.stockTables.stock_research_runs; },
    data => { data.stockTables.stock_research_reports[0].symbol = 'MSFT'; }
  ];
  for (const mutate of variants) {
    const bad = structuredClone(snapshot); mutate(bad);
    const result = await request('/v1/backups/restore', { confirmation: 'RESTORE', archive: encryptBackup(bad, 'fixture-password-123'), password: 'fixture-password-123' });
    assert.equal(result.status, 400, JSON.stringify(result)); assert.equal(result.payload.error, 'RESEARCH_INVALID_BACKUP');
    assert.deepEqual((await request(`/v1/stock-research/reports/${original.payload.report.id}`)).payload.report, original.payload.report);
  }
  const interrupted = structuredClone(snapshot);
  const run = interrupted.stockTables.stock_research_runs[0];
  interrupted.stockTables.stock_research_runs.push({ ...run, id: '00000000-0000-0000-0000-000000000000', status: 'running', finished_at: null, error_code: null, model: null, usage: null });
  const restored = await request('/v1/backups/restore', { confirmation: 'RESTORE', archive: encryptBackup(interrupted, 'fixture-password-123'), password: 'fixture-password-123' });
  assert.equal(restored.status, 200);
  const runs = (await request('/v1/stock-research/reports?market=US&symbol=AAPL&assetType=stock')).payload.runs;
  assert.equal(runs[0].status, 'failed'); assert.equal(runs[0].errorCode, 'RESEARCH_RUN_INTERRUPTED');
  assert.equal((await request('/v1/stock-research/generate', target)).status, 201);
});

test('生成POST拒绝跨站/text请求；配置未就绪不开跑，客户端不能借GET或任意材料触发研究', async t => {
  const { request } = await fixture(t, config()); await hold(request);
  for (const headers of [{ Origin: 'https://untrusted.example', 'Content-Type': 'application/json' }, { 'Content-Type': 'text/plain' }]) {
    const denied = await request('/v1/stock-research/generate', target, { headers });
    assert.equal(denied.status, 403); assert.equal(denied.payload.code, 'RESEARCH_REQUEST_DENIED');
  }
  assert.equal((await request('/v1/stock-research/generate')).status, 404);
  const incomplete = await fixture(t, { enabled: true }); await hold(incomplete.request);
  assert.equal((await incomplete.request('/v1/stock-research/generate', target)).payload.code, 'RESEARCH_STORAGE_DISABLED');
  const unconfigured = await fixture(t, { enabled: true, allowMigration: true }); await hold(unconfigured.request);
  assert.equal((await unconfigured.request('/v1/stock-research/generate', target)).payload.code, 'RESEARCH_NOT_CONFIGURED');
});
