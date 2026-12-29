export function safeResearchUrl(value) {
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null; } catch { return null; }
}

export function researchPresentation(report, previous, now = Date.now()) {
  // A visible age warning, not an exchange-calendar calculation or investment validity claim.
  const stale = !Number.isFinite(Date.parse(report.dataCutoff)) || now - Date.parse(report.dataCutoff) > 86400000 || report.gaps?.some(gap => gap.code === 'STALE_SOURCE');
  const comparable = Boolean(previous && researchKey(report.target) === researchKey(previous.target) && report.horizon === previous.horizon && report.templateVersion === previous.templateVersion && report.model === previous.model && Date.parse(previous.dataCutoff) < Date.parse(report.dataCutoff));
  return { stale, comparable, comparison: !previous ? '暂无上一期，不做变化判断。' : !comparable ? '周期、版本或截止时间不可比，不自动描述变化。' : report.stance === 'insufficient' || previous.stance === 'insufficient' ? '本期或上一期证据不足，不将其视为方向判断；请人工核对材料覆盖。' : report.stance === previous.stance ? '与上一份可比快照方向相同；不代表依据没有变化，请核对两期来源。' : '与上一份可比快照方向不同，请人工核对两期证据；不自动归因。' };
}

export const researchKey = target => `${target.market}:${target.symbol}:${target.assetType}`;

// This view owns transient UI state only. Saved reports remain authoritative on the hub.
export function createResearchView(request) {
  let state = { index: null, selected: null, loading: false, error: '', entries: {}, pending: {} };
  const listeners = new Set();
  const publish = patch => { state = { ...state, ...patch }; listeners.forEach(fn => fn()); };
  const versions = new Map();
  const nextVersion = key => { const value = (versions.get(key) || 0) + 1; versions.set(key, value); return value; };
  const entry = (key, patch) => publish({ entries: { ...state.entries, [key]: { ...state.entries[key], ...patch } } });
  const identity = target => ({ market: target.market, symbol: target.symbol, assetType: target.assetType });
  let refreshId = 0;
  const view = {
    async load(target) {
      const key = researchKey(target); const version = nextVersion(key);
      entry(key, { loading: true, loadError: '' });
      try {
        const history = await request(`/stock-research/reports?${new URLSearchParams(identity(target))}`);
        if (versions.get(key) !== version) return;
        entry(key, { history });
        const id = state.entries[key]?.report?.id;
        const chosen = history.reports.some(report => report.id === id) ? id : history.reports[0]?.id;
        const result = chosen ? await request(`/stock-research/reports/${encodeURIComponent(chosen)}`) : { report: null };
        if (versions.get(key) === version) entry(key, { report: result.report, loading: false });
      } catch { if (versions.get(key) === version) entry(key, { loading: false, loadError: '报告读取失败；已显示的快照保留，请重试。' }); }
    },
    async openReport(target, id) {
      const key = researchKey(target); const version = nextVersion(key);
      entry(key, { loading: true, loadError: '' });
      try {
        const { report } = await request(`/stock-research/reports/${encodeURIComponent(id)}`);
        if (versions.get(key) === version) entry(key, { report, loading: false });
      } catch { if (versions.get(key) === version) entry(key, { loading: false, loadError: '历史快照读取失败，请重试。' }); }
    },
    async generate(input) {
      const target = identity(input); const key = researchKey(target);
      const row = state.index?.targets.find(item => researchKey(item.target) === key);
      if (!state.index?.enabled || !state.index.ready || !state.index.configured || !row || state.pending[key] || row.latestRun?.status === 'running') return;
      publish({ pending: { ...state.pending, [key]: true } });
      nextVersion(key); // In-flight reads cannot overwrite a newly generated snapshot.
      entry(key, { generationError: '', loading: false });
      try {
        const { report, run } = await request('/stock-research/generate', { method: 'POST', body: JSON.stringify(target) });
        nextVersion(key);
        refreshId += 1;
        publish({ loading: false });
        const oldHistory = state.entries[key]?.history;
        entry(key, { report, run, loading: false, loadError: '', generationError: '', history: oldHistory ? { ...oldHistory, reports: [report, ...oldHistory.reports.filter(item => item.id !== report.id)].slice(0, 50), runs: [run, ...oldHistory.runs].slice(0, 50) } : { reports: [report], runs: [run], limit: 50 } });
        publish({ index: { ...state.index, targets: state.index.targets.map(item => researchKey(item.target) === key ? { ...item, latestReport: report, latestRun: run } : item) } });
      } catch (error) {
        const run = error?.payload?.run;
        nextVersion(key);
        refreshId += 1;
        publish({ loading: false });
        const history = state.entries[key]?.history;
        entry(key, { loading: false, generationError: '本次生成失败；上一份成功报告及其数据时间未变。可手动重试。', ...(run ? { run, history: { reports: history?.reports || [], runs: [run, ...(history?.runs || []).filter(item => item.id !== run.id)].slice(0, 50), limit: 50 } } : {}) });
        if (run) publish({ index: { ...state.index, targets: state.index.targets.map(item => researchKey(item.target) === key ? { ...item, latestRun: run } : item) } });
      } finally { publish({ pending: { ...state.pending, [key]: false } }); }
    },
    getSnapshot: () => state,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    select(target) { publish({ selected: researchKey(target) }); },
    async refresh() {
      const id = ++refreshId;
      publish({ loading: true, error: '' });
      try {
        const index = await request('/stock-research');
        if (id !== refreshId) return;
        const selected = index.targets.some(item => researchKey(item.target) === state.selected) ? state.selected : index.targets[0] ? researchKey(index.targets[0].target) : null;
        const entries = { ...state.entries };
        for (const item of index.targets) {
          const key = researchKey(item.target);
          const current = entries[key];
          if (current && !state.pending[key]) entries[key] = { ...current, run: item.latestRun, generationError: current.run?.id === item.latestRun?.id ? current.generationError : '' };
        }
        publish({ index, selected, entries });
      } catch { if (id === refreshId) publish({ error: '持仓研判读取失败，请重试；已有内容保留。' }); }
      finally { if (id === refreshId) publish({ loading: false }); }
    }
  };
  return view;
}
