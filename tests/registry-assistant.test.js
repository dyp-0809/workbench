const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createContentHub } = require('../local-hub/src/content-hub');
const { writeModelSettings } = require('../local-hub/src/model-settings');
const { createAssistant } = require('../local-hub/src/modules/assistant');

test('registry resolves all routes and refuses collisions and missing loaders', async () => {
  const { registry, createRegistry, pageFromPath, PAGE_PATHS } = await import('../packages/shell/src/moduleRegistry.js');
  assert.equal(registry.pages.size, 25);
  for (const [page, route] of Object.entries(PAGE_PATHS)) assert.equal(pageFromPath(route), page);
  assert.equal(pageFromPath('/stock/stats'), 'stock-positions');
  assert.equal(pageFromPath('/missing'), 'dashboard-v2');
  const item = { key: 'new', path: '/new', label: 'New', load() {} };
  const group = { id: 'new', items: [item] };
  assert.equal(createRegistry([group]).routes.get('/new'), 'new');
  assert.throws(() => createRegistry([group, group]));
  for (const overrides of [{ key: 'second' }, { path: '/other' }, { load: null, key: 'x', path: '/x' }]) {
    assert.throws(() => createRegistry([{ ...group, items: [item, { ...item, ...overrides }] }]));
  }
});

test('preferences preserve custom menu data and reserve home and settings', async () => {
  const { normalizePreferences, visibleGroups } = await import('../packages/shell/src/preferences.js');
  const { defaultNavigationGroups } = await import('../packages/shell/src/moduleRegistry.js');
  const groups = structuredClone(defaultNavigationGroups);
  groups[0].items[1].label = '个性待办';
  const next = normalizePreferences({ hidden: ['settings', 'dashboard-v2', 'kindle', 'missing'],
    pinned: ['tasks', 'kindle', 'tasks'], start: 'kindle', mode: 'invalid' });
  assert.deepEqual(next.hidden, ['kindle']);
  assert.equal(next.start, 'dashboard-v2');
  assert.equal(next.mode, 'summarize');
  const visible = visibleGroups(groups, next).flatMap(group => group.items);
  assert.equal(visible[0].label, '个性待办');
  assert.equal(new Set(visible.map(item => item.key)).size, 24);
  assert.equal(visible.length, 24);
  assert.deepEqual(visibleGroups(groups, normalizePreferences()), groups);
});

test('assistant uses stored connection, sends only submitted text, never persists drafts or raw provider errors', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-assistant-'));
  const calls = [];
  const hub = createContentHub({
    dataDirectory: dir, modelSettings: { set: writeModelSettings },
    assistantTransport: async (url, options) => {
      calls.push({ url, options });
      if (calls.length > 1) throw Error('private-provider-message');
      return Response.json({ choices: [{ message: { content: '示例答复' } }] });
    }
  });
  t.after(async () => { await hub.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + (await hub.listen(0)).port + '/v1/';
  const send = (route, input, method = 'POST', headers = {}) => fetch(base + route, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(input)
  });
  const status = async () => (await fetch(base + 'assistant/status')).json();
  assert.deepEqual(await status(), { configured: false });
  const settings = { model: 'fixture-model', endpoint: 'https://model.example/v1/chat/completions', apiKey: 'fixture-only-value' };
  assert.ok((await send('model-settings', settings, 'PUT')).ok);
  const info = await status();
  assert.deepEqual(info, { configured: true, model: settings.model, origin: 'https://model.example' });
  const data = { ...info, mode: 'plan', text: 'only this', endpoint: 'https://other.example', tasks: ['unselected'] };
  const route = 'assistant/generate';
  const headers = { 'X-Workbench-Action': 'generate' };
  const generate = body => send(route, body, 'POST', headers);
  assert.equal((await send(route, data)).status, 403);
  for (const override of [{ text: '' }, { mode: 'other' }, { model: 'new' }, { text: 'a'.repeat(12001) }]) {
    assert.equal((await generate({ ...data, ...override })).status, 400);
  }
  assert.equal(calls.length, 0);
  const file = path.join(dir, 'workbench.sqlite');
  const before = fs.readFileSync(file);
  assert.deepEqual(await (await generate(data)).json(), { text: '示例答复' });
  const { url, options } = calls[0];
  assert.equal(url, settings.endpoint);
  assert.equal(options.redirect, 'error');
  assert.equal(JSON.parse(options.body).messages[1].content, data.text);
  assert.ok(!options.body.includes('unselected') && !options.body.includes(settings.apiKey));
  const failed = await generate(data);
  assert.equal(failed.status, 400);
  assert.ok(!(await failed.text()).includes('private-provider-message'));
  assert.deepEqual(fs.readFileSync(file), before);
});

test('assistant rejects remote cleartext and credentials embedded in URLs', async () => {
  for (const endpoint of ['http://remote.example', 'https://user:pass@model.example', 'https://model.example/?key=value']) {
    const store = { get: () => JSON.stringify({ endpoint, apiKey: 'fixture' }) };
    assert.deepEqual(await createAssistant(store).status(), { configured: false });
  }
});
