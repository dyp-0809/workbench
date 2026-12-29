import { registry } from './moduleRegistry.js';

export const preferenceKey = 'workbench.preferences.v1';
export const modes = { summarize: '提炼摘要', plan: '拆解行动', rewrite: '润色表达', ask: '自由提问' };
const home = 'dashboard-v2';
const optional = key => registry.pages.has(key) && ![home, 'settings'].includes(key);

export function normalizePreferences(input) {
  const valid = list => [...new Set(Array.isArray(list) ? list.filter(optional) : [])];
  const hidden = valid(input?.hidden);
  const visible = key => !hidden.includes(key);
  return {
    name: typeof input?.name === 'string' ? input.name.trim().slice(0, 20) : '',
    start: registry.pages.has(input?.start) && visible(input.start) ? input.start : home,
    mode: typeof input?.mode === 'string' && Object.hasOwn(modes, input.mode) ? input.mode : 'summarize',
    pinned: valid(input?.pinned).filter(visible).slice(0, 5),
    hidden
  };
}

export function readPreferences() {
  try { return normalizePreferences(JSON.parse(localStorage.getItem(preferenceKey))); }
  catch { return normalizePreferences(); }
}

export function visibleGroups(groups, preferences) {
  const items = new Map(groups.flatMap(group => group.items.map(item => [item.key, item])));
  const pinned = preferences.pinned.map(key => items.get(key)).filter(Boolean);
  const excluded = new Set([...preferences.pinned, ...preferences.hidden]);
  return [
    ...pinned.map(item => ({ id: 'pin-' + item.key, items: [item] })),
    ...groups.map(group => ({ ...group, items: group.items.filter(item => !excluded.has(item.key)) }))
      .filter(group => group.items.length)
  ];
}
