const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeEvidence } = require('../local-hub/src/stock-research-evidence.js');
const modulePath = '../local-hub/src/stock-research-report.js';
const cutoff = '2026-10-15T20:00:00.000Z';
const now = () => Date.parse('2026-10-15T20:00:05Z');
const source = (changes = {}) => normalizeEvidence({ provider: 'finnhub-news', originalUrl: 'https://news.example/fixture', title: 'Fixture only', content: 'Fixture demand grew; margins fell. Not real research.', contentLevel: 'summary', publishedAt: '2026-10-15T18:00:00Z', dataAsOf: '2026-10-15T18:00:00Z', fetchedAt: '2026-10-15T20:00:01Z', ...changes }, { dataCutoff: cutoff });
const collection = (evidence = [source()]) => ({ target: { market: 'US', symbol: 'AAPL', assetType: 'stock', quantity: 999, notes: 'PRIVATE_SENTINEL' }, dataCutoff: cutoff, status: 'partial', evidence, sources: { news: { status: 'ok', accepted: evidence.length, rejected: 0 }, filings: { status: 'error', code: 'RESEARCH_HTTP_ERROR' } } });
const claim = (text, sourceIds = [source().sourceId]) => ({ text, sourceIds });
const draft = (changes = {}) => ({ stance: 'neutral', horizon: 'weeks', conclusion: claim('Fixture demand and margin signals conflict; no directional edge.'), supportingEvidence: [claim('Fixture demand grew.')], opposingEvidence: [claim('Fixture margins fell.')], invalidationConditions: [claim('If margin pressure reverses, reassess this hypothesis.')], nextEvents: [], gaps: ['Only a news summary is available.'], ...changes });

test('仅由采集证据建立结构化报告，保留内容层级与缺口，不接受模型元数据替换', () => {
  const { validateResearchReport } = require(modulePath);
  const report = validateResearchReport(draft({ target: { symbol: 'EVIL' }, apiKey: 'DROP', dataCutoff: '2099-01-01' }), collection(), { now });
  assert.equal(report.stance, 'neutral');
  assert.equal(report.horizon, 'weeks');
  assert.deepEqual(report.target, { market: 'US', symbol: 'AAPL', assetType: 'stock' });
  assert.equal(report.dataCutoff, cutoff);
  assert.equal(report.evidence[0].contentLevel, 'summary');
  assert.equal(report.evidence[0].publishedAt, source().publishedAt);
  assert.equal(report.templateVersion, 'stock-research-v1');
  assert.equal(report.validation, 'structural-only');
  assert.equal(report.requiresHumanReview, true);
  assert.ok(report.gaps.some(g => g.code === 'SOURCE_UNAVAILABLE' && g.source === 'filings'));
  assert.ok(report.gaps.some(g => g.code === 'SUMMARY_NOT_FULL_TEXT'));
  assert.equal(JSON.stringify(report).includes('PRIVATE_SENTINEL'), false);
  assert.equal(JSON.stringify(report).includes('DROP'), false);
});

test('核心结论及每一证据/反证拒绝未知或空引用，不能静默过滤后有效化', () => {
  const { validateResearchReport } = require(modulePath);
  for (const field of ['conclusion', 'supportingEvidence', 'opposingEvidence', 'invalidationConditions']) {
    for (const ids of [[], ['src_unknown'], [source().sourceId, 'src_unknown'], [source().sourceId, source().sourceId]]) {
      const value = claim('Fixture claim', ids);
      assert.throws(() => validateResearchReport(draft({ [field]: field === 'conclusion' ? value : [value] }), collection(), { now }), /RESEARCH_INVALID_CITATION/);
    }
  }
  assert.throws(() => validateResearchReport(draft({ stance: 'buy' }), collection(), { now }), /RESEARCH_INVALID_REPORT/);
  assert.throws(() => validateResearchReport(draft({ horizon: 'tomorrow' }), collection(), { now }), /RESEARCH_INVALID_REPORT/);
  assert.throws(() => validateResearchReport(draft({ conclusion: claim('x'.repeat(2001)) }), collection(), { now }), /RESEARCH_INVALID_REPORT/);
});

test('重验证采集边界：未来材料、被篡改ID/截止时间、重复来源与未来cutoff均拒绝', () => {
  const { validateResearchReport } = require(modulePath);
  for (const change of [
    { publishedAt: '2026-10-16T00:00:00Z' }, { dataAsOf: '2026-10-16T00:00:00Z' },
    { content: 'tampered' }, { sourceId: 'src_unknown' }, { dataCutoff: '2026-10-14T20:00:00Z' }
  ]) assert.throws(() => validateResearchReport(draft(), collection([{ ...source(), ...change }]), { now }), /RESEARCH_/);
  assert.throws(() => validateResearchReport(draft(), collection([source(), source()]), { now }), /RESEARCH_INVALID_EVIDENCE/);
  assert.throws(() => validateResearchReport(draft(), { ...collection(), dataCutoff: '2026-10-16T20:00:00Z' }, { now }), /RESEARCH_FUTURE_CUTOFF/);
  assert.throws(() => validateResearchReport(draft(), { ...collection(), target: { market: 'US', symbol: 'BTC', assetType: 'crypto' } }, { now }), /RESEARCH_UNSUPPORTED/);
});

test('不足不硬判：空/过期/仅报价日历/发布时间未知不能支撑核心方向，中性也需证据', () => {
  const { validateResearchReport, prepareResearchInput } = require(modulePath);
  const stale = source({ publishedAt: '2026-08-01T00:00:00Z', dataAsOf: '2026-08-01T00:00:00Z' });
  const quote = source({ provider: 'market-snapshot', contentLevel: 'snapshot', content: '{"symbol":"AAPL","currentPrice":100}' });
  const unknown = source({ publishedAt: null });
  for (const evidence of [[], [stale], [quote], [unknown]]) {
    assert.equal(prepareResearchInput(collection(evidence), { now }).canAssess, false);
    for (const stance of ['neutral', 'bullish', 'bearish']) {
      const ref = evidence[0]?.sourceId;
      const value = claim('Unsupported core', ref ? [ref] : []);
      assert.throws(() => validateResearchReport(draft({ stance, conclusion: value, supportingEvidence: [value], opposingEvidence: [value], invalidationConditions: [value] }), collection(evidence), { now }), /RESEARCH_(?:INVALID_CITATION|INSUFFICIENT_EVIDENCE)/);
    }
    const report = validateResearchReport(draft({ stance: 'insufficient', conclusion: null, supportingEvidence: [], opposingEvidence: [], invalidationConditions: [] }), collection(evidence), { now });
    assert.equal(report.stance, 'insufficient');
    assert.equal(report.conclusion, null);
    assert.ok(report.gaps.length > 0);
  }
  assert.throws(() => validateResearchReport(draft({ supportingEvidence: [], opposingEvidence: [] }), collection(), { now }), /RESEARCH_UNSUPPORTED_CONCLUSION/);
  assert.throws(() => validateResearchReport(draft({ invalidationConditions: [] }), collection(), { now }), /RESEARCH_UNSUPPORTED_CONCLUSION/);
  assert.throws(() => validateResearchReport(draft({ stance: 'bullish', supportingEvidence: [] }), collection(), { now }), /RESEARCH_UNSUPPORTED_CONCLUSION/);
  assert.throws(() => validateResearchReport(draft({ stance: 'insufficient', conclusion: claim('Actually bullish') }), collection(), { now }), /RESEARCH_INVALID_REPORT/);
});

test('下一事件只能从采集的日历引用派生，保留未来计划/未知时间，不猜下一交易日', () => {
  const { validateResearchReport } = require(modulePath);
  const event = source({ provider: 'macro-calendar', contentLevel: 'schedule', title: 'Fixture scheduled event', eventAt: '2026-10-20T12:30:00Z', timeZone: 'America/New_York', publishedAt: null });
  const unknown = source({ provider: 'earnings-calendar', contentLevel: 'schedule', eventAt: null, timeZone: 'America/New_York', publishedAt: null });
  const input = collection([source(), event, unknown]);
  const report = validateResearchReport(draft({ nextEvents: [{ sourceId: event.sourceId, reason: 'Watch the release.' }, { sourceId: unknown.sourceId, reason: 'Date unconfirmed.' }] }), input, { now });
  assert.equal(report.nextEvents[0].eventAt, '2026-10-20T12:30:00.000Z');
  assert.equal(report.nextEvents[0].title, event.title);
  assert.equal(report.nextEvents[1].eventAt, null);
  assert.equal(report.nextTradingDay, null);
  for (const nextEvents of [[{ sourceId: 'src_unknown', reason: 'x' }], [{ sourceId: source().sourceId, reason: 'x' }], [{ sourceId: event.sourceId, reason: 'x', eventAt: '2099-01-01' }]]) {
    assert.throws(() => validateResearchReport(draft({ nextEvents }), input, { now }), /RESEARCH_INVALID_EVENT/);
  }
});

test('覆盖限量/失败代码/未知事件时间不能被模型隐藏，状态白名单不外发任意字段', () => {
  const { validateResearchReport } = require(modulePath);
  const input = collection();
  input.sources.news = { status: 'ok', accepted: 8, rejected: 0, received: 120, scanned: 8, limited: true, apiKey: 'PRIVATE_SENTINEL' };
  input.sources.filings.code = 'RESEARCH_SOURCE_FAILED';
  input.sources.quote = { status: 'PRIVATE_SENTINEL', message: 'PRIVATE_SENTINEL' };
  const report = validateResearchReport(draft({ gaps: [] }), input, { now });
  assert.deepEqual(report.sources.news, { status: 'ok', accepted: 8, rejected: 0, received: 120, scanned: 8, limited: true });
  assert.equal(report.sources.filings.code, 'RESEARCH_SOURCE_FAILED');
  assert.ok(report.gaps.some(g => g.code === 'SOURCE_LIMITED' && g.source === 'news'));
  assert.equal(report.sources.quote.status, 'unavailable');
  assert.equal(JSON.stringify(report).includes('PRIVATE_SENTINEL'), false);
  for (const stance of ['bullish', 'bearish']) assert.equal(validateResearchReport(draft({ stance }), collection(), { now }).stance, stance);
  const stale = source({ originalUrl: 'https://news.example/stale', publishedAt: '2026-08-01T00:00:00Z', dataAsOf: '2026-08-01T00:00:00Z' });
  assert.throws(() => validateResearchReport(draft({ conclusion: claim('Mixing fresh and stale as current core', [source().sourceId, stale.sourceId]), opposingEvidence: [claim('Stale fact', [stale.sourceId])] }), collection([source(), stale]), { now }), /RESEARCH_UNSUPPORTED_CONCLUSION/);
  assert.throws(() => validateResearchReport(draft({ conclusion: claim('Invented citation https://fake.example/now') }), collection(), { now }), /RESEARCH_INVALID_REPORT/);
});

test('材料容量覆盖采集器上限，过期日历不可冒充下一事件；未知日期与缺少正反面显式列缺口', () => {
  const { validateResearchReport, prepareResearchInput } = require(modulePath);
  const many = Array.from({ length: 33 }, (_, i) => source({ originalUrl: `https://news.example/${i}` }));
  assert.equal(prepareResearchInput(collection(many), { now }).evidence.length, 33);
  assert.throws(() => prepareResearchInput(collection([...many, source()]), { now }), /RESEARCH_INVALID_EVIDENCE/);
  const staleEvent = source({ provider: 'macro-calendar', contentLevel: 'schedule', eventAt: '2026-10-20T12:30:00Z', timeZone: 'America/New_York', publishedAt: null, dataAsOf: '2026-08-01T00:00:00Z' });
  assert.throws(() => validateResearchReport(draft({ nextEvents: [{ sourceId: staleEvent.sourceId, reason: 'Watch' }] }), collection([source(), staleEvent]), { now }), /RESEARCH_INVALID_EVENT/);
  const event = source({ provider: 'earnings-calendar', contentLevel: 'schedule', eventAt: null, timeZone: 'America/New_York', publishedAt: null });
  const report = validateResearchReport(draft({ opposingEvidence: [], gaps: [] }), collection([source(), event]), { now });
  assert.ok(report.gaps.some(g => g.code === 'EVENT_TIME_UNKNOWN' && g.sourceId === event.sourceId));
  assert.ok(report.gaps.some(g => g.code === 'NO_OPPOSING_EVIDENCE'));
});
