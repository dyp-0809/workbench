const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createContentHub } = require('../local-hub/src/content-hub');

async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-center-'));
  const hub = createContentHub({ dataDirectory: dir, quoteFetcher: async () => ({ currentPrice: 10 }) });
  t.after(async () => { await hub.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { port } = await hub.listen(0);
  const base = 'http://127.0.0.1:' + port + '/v1/';
  const post = async (route, body) => {
    const res = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.ok(res.ok, route + ' ' + res.status);
    return res.json();
  };
  return { dir, hub, post, base, search: async query => (await post('search', { query })).results };
}

test('search only returns navigation fields across seven sources, treats wildcard input literally', async t => {
  const { hub, post, search } = await fixture(t);
  await post('tasks', { title: 'Alpha 100%', notes: 'private-note' });
  await post('expiring-items', { name: 'Alpha reminder', dueDate: '2030-01-01' });
  await post('prompts', { title: 'Alpha prompt', content: 'private-body' });
  await post('programming-records', { title: 'Alpha record', url: 'https://example.com/fixture' });
  await post('stock-entry-plans', { name: 'Alpha plan', symbol: 'AAA', market: 'US', entryPrice: 1 });
  await post('stock-positions', { name: 'Alpha position', symbol: 'AAA', market: 'US', quantity: 1, costPrice: 1 });
  hub.createContentPack({ candidates: [{ content: 'Alpha content' + 'x'.repeat(100) + '末尾词' }] });
  const results = await search('  ALPHA ');
  assert.deepEqual(results.map(r => r.page).sort(), ['ai-prompts', 'expiring', 'library', 'programming-records', 'stock-entry-plans', 'stock-positions', 'tasks']);
  for (const result of results) assert.deepEqual(Object.keys(result).sort(), ['id', 'label', 'page', 'status', 'title']);
  assert.equal((await search('%')).length, 1);
  assert.equal((await search('末尾词'))[0].page, 'library');
  for (const text of ['private-', ' ', null, 'a'.repeat(101), "' OR 1=1 --"]) assert.deepEqual(await search(text), []);
});

test('system checks are read-only and local, backup inventory omits paths and ignores unrelated files', async t => {
  const { base, dir, post } = await fixture(t);
  const vault = path.join(dir, 'backups', 'automatic');
  fs.mkdirSync(vault, { recursive: true });
  for (const name of ['auto-1700000000000.wbenc', 'manual-1710000000000.wbenc', 'unknown.key']) fs.writeFileSync(path.join(vault, name), 'fixture-only');
  const databases = ['workbench.sqlite', 'stock.sqlite'];
  const snapshot = () => databases.map(name => fs.readFileSync(path.join(dir, name)));
  const before = snapshot();
  const response = await fetch(base + 'system/status');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const status = await response.json();
  assert.equal(status.backup.count, 2);
  assert.equal(status.backup.last.kind, 'manual');
  assert.equal(status.backup.automatic, 1700000000000);
  assert.equal(status.databases.length, 2);
  assert.ok(!JSON.stringify(status).includes(dir));
  assert.deepEqual(await post('system/check', {}), { main: true, stock: true });
  assert.deepEqual(snapshot(), before);
  for (const route of ['system/status', 'search']) {
    const blocked = await fetch(base + route, { headers: { Origin: 'chrome-extension://fixture' } });
    assert.equal(blocked.status, 401);
  }
});
