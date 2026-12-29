const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createContentHub } = require('../local-hub/src/content-hub.js');

async function withRefresh(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-refresh-'));
  const calls = [];
  let mode = 'initial';
  const quote = async (symbol) => {
    calls.push(symbol);
    if (mode === 'partial' && symbol === 'FAIL') throw new Error('模拟超时');
    if (mode === 'invalid' && symbol === 'FAIL') return { currentPrice: 0 };
    return { currentPrice: mode === 'initial' ? 100 : 120, quotedAt: mode === 'initial' ? '2026-10-01T12:00:00Z' : '2026-10-02T12:00:00Z' };
  };
  const hub = createContentHub({ dataDirectory: directory, skillsDirectory: path.join(directory, 'skills'), quoteFetcher: quote, cnQuoteFetcher: quote, cryptoQuoteFetcher: quote });
  try {
    const address = await hub.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${address.port}/v1/stock-positions`;
    const request = async (suffix = '', body) => {
      const response = await fetch(base + suffix, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: response.status, data: await response.json() };
    };
    await run({ request, calls, mode: (value) => { mode = value; } });
  } finally { await hub.close(); fs.rmSync(directory, { recursive: true, force: true }); }
}

for (const market of ['US', 'CN', 'CRYPTO']) {
  test(`${market} 无效报价保留旧价，全失败返回明确结果，恢复后可再次刷新`, async () => {
    await withRefresh(async ({ request, mode }) => {
      await request('', { symbol: 'FAIL', name: '无效报价测试', market: market === 'CRYPTO' ? 'US' : market, assetType: market === 'CRYPTO' ? 'crypto' : 'stock', quantity: 1, costPrice: 90 });
      mode('invalid');
      const result = await request('/refresh-prices', { market });
      assert.equal(result.status, 200);
      assert.equal(result.data.updated.length, 0);
      assert.equal(result.data.failed.length, 1);
      assert.equal((await request()).data.positions[0].currentPrice, 100);
      mode('recovered');
      const recovered = await request('/refresh-prices', { market });
      assert.equal(recovered.data.failed.length, 0);
      assert.equal((await request()).data.positions[0].currentPrice, 120);
    });
  });
}

test('单标的超时仍刷新其他持仓，同代码失败只请求一次并保留旧价与时间', async () => {
  await withRefresh(async ({ request, calls, mode }) => {
    for (const symbol of ['FAIL', 'GOOD', 'FAIL']) {
      assert.equal((await request('', { symbol, name: symbol, market: 'US', quantity: 1, costPrice: 90 })).status, 201);
    }
    calls.length = 0;
    mode('partial');
    const result = await request('/refresh-prices', { market: 'US' });
    assert.equal(result.status, 200);
    assert.equal(result.data.updated.length, 1);
    assert.equal(result.data.failed.length, 2);
    assert.deepEqual(calls.sort(), ['FAIL', 'GOOD']);
    const positions = (await request()).data.positions;
    assert.equal(positions.find(p => p.symbol === 'GOOD').currentPrice, 120);
    for (const position of positions.filter(p => p.symbol === 'FAIL')) {
      assert.equal(position.currentPrice, 100);
      assert.equal(position.priceUpdatedAt, '2026-10-01T12:00:00Z');
    }
  });
});
