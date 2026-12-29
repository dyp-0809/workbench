const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createContentHub } = require('../local-hub/src/content-hub');

test('shell only fetches route dependencies and preserves successful results', async () => {
  const { loadPageData } = await import('../packages/shell/src/pageData.js');
  const calls = [];
  const request = async endpoint => {
    calls.push(endpoint);
    if (endpoint === '/stock-positions') throw new Error('offline');
    return endpoint;
  };
  assert.deepEqual(await loadPageData('dashboard-v2', request), { dashboard: '/dashboard', error: 'offline' });
  assert.deepEqual(calls, ['/dashboard', '/stock-positions']);
  assert.deepEqual(await loadPageData('tasks', request), {});
  assert.equal(calls.length, 2);
  assert.deepEqual(await loadPageData('analytics-v2', request), { dashboard: '/dashboard', packs: '/content-packs' });
  assert.deepEqual(await loadPageData('settings', request), {
    dashboard: '/dashboard', model: '/model-settings', pairing: '/pairing-code', schedules: '/schedules'
  });
  assert.deepEqual(await loadPageData('ai-overview', request), { model: '/model-settings' });
});

test('cache only versioned assets, never HTML fallbacks or API responses', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-shell-'));
  const staticDirectory = path.join(dir, 'public');
  fs.mkdirSync(path.join(staticDirectory, 'assets'), { recursive: true });
  for (const file of ['index.html', 'assets/app.js', 'assets/index-Xk_3rb9z.css', 'assets/Page-1_4-5067.js']) {
    fs.writeFileSync(path.join(staticDirectory, file), file);
  }
  const hub = createContentHub({ dataDirectory: dir, staticDirectory });
  t.after(async () => { await hub.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { port } = await hub.listen(0);
  const cache = async route => {
    const response = await fetch('http://127.0.0.1:' + port + route);
    assert.equal(response.status, 200);
    await response.text();
    return response.headers.get('cache-control');
  };
  for (const route of ['/', '/stock/positions', '/v1/health', '/assets/app.js', '/assets/missing-12345678.js']) {
    assert.equal(await cache(route), 'no-store');
  }
  for (const route of ['/assets/index-Xk_3rb9z.css', '/assets/Page-1_4-5067.js']) {
    assert.match(await cache(route), /private, .*immutable/);
  }
});
