const { isDeepStrictEqual } = require('node:util');
const { researchTarget, normalizeSavedReport, safeMetadata, RESEARCH_TABLES, failure } = require('./stock-research-store.js');
const { instant } = require('./stock-research-evidence.js');
const { prepareResearchInput, TEMPLATE_VERSION } = require('./stock-research-report.js');

// Research-only restore validation. Does not open a database or migrate anything.
function normalizeResearchBackup(tables, { now = Date.now } = {}) {
  try {
    for (const name of RESEARCH_TABLES) if (!Array.isArray(tables[name])) throw failure('RESEARCH_INVALID_BACKUP');
    const ids = new Set();
    const runMap = new Map();
    const runs = tables.stock_research_runs.map(row => {
      if (!/^[0-9a-f-]{36}$/.test(row.id) || ids.has(row.id) || !['running','failed','succeeded'].includes(row.status)) throw failure('RESEARCH_INVALID_BACKUP');
      ids.add(row.id);
      const target = researchTarget({ market: row.market, symbol: row.symbol, assetType: row.asset_type });
      const startedAt = instant(row.started_at);
      const dataCutoff = instant(row.data_cutoff);
      if (row.template_version !== TEMPLATE_VERSION || dataCutoff > startedAt) throw failure('RESEARCH_INVALID_BACKUP');
      const sources = row.sources ? prepareResearchInput({ target, dataCutoff, sources: JSON.parse(row.sources), evidence: [], status: 'partial' }, { now }).sources : null;
      if (Date.parse(startedAt) > now()) throw failure('RESEARCH_INVALID_BACKUP');
      const interrupted = row.status === 'running';
      const finishedAt = interrupted ? new Date(now()).toISOString() : instant(row.finished_at);
      if (finishedAt < startedAt || Date.parse(finishedAt) > now()) throw failure('RESEARCH_INVALID_BACKUP');
      const metadata = safeMetadata({ model: row.model, usage: row.usage ? JSON.parse(row.usage) : null });
      const safeCodes = new Set(['RESEARCH_DISABLED','RESEARCH_UNSUPPORTED','RESEARCH_FUTURE_CUTOFF','RESEARCH_INVALID_EVIDENCE','RESEARCH_INVALID_REPORT','RESEARCH_INVALID_CITATION','RESEARCH_INSUFFICIENT_EVIDENCE','RESEARCH_UNSUPPORTED_CONCLUSION','RESEARCH_INVALID_EVENT','RESEARCH_MODEL_TIMEOUT','RESEARCH_MODEL_FAILED','RESEARCH_MODEL_INVALID_RESPONSE','RESEARCH_MODEL_NOT_CONFIGURED','RESEARCH_INVALID_MODEL_REQUEST','RESEARCH_INVALID_MODEL_OUTPUT','RESEARCH_STORAGE_FAILED','RESEARCH_GENERATION_FAILED','RESEARCH_RUN_INTERRUPTED']);
      const run = { id: row.id, market: target.market, symbol: target.symbol, asset_type: target.assetType,
        status: interrupted ? 'failed' : row.status, started_at: startedAt, finished_at: finishedAt,
        data_cutoff: dataCutoff, template_version: TEMPLATE_VERSION, sources: sources ? JSON.stringify(sources) : null,
        error_code: interrupted ? 'RESEARCH_RUN_INTERRUPTED' : row.status === 'failed' ? (safeCodes.has(row.error_code) ? row.error_code : 'RESEARCH_GENERATION_FAILED') : null,
        model: metadata.model, usage: metadata.usage ? JSON.stringify(metadata.usage) : null };
      runMap.set(run.id, run); return run;
    });
    const reportIds = new Set(); const reportRuns = new Set(); const consumed = new Set();
    const evidence = [];
    const reports = tables.stock_research_reports.map(row => {
      if (!/^[0-9a-f-]{36}$/.test(row.id) || reportIds.has(row.id) || reportRuns.has(row.run_id)) throw failure('RESEARCH_INVALID_BACKUP');
      reportIds.add(row.id); reportRuns.add(row.run_id);
      const run = runMap.get(row.run_id);
      if (!run || run.status !== 'succeeded') throw failure('RESEARCH_INVALID_BACKUP');
      const items = tables.stock_research_evidence.filter(item => item.report_id === row.id).sort((a,b) => a.ordinal-b.ordinal);
      if (items.some((item,index) => item.ordinal !== index)) throw failure('RESEARCH_INVALID_BACKUP');
      const report = normalizeSavedReport({ ...JSON.parse(row.payload), evidence: items.map(item => JSON.parse(item.payload)) }, now);
      if (row.market !== report.target.market || row.symbol !== report.target.symbol || row.asset_type !== report.target.assetType || row.data_cutoff !== report.dataCutoff || row.generated_at !== report.generatedAt || row.template_version !== report.templateVersion || run.market !== row.market || run.symbol !== row.symbol || run.asset_type !== row.asset_type || run.data_cutoff !== report.dataCutoff || run.finished_at < report.generatedAt || !isDeepStrictEqual(JSON.parse(run.sources), report.sources) || !isDeepStrictEqual(safeMetadata({ model: run.model, usage: run.usage ? JSON.parse(run.usage) : null }), safeMetadata(report))) throw failure('RESEARCH_INVALID_BACKUP');
      const { evidence: normalized, ...payload } = report;
      normalized.forEach((item,index) => {
        if (items[index].source_id !== item.sourceId) throw failure('RESEARCH_INVALID_BACKUP');
        consumed.add(items[index]);
        evidence.push({ report_id: row.id, source_id: item.sourceId, ordinal: index, payload: JSON.stringify(item) });
      });
      return { id: row.id, run_id: row.run_id, market: row.market, symbol: row.symbol, asset_type: row.asset_type, data_cutoff: report.dataCutoff, generated_at: report.generatedAt, template_version: report.templateVersion, payload: JSON.stringify(payload) };
    });
    if (consumed.size !== tables.stock_research_evidence.length || runs.some(run => run.status === 'succeeded' && !reportRuns.has(run.id))) throw failure('RESEARCH_INVALID_BACKUP');
    return { stock_research_runs: runs, stock_research_reports: reports, stock_research_evidence: evidence };
  } catch { throw failure('RESEARCH_INVALID_BACKUP'); }
}
module.exports = { normalizeResearchBackup };
