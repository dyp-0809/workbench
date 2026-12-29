const { randomUUID } = require('node:crypto');
const { prepareResearchInput, validateResearchReport, TEMPLATE_VERSION } = require('./stock-research-report.js');
const { instant } = require('./stock-research-evidence.js');

const RESEARCH_TABLES = Object.freeze(['stock_research_runs', 'stock_research_reports', 'stock_research_evidence']);
function failure(code) { return Object.assign(new Error(code), { code }); }
function researchTarget(input) {
  if (!input || input.market !== 'US' || input.assetType !== 'stock' || typeof input.symbol !== 'string' || !/^[A-Z][A-Z0-9.-]{0,14}$/.test(input.symbol)) throw failure('RESEARCH_UNSUPPORTED');
  return { market: 'US', symbol: input.symbol, assetType: 'stock' };
}
function safeMetadata(input) {
  const usage = {};
  for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens']) if (Number.isSafeInteger(input?.usage?.[key]) && input.usage[key] >= 0) usage[key] = input.usage[key];
  return { model: typeof input?.model === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(input.model) ? input.model : null, usage: Object.keys(usage).length ? usage : null };
}
function normalizeSavedReport(input, now) {
  if (input?.templateVersion !== TEMPLATE_VERSION || input.validation !== 'structural-only' || input.requiresHumanReview !== true) throw failure('RESEARCH_INVALID_REPORT');
  const generatedAt = instant(input.generatedAt);
  if (Date.parse(generatedAt) > now()) throw failure('RESEARCH_INVALID_REPORT');
  const report = validateResearchReport({
    stance: input.stance, horizon: input.horizon, conclusion: input.conclusion,
    supportingEvidence: input.supportingEvidence, opposingEvidence: input.opposingEvidence,
    invalidationConditions: input.invalidationConditions,
    nextEvents: input.nextEvents?.map(item => ({ sourceId: item.sourceId, reason: item.reason })),
    gaps: input.gaps?.filter(item => item.code === 'MODEL_GAP').map(item => item.text)
  }, { target: input.target, evidence: input.evidence, sources: input.sources, dataCutoff: input.dataCutoff, status: 'partial' }, { now: () => Date.parse(generatedAt) });
  return { ...report, ...safeMetadata(input) };
}
function createResearchStore({ db, allowMigration = false, now = Date.now } = {}) {
  const ready = () => RESEARCH_TABLES.every(name => db.prepare("SELECT 1 FROM stock.sqlite_master WHERE type='table' AND name=?").get(name));
  if (allowMigration === true) db.transaction(() => db.exec(`
    CREATE TABLE IF NOT EXISTS stock.stock_research_runs (
      id TEXT PRIMARY KEY, market TEXT NOT NULL CHECK(market='US'), symbol TEXT NOT NULL,
      asset_type TEXT NOT NULL CHECK(asset_type='stock'), status TEXT NOT NULL CHECK(status IN ('running','succeeded','failed')),
      started_at TEXT NOT NULL, finished_at TEXT, data_cutoff TEXT NOT NULL, template_version TEXT NOT NULL,
      sources TEXT, error_code TEXT, model TEXT, usage TEXT
    );
    CREATE TABLE IF NOT EXISTS stock.stock_research_reports (
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL UNIQUE REFERENCES stock_research_runs(id),
      market TEXT NOT NULL CHECK(market='US'), symbol TEXT NOT NULL, asset_type TEXT NOT NULL CHECK(asset_type='stock'),
      data_cutoff TEXT NOT NULL, generated_at TEXT NOT NULL, template_version TEXT NOT NULL, payload TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS stock.stock_research_evidence (
      report_id TEXT NOT NULL REFERENCES stock_research_reports(id) ON DELETE CASCADE,
      source_id TEXT NOT NULL, ordinal INTEGER NOT NULL, payload TEXT NOT NULL,
      PRIMARY KEY(report_id, source_id), UNIQUE(report_id, ordinal)
    );
    CREATE INDEX IF NOT EXISTS stock.stock_research_report_target ON stock_research_reports(market,symbol,asset_type,generated_at);
    CREATE UNIQUE INDEX IF NOT EXISTS stock.stock_research_one_running ON stock_research_runs(market,symbol,asset_type) WHERE status='running';
  `))();
  const ensure = () => { if (!ready()) throw failure('RESEARCH_STORAGE_DISABLED'); };
  const targetWhere = target => { const t = researchTarget(target); return [t.market, t.symbol, t.assetType]; };
  const runDto = row => row && ({ id: row.id, target: { market: row.market, symbol: row.symbol, assetType: row.asset_type }, status: row.status, startedAt: row.started_at, finishedAt: row.finished_at, dataCutoff: row.data_cutoff, templateVersion: row.template_version, sources: row.sources ? JSON.parse(row.sources) : null, errorCode: row.error_code, ...safeMetadata({ model: row.model, usage: row.usage ? JSON.parse(row.usage) : null }) });
  const getRun = id => ready() ? runDto(db.prepare('SELECT * FROM stock.stock_research_runs WHERE id=?').get(id)) || null : null;
  const getReport = id => {
    if (!ready()) return null;
    const row = db.prepare('SELECT * FROM stock.stock_research_reports WHERE id=?').get(id);
    if (!row) return null;
    const evidence = db.prepare('SELECT payload FROM stock.stock_research_evidence WHERE report_id=? ORDER BY ordinal').all(id).map(item => JSON.parse(item.payload));
    return { ...normalizeSavedReport({ ...JSON.parse(row.payload), evidence }, now), id: row.id, runId: row.run_id };
  };
  function start(input) {
    ensure(); const target = researchTarget(input); const id = randomUUID();
    try {
      const timestamp = new Date(now()).toISOString();
      db.prepare("INSERT INTO stock.stock_research_runs (id,market,symbol,asset_type,status,started_at,data_cutoff,template_version) VALUES (?,?,?,?,'running',?,?,?)").run(id, ...targetWhere(target), timestamp, timestamp, TEMPLATE_VERSION);
    } catch (cause) {
      if (cause.code === 'SQLITE_CONSTRAINT_UNIQUE') throw failure('RESEARCH_ALREADY_RUNNING');
      throw failure('RESEARCH_STORAGE_FAILED');
    }
    return getRun(id);
  }
  function succeed(runId, input) {
    ensure(); const report = normalizeSavedReport(input, now); const run = getRun(runId);
    if (!run || run.status !== 'running' || JSON.stringify(run.target) !== JSON.stringify(report.target)) throw failure('RESEARCH_INVALID_RUN');
    const id = randomUUID(); const { evidence, ...payload } = report;
    db.transaction(() => {
      db.prepare('INSERT INTO stock.stock_research_reports (id,run_id,market,symbol,asset_type,data_cutoff,generated_at,template_version,payload) VALUES (?,?,?,?,?,?,?,?,?)').run(id,runId,...targetWhere(report.target),report.dataCutoff,report.generatedAt,report.templateVersion,JSON.stringify(payload));
      const insert = db.prepare('INSERT INTO stock.stock_research_evidence (report_id,source_id,ordinal,payload) VALUES (?,?,?,?)');
      evidence.forEach((item,index) => insert.run(id,item.sourceId,index,JSON.stringify(item)));
      const updated = db.prepare("UPDATE stock.stock_research_runs SET status='succeeded',finished_at=?,data_cutoff=?,sources=?,model=?,usage=? WHERE id=? AND status='running'").run(new Date(now()).toISOString(),report.dataCutoff,JSON.stringify(report.sources),report.model, report.usage ? JSON.stringify(report.usage) : null,runId);
      if (!updated.changes) throw failure('RESEARCH_INVALID_RUN');
    })();
    return getReport(id);
  }
  function listReports(target) {
    if (!ready()) return [];
    return db.prepare('SELECT id FROM stock.stock_research_reports WHERE market=? AND symbol=? AND asset_type=? ORDER BY rowid DESC LIMIT 50').all(...targetWhere(target)).map(row => {
      const report = getReport(row.id);
      return { id: report.id, runId: report.runId, target: report.target, stance: report.stance, horizon: report.horizon, dataCutoff: report.dataCutoff, generatedAt: report.generatedAt, templateVersion: report.templateVersion, model: report.model, validation: report.validation, requiresHumanReview: report.requiresHumanReview };
    });
  }
  function listRuns(target) {
    if (!ready()) return [];
    return db.prepare('SELECT * FROM stock.stock_research_runs WHERE market=? AND symbol=? AND asset_type=? ORDER BY rowid DESC LIMIT 50').all(...targetWhere(target)).map(runDto);
  }
  function fail(runId, cause) {
    ensure();
    const allowed = new Set(['RESEARCH_DISABLED', 'RESEARCH_UNSUPPORTED', 'RESEARCH_FUTURE_CUTOFF', 'RESEARCH_INVALID_EVIDENCE', 'RESEARCH_INVALID_REPORT', 'RESEARCH_INVALID_CITATION', 'RESEARCH_INSUFFICIENT_EVIDENCE', 'RESEARCH_UNSUPPORTED_CONCLUSION', 'RESEARCH_INVALID_EVENT', 'RESEARCH_MODEL_TIMEOUT', 'RESEARCH_MODEL_FAILED', 'RESEARCH_MODEL_INVALID_RESPONSE', 'RESEARCH_MODEL_NOT_CONFIGURED', 'RESEARCH_INVALID_MODEL_REQUEST', 'RESEARCH_INVALID_MODEL_OUTPUT', 'RESEARCH_STORAGE_FAILED']);
    const errorCode = allowed.has(cause?.code) ? cause.code : 'RESEARCH_GENERATION_FAILED';
    const metadata = safeMetadata(cause);
    const result = db.prepare("UPDATE stock.stock_research_runs SET status='failed',finished_at=?,error_code=?,model=?,usage=? WHERE id=? AND status='running'").run(new Date(now()).toISOString(),errorCode,metadata.model,metadata.usage ? JSON.stringify(metadata.usage) : null,runId);
    if (!result.changes) throw failure('RESEARCH_INVALID_RUN');
    return getRun(runId);
  }
  function recordCollection(runId, collection) {
    ensure(); const run = getRun(runId); const input = prepareResearchInput(collection, { now });
    if (!run || run.status !== 'running' || JSON.stringify(run.target) !== JSON.stringify(input.target) || run.dataCutoff !== input.dataCutoff) throw failure('RESEARCH_INVALID_RUN');
    db.prepare('UPDATE stock.stock_research_runs SET sources=? WHERE id=?').run(JSON.stringify(input.sources),runId);
  }
  function recoverInterruptedRuns() {
    ensure();
    // Operator must establish exclusive ownership first. Never retries a paid request.
    return db.prepare("UPDATE stock.stock_research_runs SET status='failed',finished_at=?,error_code='RESEARCH_RUN_INTERRUPTED' WHERE status='running'").run(new Date(now()).toISOString()).changes;
  }
  return { ready, start, succeed, fail, recordCollection, recoverInterruptedRuns, getReport, getRun, listReports, listRuns };
}
module.exports = { createResearchStore, researchTarget, safeMetadata, normalizeSavedReport, RESEARCH_TABLES, failure };
