const test = require('node:test');
const assert = require('node:assert/strict');

test('appearance validates independent axes and falls back per field', async () => {
  const { normalize, groups } = await import('../packages/shell/src/appearance/registry.js');
  const defaults = { theme: 'qinglan', mode: 'light', layout: 'side', density: 'normal' };
  assert.deepEqual(normalize(null), defaults);
  assert.deepEqual(normalize({ theme: 'missing', mode: 'dark', layout: 'rail', density: [], extra: 1 }),
    { ...defaults, mode: 'dark', layout: 'rail' });
  for (const [key, , options] of groups) {
    assert.equal(new Set(options.map(option => option.id)).size, options.length);
    for (const { id } of options) assert.equal(normalize({ [key]: id })[key], id);
  }
});

test('appearance preserves legacy mode and personal settings even after invalid JSON', async t => {
  const { readAppearance, persist } = await import('../packages/shell/src/appearance/registry.js');
  const storage = new Map([['workbench.preferences.v1', 'unchanged'], ['x-assistant-theme', 'dark'], ['workbench.appearance.v1', '{']]);
  global.window = { localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) }, matchMedia: () => ({ matches: false }) };
  t.after(() => { delete global.window; });
  assert.equal(readAppearance().mode, 'dark');
  const next = { theme: 'mountain', layout: 'rail', density: 'tight', mode: 'light' };
  assert.equal(persist(next), true);
  assert.deepEqual(readAppearance(), next);
  assert.equal(storage.get('workbench.preferences.v1'), 'unchanged');
  assert.equal(storage.get('x-assistant-theme'), 'light');
  window.localStorage = null;
  assert.equal(persist(next), false);
  assert.equal(readAppearance().theme, 'qinglan');
});

test('dashboard displays the cursor week across year boundaries with sparse events', async () => {
  const { calendarWeek } = await import('../packages/shell/src/dashboardViewModel.js');
  const days = [{ date: '2026-12-15' }, { date: '2026-12-29', hasEvents: true }];
  const week = calendarWeek(days, new Date('2026-12-29T04:00:00Z'));
  assert.equal(week[0].date, '2026-12-28');
  assert.equal(week[1].hasEvents, true);
  assert.equal(week[6].date, '2027-01-03');
  assert.equal(calendarWeek(days, '2027-01-05')[0].date, '2027-01-04');
});
