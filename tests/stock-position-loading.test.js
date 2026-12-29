const test = require('node:test');
const assert = require('node:assert/strict');

for (const path of ['/stock-positions', '/stock-sold-positions', '/stock-deposits']) {
  test(`${path} 失败不返回缺失部分的资金快照`, async () => {
    const { loadStockPositionSnapshot } = await import('../packages/module-stock/src/stockPositionLoading.js');
    await assert.rejects(loadStockPositionSnapshot(async (requested) => {
      if (requested === path) throw new Error('数据暂不可用');
      return fixture[requested];
    }), /数据暂不可用/);
  });
}

test('真实空持仓和零资金是成功快照，恢复后仍可正常读取', async () => {
  const { loadStockPositionSnapshot } = await import('../packages/module-stock/src/stockPositionLoading.js');
  const empty = { ...fixture, '/stock-positions': { positions: [] }, '/stock-settings': { settings: { totalAssets: 0, cnTotalAssets: 0, cryptoTotalAssets: 0 } } };
  const result = await loadStockPositionSnapshot(async (path) => empty[path]);
  assert.deepEqual(result.positions, []);
  assert.equal(result.settings.totalAssets, 0);
  assert.equal(result.symbolsError, '');
  const recovered = await loadStockPositionSnapshot(async (path) => fixture[path]);
  assert.equal(recovered.positions[0].symbol, 'AAPL');
  assert.equal(recovered.settings.totalAssets, 1000);
});

const fixture = {
  '/stock-positions': { positions: [{ id: 'position-1', symbol: 'AAPL' }] },
  '/stock-sold-positions': { soldPositions: [] },
  '/stock-deposits': { deposits: [] },
  '/stock-settings': { settings: { totalAssets: 1000, cnTotalAssets: 0, cryptoTotalAssets: 0 } },
  '/stock-symbols': { symbols: [{ symbol: 'AAPL' }] }
};

test('代码建议失败不阻断持仓和资金快照，返回独立的可重试警告', async () => {
  const { loadStockPositionSnapshot } = await import('../packages/module-stock/src/stockPositionLoading.js');
  const result = await loadStockPositionSnapshot(async (path) => {
    if (path === '/stock-symbols') throw new Error('代码表不可用');
    return fixture[path];
  });
  assert.deepEqual(result.positions, fixture['/stock-positions'].positions);
  assert.equal(result.settings.totalAssets, 1000);
  assert.equal(result.symbols, null);
  assert.match(result.symbolsError, /代码表不可用/);
});

test('必要资金数据失败时拒绝整份快照，不以默认零资产充当成功', async () => {
  const { loadStockPositionSnapshot } = await import('../packages/module-stock/src/stockPositionLoading.js');
  await assert.rejects(loadStockPositionSnapshot(async (path) => {
    if (path === '/stock-settings') throw new Error('资金读取失败');
    return fixture[path];
  }), /资金读取失败/);
});
