const test = require('node:test');
const assert = require('node:assert/strict');

const plans = [
  { id: 'far', entryPrice: 100 },
  { id: 'missing', entryPrice: 100 },
  { id: 'below', entryPrice: 200 },
  { id: 'above', entryPrice: 100 },
  { id: 'equal', entryPrice: 100 },
  { id: 'zero', entryPrice: 0 }
];
const quotes = { far: { currentPrice: 150 }, below: { currentPrice: 180 }, above: { currentPrice: 110 }, equal: { currentPrice: 100 }, zero: { currentPrice: 100 } };
const ids = (rows) => rows.map((row) => row.id);

test('默认保持原顺序，最近/最远按绝对百分比排序，平手稳定且缺失总在末尾', async () => {
  const { selectEntryPlans } = await import('../packages/module-stock/src/stockEntryView.js');
  assert.deepEqual(ids(selectEntryPlans(plans, quotes)), ids(plans));
  assert.deepEqual(ids(selectEntryPlans(plans, quotes, 'all', 'nearest')), ['equal', 'below', 'above', 'far', 'missing', 'zero']);
  assert.deepEqual(ids(selectEntryPlans(plans, quotes, 'all', 'farthest')), ['far', 'below', 'above', 'equal', 'missing', 'zero']);
  assert.deepEqual(ids(plans), ['far', 'missing', 'below', 'above', 'equal', 'zero']);
  assert.equal(selectEntryPlans(plans, quotes)[0], plans[0]);
});

test('状态筛选按有效报价与目标价比较，低于和等于均已到目标，不采信失配的状态枚举', async () => {
  const { selectEntryPlans } = await import('../packages/module-stock/src/stockEntryView.js');
  const mismatched = { ...quotes, below: { currentPrice: 180, status: 'waiting' }, above: { currentPrice: 110, status: 'openable' } };
  assert.deepEqual(ids(selectEntryPlans(plans, mismatched, 'openable')), ['below', 'equal']);
  assert.deepEqual(ids(selectEntryPlans(plans, mismatched, 'waiting', 'nearest')), ['above', 'far']);
  assert.deepEqual(ids(selectEntryPlans(plans, mismatched, 'unavailable', 'farthest')), ['missing', 'zero']);
});

test('无效值资格与任务1一致，空结果不伪造条目，按最新报价重新派生但不修改输入', async () => {
  const { selectEntryPlans } = await import('../packages/module-stock/src/stockEntryView.js');
  for (const invalid of [undefined, null, 0, -1, NaN, Infinity, -Infinity, '', '100', 'invalid', true, {}, []]) {
    const rows = [{ id: 'invalid-quote', entryPrice: 100 }, { id: 'invalid-target', entryPrice: invalid }];
    const data = { 'invalid-quote': { currentPrice: invalid }, 'invalid-target': { currentPrice: 100 } };
    assert.deepEqual(selectEntryPlans(rows, data, 'openable'), []);
    assert.deepEqual(selectEntryPlans(rows, data, 'waiting'), []);
    assert.deepEqual(selectEntryPlans(rows, data, 'unavailable', 'nearest'), rows);
  }
  assert.deepEqual(selectEntryPlans([], {}, 'waiting', 'nearest'), []);
  assert.deepEqual(selectEntryPlans([{ id: 'overflow', entryPrice: Number.MIN_VALUE }], { overflow: { currentPrice: Number.MAX_VALUE } }, 'unavailable').map(p => p.id), ['overflow']);
  const updated = { ...quotes, far: { currentPrice: 101 } };
  assert.deepEqual(ids(selectEntryPlans(plans, updated, 'waiting', 'nearest')), ['far', 'above']);
  assert.equal(quotes.far.currentPrice, 150);
});
