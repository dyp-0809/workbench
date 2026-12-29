const test = require('node:test');
const assert = require('node:assert/strict');

const old = { currentPrice: 110, trailingPE: 25, forwardPE: 20, priceUpdatedAt: '2026-10-15T20:00:00Z' };
test('partial refresh merges success and preserves failed and skipped snapshots without mutating input', async () => {
  const { mergeEntryMarketData } = await import('../packages/module-stock/src/stockEntryMarketData.js');
  const current = { a: { ...old }, b: { ...old }, hk: { ...old } };
  const before = structuredClone(current);
  const next = mergeEntryMarketData(current, { updated: [{ id: 'a', currentPrice: 99, priceUpdatedAt: '2026-10-16T20:00:00Z' }], failed: [{ id: 'b', reason: 'timeout' }], skipped: [{ id: 'hk', reason: 'US only' }] });
  assert.equal(next.a.currentPrice, 99);
  assert.equal(next.a.trailingPE, 25);
  assert.deepEqual(next.b, { ...old, error: 'timeout' });
  assert.deepEqual(next.hk, { ...old, skipped: 'US only' });
  assert.deepEqual(current, before);
});

test('valuation failure keeps old PE and valuation time without rejecting a fresh quote, retry clears errors', async () => {
  const { mergeEntryMarketData } = await import('../packages/module-stock/src/stockEntryMarketData.js');
  const current = { a: { ...old, error: 'old quote error', skipped: 'old skip' } };
  const next = mergeEntryMarketData(current, { updated: [{ id: 'a', currentPrice: 95, priceUpdatedAt: '2026-10-16T20:00:00Z', trailingPE: null, forwardPE: null, valuationError: 'PE timeout' }] });
  assert.equal(next.a.currentPrice, 95);
  assert.equal(next.a.priceUpdatedAt, '2026-10-16T20:00:00Z');
  assert.equal(next.a.trailingPE, 25);
  assert.equal(next.a.forwardPE, 20);
  assert.equal(next.a.valuationUpdatedAt, old.priceUpdatedAt);
  assert.equal(next.a.error, null);
  assert.equal(next.a.skipped, null);
  assert.equal(next.a.valuationError, 'PE timeout');
  const recovered = mergeEntryMarketData(next, { updated: [{ id: 'a', currentPrice: 96, trailingPE: 26, forwardPE: null, priceUpdatedAt: '2026-10-17T20:00:00Z', valuationError: null }] });
  assert.equal(recovered.a.valuationError, null);
  assert.equal(recovered.a.trailingPE, 26);
  assert.equal(recovered.a.forwardPE, null); // successful missing PE is not stale PE
  assert.equal(recovered.a.valuationUpdatedAt, '2026-10-17T20:00:00Z');
});

test('all failed, no previous values, repeated failures and recovery do not invent values or advance old time', async () => {
  const { mergeEntryMarketData } = await import('../packages/module-stock/src/stockEntryMarketData.js');
  const next = mergeEntryMarketData({ a: { ...old, valuationError: 'PE timeout', valuationUpdatedAt: old.priceUpdatedAt } }, { failed: [{ id: 'a', reason: 'timeout' }, { id: 'b', reason: 'timeout' }] });
  const twice = mergeEntryMarketData(next, { failed: [{ id: 'a', reason: 'timeout again' }] });
  assert.equal(twice.a.currentPrice, old.currentPrice);
  assert.equal(twice.a.priceUpdatedAt, old.priceUpdatedAt);
  assert.equal(twice.a.valuationUpdatedAt, old.priceUpdatedAt);
  assert.equal(twice.a.valuationError, 'PE timeout');
  assert.deepEqual(twice.b, { error: 'timeout' });
  const recovered = mergeEntryMarketData(twice, { updated: [{ id: 'b', currentPrice: 90, trailingPE: null, forwardPE: null, valuationError: null, priceUpdatedAt: 'new time' }] });
  assert.equal(recovered.b.error, null);
  assert.equal(recovered.b.currentPrice, 90);
  assert.equal(recovered.b.trailingPE, null);
  const noPE = mergeEntryMarketData({}, { updated: [{ id: 'c', currentPrice: 80, trailingPE: null, forwardPE: null, valuationError: 'no PE', priceUpdatedAt: 'new quote time' }] });
  assert.equal(noPE.c.currentPrice, 80);
  assert.equal(noPE.c.trailingPE, undefined);
  assert.equal(noPE.c.valuationUpdatedAt, undefined);
  const stillNoPE = mergeEntryMarketData(noPE, { updated: [{ id: 'c', currentPrice: 81, valuationError: 'still no PE', priceUpdatedAt: 'later quote time' }] });
  assert.equal(stillNoPE.c.valuationUpdatedAt, undefined);
});
