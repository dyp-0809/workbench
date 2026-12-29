const { normalizeEvidence, instant } = require('./stock-research-evidence.js');
const TEMPLATE_VERSION = 'stock-research-v1';
// Conservative eligibility windows for this weeks-horizon template, not a quality score.
const MAX_AGE_DAYS = Object.freeze({ summary: 14, excerpt: 400, snapshot: 1, schedule: 7 });
const SOURCE_CODES = new Set(['RESEARCH_DISABLED', 'RESEARCH_SEC_CONTACT_REQUIRED', 'RESEARCH_FINNHUB_PERMISSION_REQUIRED', 'RESEARCH_INVALID_PAYLOAD', 'RESEARCH_HTTP_403', 'RESEARCH_HTTP_429', 'RESEARCH_TIMEOUT', 'RESEARCH_SIZE_LIMIT', 'RESEARCH_DNS_DENIED', 'RESEARCH_REDIRECT_DENIED', 'RESEARCH_BACKOFF_LIMIT', 'RESEARCH_SNAPSHOT_MISSING', 'RESEARCH_SOURCE_FAILED']);

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function prepareResearchInput(collection, { now = Date.now } = {}) {
  if (!collection || !collection.target || !['ok', 'partial', 'insufficient'].includes(collection.status)) fail('RESEARCH_UNSUPPORTED');
  const dataCutoff = instant(collection.dataCutoff);
  if (Date.parse(dataCutoff) > now()) fail('RESEARCH_FUTURE_CUTOFF');
  const target = { market: collection.target.market, symbol: collection.target.symbol, assetType: collection.target.assetType };
  if (target.market !== 'US' || target.assetType !== 'stock' || typeof target.symbol !== 'string' || !/^[A-Z][A-Z0-9.-]{0,14}$/.test(target.symbol)) fail('RESEARCH_UNSUPPORTED');
  if (!Array.isArray(collection.evidence) || collection.evidence.length > 33) fail('RESEARCH_INVALID_EVIDENCE');
  const ids = new Set();
  const evidence = collection.evidence.map(item => {
    const normalized = normalizeEvidence(item, { dataCutoff });
    if (normalized.sourceId !== item.sourceId || instant(item.dataCutoff) !== dataCutoff || ids.has(item.sourceId)) fail('RESEARCH_INVALID_EVIDENCE');
    ids.add(item.sourceId);
    return normalized;
  });
  const sources = {};
  const gaps = [];
  for (const key of ['news', 'filings', 'quote', 'valuation', 'calendar']) {
    const source = collection.sources?.[key];
    sources[key] = { status: ['ok', 'partial', 'empty', 'unavailable', 'error'].includes(source?.status) ? source.status : 'unavailable' };
    for (const count of ['accepted', 'rejected', 'received', 'scanned', 'eligible']) {
      if (Number.isSafeInteger(source?.[count]) && source[count] >= 0) sources[key][count] = source[count];
    }
    if (typeof source?.limited === 'boolean') sources[key].limited = source.limited;
    if (SOURCE_CODES.has(source?.code)) sources[key].code = source.code;
    if (sources[key].status !== 'ok') gaps.push({ code: 'SOURCE_UNAVAILABLE', source: key });
    if (sources[key].limited) gaps.push({ code: 'SOURCE_LIMITED', source: key });
  }
  if (evidence.some(item => item.contentLevel === 'summary')) gaps.push({ code: 'SUMMARY_NOT_FULL_TEXT' });
  if (evidence.some(item => item.contentLevel === 'excerpt')) gaps.push({ code: 'EXCERPT_NOT_FULL_FILING' });
  const eligibleCoreSourceIds = [];
  for (const item of evidence) {
    const ageDays = (Date.parse(dataCutoff) - Date.parse(item.dataAsOf)) / 86400000;
    const stale = ageDays > MAX_AGE_DAYS[item.contentLevel];
    if (stale) gaps.push({ code: 'STALE_SOURCE', sourceId: item.sourceId });
    if (!item.publicationTimeKnown) gaps.push({ code: 'PUBLICATION_TIME_UNKNOWN', sourceId: item.sourceId });
    if (item.contentLevel === 'schedule' && item.eventAt === null) gaps.push({ code: 'EVENT_TIME_UNKNOWN', sourceId: item.sourceId });
    if (!stale && item.publicationTimeKnown && ['summary', 'excerpt'].includes(item.contentLevel)) eligibleCoreSourceIds.push(item.sourceId);
  }
  if (!eligibleCoreSourceIds.length) gaps.push({ code: 'NO_CURRENT_CORE_EVIDENCE' });
  gaps.push({ code: 'NEXT_TRADING_DAY_UNVERIFIED' });
  return { target, dataCutoff, evidence, sources, gaps, eligibleCoreSourceIds, canAssess: eligibleCoreSourceIds.length > 0, generatedAt: new Date(now()).toISOString() };
}

function boundedText(value, max = 2000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /https?:\/\/|www\.|\]\s*\(/i.test(value)) fail('RESEARCH_INVALID_REPORT');
  return value.trim();
}

function list(value, max = 8) {
  if (!Array.isArray(value) || value.length > max) fail('RESEARCH_INVALID_REPORT');
  return value;
}

function validateResearchReport(payload, collection, options) {
  const input = prepareResearchInput(collection, options);
  if (!payload || !['bullish', 'neutral', 'bearish', 'insufficient'].includes(payload.stance) || payload.horizon !== 'weeks') fail('RESEARCH_INVALID_REPORT');
  const ids = new Set(input.evidence.map(item => item.sourceId));
  const normalizeClaim = item => {
    const text = boundedText(item?.text);
    const refs = item?.sourceIds;
    if (!Array.isArray(refs) || !refs.length || refs.length > 8 || new Set(refs).size !== refs.length || refs.some(id => !ids.has(id))) fail('RESEARCH_INVALID_CITATION');
    return { text, sourceIds: [...refs] };
  };
  const stance = payload.stance;
  if (stance !== 'insufficient' && !input.canAssess) fail('RESEARCH_INSUFFICIENT_EVIDENCE');
  if (stance === 'insufficient' && payload.conclusion !== null) fail('RESEARCH_INVALID_REPORT');
  const conclusion = stance === 'insufficient' ? null : normalizeClaim(payload.conclusion);
  const supportingEvidence = list(payload.supportingEvidence).map(normalizeClaim);
  const opposingEvidence = list(payload.opposingEvidence).map(normalizeClaim);
  const invalidationConditions = list(payload.invalidationConditions).map(normalizeClaim);
  if (conclusion) {
    const used = new Set([...supportingEvidence, ...opposingEvidence].flatMap(item => item.sourceIds));
    if (!conclusion.sourceIds.some(id => input.eligibleCoreSourceIds.includes(id)) || conclusion.sourceIds.some(id => !used.has(id) || input.gaps.some(gap => gap.code === 'STALE_SOURCE' && gap.sourceId === id)) || !invalidationConditions.length || (stance === 'bullish' && !supportingEvidence.length) || (stance === 'bearish' && !opposingEvidence.length)) fail('RESEARCH_UNSUPPORTED_CONCLUSION');
  }
  const eventIds = new Set();
  const nextEvents = list(payload.nextEvents).map(item => {
    const source = input.evidence.find(source => source.sourceId === item?.sourceId);
    if (!source || source.contentLevel !== 'schedule' || input.gaps.some(gap => gap.code === 'STALE_SOURCE' && gap.sourceId === item.sourceId) || eventIds.has(item.sourceId) || Object.keys(item).some(key => !['sourceId', 'reason'].includes(key)) || (source.eventAt && source.eventAt <= input.dataCutoff)) fail('RESEARCH_INVALID_EVENT');
    eventIds.add(item.sourceId);
    return { sourceId: source.sourceId, title: source.title, originalUrl: source.originalUrl, eventAt: source.eventAt, timeZone: source.timeZone, reason: boundedText(item.reason, 500) };
  });
  if (!supportingEvidence.length) input.gaps.push({ code: 'NO_SUPPORTING_EVIDENCE' });
  if (!opposingEvidence.length) input.gaps.push({ code: 'NO_OPPOSING_EVIDENCE' });
  return { target: input.target, dataCutoff: input.dataCutoff, generatedAt: input.generatedAt,
    templateVersion: TEMPLATE_VERSION, validation: 'structural-only', requiresHumanReview: true,
    stance, horizon: 'weeks', conclusion, supportingEvidence, opposingEvidence, invalidationConditions, nextEvents, nextTradingDay: null,
    evidence: input.evidence, sources: input.sources,
    gaps: [...input.gaps, ...list(payload.gaps, 12).map(text => ({ code: 'MODEL_GAP', text: boundedText(text, 500) }))] };
}

module.exports = { prepareResearchInput, validateResearchReport, TEMPLATE_VERSION };
