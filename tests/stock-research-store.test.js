const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { createResearchGenerator } = require('../local-hub/src/stock-research-generator.js');
const { normalizeEvidence } = require('../local-hub/src/stock-research-evidence.js');
const modulePath = '../local-hub/src/stock-research-store.js';
const target = { market: 'US', symbol: 'AAPL', assetType: 'stock' };
const now = () => Date.parse('2026-10-15T20:00:05Z');
const collection = { target, status: 'insufficient', dataCutoff: '2026-10-15T20:00:00.000Z', evidence: [], sources: {} };
function database(t) {
  const db = new Database(':memory:');
  db.exec("ATTACH DATABASE ':memory:' AS stock; PRAGMA foreign_keys=ON");
  t.after(() => db.close());
  return db;
}
test('研究迁移需显式授权，默认不开表；授权后幂等，事务保存不足报告/证据/运行可读回', async t => {
  const { createResearchStore } = require(modulePath);
  const db = database(t);
  const disabled = createResearchStore({ db, now });
  assert.equal(disabled.ready(), false);
  assert.deepEqual(db.prepare("SELECT name FROM stock.sqlite_master WHERE name LIKE 'stock_research_%'").all(), []);
  assert.throws(() => disabled.start(target), /RESEARCH_STORAGE_DISABLED/);
  const store = createResearchStore({ db, now, allowMigration: true });
  assert.equal(store.ready(), true);
  createResearchStore({ db, now, allowMigration: true });
  const run = store.start(target);
  assert.equal(run.status, 'running');
  const report = await createResearchGenerator({ enabled: true, now })(collection);
  const saved = store.succeed(run.id, report);
  assert.deepEqual(store.getReport(saved.id), saved);
  assert.equal(saved.stance, 'insufficient');
  assert.equal(saved.conclusion, null);
  assert.equal(saved.validation, 'structural-only');
  assert.equal(saved.requiresHumanReview, true);
  assert.equal(store.listRuns(target)[0].status, 'succeeded');
  assert.equal(store.listReports(target)[0].id, saved.id);
  assert.equal(store.listReports({ ...target, symbol: 'MSFT' }).length, 0);
});

test('同身份运行互斥，失败只保存固定code/模型/usage；可手动重试且旧成功报告不变', async t => {
  const { createResearchStore } = require(modulePath);
  const db = database(t); const store = createResearchStore({ db, now, allowMigration: true });
  const report = await createResearchGenerator({ enabled: true, now })(collection);
  const first = store.succeed(store.start(target).id, report);
  const run = store.start(target);
  assert.throws(() => store.start(target), /RESEARCH_ALREADY_RUNNING/);
  const failed = store.fail(run.id, { code: 'SECRET_FAILURE', message: 'SECRET_MESSAGE', model: 'fixture-model', usage: { total_tokens: 8, secret: 'SECRET_USAGE', prompt_tokens: -1 }, apiKey: 'SECRET_KEY' });
  assert.equal(failed.status, 'failed'); assert.equal(failed.errorCode, 'RESEARCH_GENERATION_FAILED');
  assert.deepEqual(failed.usage, { total_tokens: 8 });
  assert.equal(failed.model, 'fixture-model');
  assert.equal(failed.dataCutoff, '2026-10-15T20:00:05.000Z');
  assert.equal(failed.templateVersion, 'stock-research-v1');
  assert.equal(failed.sources, null);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM stock.stock_research_runs').all()).includes('SECRET'), false);
  assert.deepEqual(store.getReport(first.id), first);
  const retry = store.start(target);
  const saved = store.succeed(retry.id, report);
  assert.equal(store.listReports(target).length, 2);
  assert.equal(store.listReports(target)[0].id, saved.id);
  assert.throws(() => store.succeed(retry.id, report), /RESEARCH_INVALID_RUN/);
  assert.throws(() => store.start({ ...target, assetType: 'crypto' }), /RESEARCH_UNSUPPORTED/);
});

test('证据快照与报告/运行单事务；插入证据失败或未知引用不产生半成品，不影响其他标的', async t => {
  const { createResearchStore } = require(modulePath);
  const db = database(t); const store = createResearchStore({ db, now, allowMigration: true });
  const evidence = [normalizeEvidence({ provider: 'finnhub-news', originalUrl: 'https://news.example/fixture', title: 'Fixture only', content: 'Fixture public summary.', contentLevel: 'summary', publishedAt: '2026-10-15T18:00:00Z', dataAsOf: '2026-10-15T18:00:00Z', fetchedAt: '2026-10-15T20:00:01Z' }, { dataCutoff: collection.dataCutoff })];
  const { validateResearchReport } = require('../local-hub/src/stock-research-report.js');
  const input = { ...collection, evidence, status: 'partial' };
  const claim = { text: 'Fixture hypothesis, not actual research.', sourceIds: [evidence[0].sourceId] };
  const report = { ...validateResearchReport({ stance: 'neutral', horizon: 'weeks', conclusion: claim, supportingEvidence: [claim], opposingEvidence: [], invalidationConditions: [claim], nextEvents: [], gaps: [] }, input, { now }), model: 'fixture-model', usage: { total_tokens: 12 } };
  const run = store.start(target);
  db.exec("CREATE TRIGGER stock.fixture_abort BEFORE INSERT ON stock_research_evidence BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END");
  assert.throws(() => store.succeed(run.id, report), /fixture write failure/);
  assert.equal(store.listReports(target).length, 0);
  assert.equal(store.getRun(run.id).status, 'running');
  assert.equal(db.prepare('SELECT count(*) n FROM stock.stock_research_evidence').get().n, 0);
  db.exec('DROP TRIGGER stock.fixture_abort');
  assert.throws(() => store.succeed(run.id, { ...report, conclusion: { ...claim, sourceIds: ['unknown'] } }), /RESEARCH_INVALID_CITATION/);
  assert.equal(store.listReports(target).length, 0);
  const saved = store.succeed(run.id, { ...report, apiKey: 'SECRET_DROP' });
  assert.equal(saved.evidence[0].sourceId, evidence[0].sourceId);
  assert.equal(JSON.stringify(saved).includes('SECRET_DROP'), false);
  assert.equal(db.prepare('SELECT count(*) n FROM stock.stock_research_evidence').get().n, 1);
  assert.deepEqual(store.getReport(saved.id), saved);
  const other = store.start({ ...target, symbol: 'MSFT' });
  store.fail(other.id, { code: 'RESEARCH_MODEL_TIMEOUT' });
  assert.deepEqual(store.getReport(saved.id), saved);
});

test('成功事务不允许已终结运行被并发/触发器翻回成功；全部写入回滚', async t => {
  const { createResearchStore } = require(modulePath);
  const db = database(t); const store = createResearchStore({ db, now, allowMigration: true });
  const report = await createResearchGenerator({ enabled: true, now })(collection);
  const run = store.start(target);
  db.exec("CREATE TRIGGER stock.fixture_terminal AFTER INSERT ON stock_research_reports BEGIN UPDATE stock_research_runs SET status='failed' WHERE id=NEW.run_id; END");
  assert.throws(() => store.succeed(run.id, report), /RESEARCH_INVALID_RUN/);
  assert.equal(store.listReports(target).length, 0); assert.equal(store.getRun(run.id).status, 'running');
});
