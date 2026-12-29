const { createHash } = require('node:crypto');
const { parsePublicUrl } = require('./public-web-capture.js');
const LEVELS = { 'finnhub-news': 'summary', 'sec-filing': 'excerpt', 'market-snapshot': 'snapshot', 'macro-calendar': 'schedule', 'earnings-calendar': 'schedule' };

function researchError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) throw researchError('RESEARCH_INVALID_TIME');
  if (Number(value.slice(11, 13)) > 23 || Number(value.slice(14, 16)) > 59 || Number(value.slice(17, 19)) > 59) throw researchError('RESEARCH_INVALID_TIME');
  const date = new Date(value);
  const day = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || day.toISOString().slice(0, 10) !== value.slice(0, 10)) throw researchError('RESEARCH_INVALID_TIME');
  return date.toISOString();
}

function text(value, max, required = true) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw researchError('RESEARCH_INVALID_CONTENT');
  return value.trim();
}

// Allow-list fields: never spread caller/provider objects into a model-bound record.
function normalizeEvidence(input, { dataCutoff }) {
  if (!input || !Object.hasOwn(LEVELS, input.provider) || LEVELS[input.provider] !== input.contentLevel) throw researchError('RESEARCH_INVALID_CONTENT');
  let originalUrl;
  try { originalUrl = parsePublicUrl(input.originalUrl).toString(); } catch { throw researchError('RESEARCH_INVALID_URL'); }
  const value = {
    provider: input.provider, originalUrl,
    title: text(input.title, 300), content: text(input.content, 6000), contentLevel: input.contentLevel,
    publishedAt: input.publishedAt === null ? null : instant(input.publishedAt),
    fetchedAt: instant(input.fetchedAt), dataAsOf: instant(input.dataAsOf),
    dataCutoff: instant(dataCutoff), trust: 'data', publicationTimeKnown: input.publishedAt !== null
  };
  if ((value.publishedAt && value.publishedAt > value.dataCutoff) || value.dataAsOf > value.dataCutoff || value.fetchedAt < value.dataAsOf || (value.publishedAt && value.fetchedAt < value.publishedAt)) throw researchError('RESEARCH_FUTURE_MATERIAL');
  if (input.provider === 'sec-filing') {
    if (!/^(?:10-K|10-Q|8-K|20-F|6-K)(?:\/A)?$/.test(input.form) || !/^\d{10}-\d{2}-\d{6}$/.test(input.accession) || !['instant', 'date-conservative'].includes(input.publicationPrecision) || input.extraction !== 'bounded-text-excerpt') throw researchError('RESEARCH_INVALID_CONTENT');
    value.form = input.form; value.accession = input.accession; value.isAmendment = input.form.endsWith('/A');
    value.reportDate = input.reportDate === null ? null : instant(`${input.reportDate}T00:00:00Z`).slice(0, 10);
    if (value.reportDate && value.reportDate > value.publishedAt?.slice(0, 10)) throw researchError('RESEARCH_INVALID_TIME');
    value.publicationPrecision = input.publicationPrecision; value.extraction = input.extraction;
  }
  if (input.contentLevel === 'schedule') {
    value.eventAt = input.eventAt === null ? null : instant(input.eventAt);
    value.timeZone = text(input.timeZone, 80);
    try { new Intl.DateTimeFormat('en', { timeZone: value.timeZone }); } catch { throw researchError('RESEARCH_INVALID_TIME'); }
  }
  const { fetchedAt, dataCutoff: cutoff, ...identity } = value;
  return { sourceId: `src_${createHash('sha256').update(JSON.stringify(identity)).digest('hex')}`, ...value };
}

module.exports = { normalizeEvidence, instant };
