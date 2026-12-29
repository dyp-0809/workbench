export const themes = [
  { id: 'qinglan', label: '青岚', night: '暮青' },
  { id: 'mountain', label: '远山', night: '夜山' }
];
export const groups = [
  ['theme', '主题', themes],
  ['mode', '明暗', [{ id: 'light', label: '浅色' }, { id: 'dark', label: '深色' }]],
  ['layout', '导航布局', [{ id: 'side', label: '标准侧栏' }, { id: 'rail', label: '图标侧栏' }]],
  ['density', '内容间距', [{ id: 'normal', label: '舒展' }, { id: 'tight', label: '紧凑' }]]
];
export function normalize(input) {
  return Object.fromEntries(groups.map(([key, , options]) => [
    key, options.find(option => option.id === input?.[key])?.id ?? options[0].id
  ]));
}
const key = 'workbench.appearance.v1';
const modeKey = 'x-assistant-theme';
export function readAppearance() {
  let mode, saved;
  try {
    mode = window.localStorage.getItem(modeKey);
    saved = JSON.parse(window.localStorage.getItem(key));
  } catch { /* Invalid or unavailable storage. */ }
  return normalize({ ...saved, mode: mode ?? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') });
}
export function persist({ mode, ...appearance }) {
  try {
    window.localStorage.setItem(key, JSON.stringify(appearance));
    window.localStorage.setItem(modeKey, mode);
    return true;
  } catch { return false; }
}
