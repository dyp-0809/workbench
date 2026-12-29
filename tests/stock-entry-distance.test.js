const test = require('node:test');
const assert = require('node:assert/strict');

test('高于目标的差额为正，百分比以用户目标价为分母', async () => {
  const { getEntryPriceDistance } = await import('../packages/module-stock/src/stockEntryDistance.js');
  assert.deepEqual(getEntryPriceDistance(120, 100), { difference: 20, percent: 20, direction: 'above' });
});

test('等于目标是零差额；低于目标保留负值而非收益率', async () => {
  const { getEntryPriceDistance } = await import('../packages/module-stock/src/stockEntryDistance.js');
  assert.deepEqual(getEntryPriceDistance(100, 100), { difference: 0, percent: 0, direction: 'at' });
  assert.deepEqual(getEntryPriceDistance(80, 100), { difference: -20, percent: -20, direction: 'below' });
});

test('缺失、零、负数和非法数字不能被强制转换为有效报价或目标', async () => {
  const { getEntryPriceDistance } = await import('../packages/module-stock/src/stockEntryDistance.js');
  for (const invalid of [undefined, null, 0, -1, NaN, Infinity, -Infinity, '', '100', 'invalid', true, {}, []]) {
    assert.equal(getEntryPriceDistance(invalid, 100), null);
    assert.equal(getEntryPriceDistance(100, invalid), null);
  }
});

test('百分比不提前取整；溢出的派生距离不展示为有效数字', async () => {
  const { getEntryPriceDistance } = await import('../packages/module-stock/src/stockEntryDistance.js');
  const distance = getEntryPriceDistance(10, 3);
  assert.equal(distance.difference, 7);
  assert.equal(distance.percent, 7 / 3 * 100);
  assert.equal(getEntryPriceDistance(Number.MAX_VALUE, Number.MIN_VALUE), null);
});
