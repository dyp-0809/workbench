import { useState } from 'react';
import { Button } from '@appica/ui-react/button';
import { Input } from '@appica/ui-react/input';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@appica/ui-react/select';
import { Switch } from '@appica/ui-react/switch';
import { SectionCard } from '@personal-workbench/core';
import { modes, normalizePreferences, preferenceKey } from './preferences.js';

function Choice({ label, options, value, change }) {
  return <div className="grid gap-2">
    <span className="text-sm font-medium">{label}</span>
    <Select items={options} value={value} onValueChange={change}>
      <SelectTrigger aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent>{Object.entries(options).map(([key, text]) =>
        <SelectItem key={key} value={key}>{text}</SelectItem>)}</SelectContent>
    </Select>
  </div>;
}

export default function PreferencesPage({ groups, preferences, apply }) {
  const [draft, setDraft] = useState(preferences);
  const [notice, setNotice] = useState('');
  const items = groups.flatMap(group => group.items);
  const starts = Object.fromEntries(items.filter(item => !draft.hidden.includes(item.key)).map(item => [item.key, item.label]));
  function change(values) {
    setDraft(current => ({ ...current, ...values }));
    setNotice('有未保存的修改');
  }
  function toggle(key, list) {
    const next = draft[list].includes(key) ? draft[list].filter(id => id !== key) : [...draft[list], key];
    change({ ...normalizePreferences({ ...draft, [list]: next }), name: draft.name });
  }
  function save() {
    const next = normalizePreferences(draft);
    try { localStorage.setItem(preferenceKey, JSON.stringify(next)); }
    catch { setNotice('浏览器未允许保存，请检查存储设置。'); return; }
    setDraft(next);
    apply(next);
    setNotice('已保存至当前浏览器');
  }
  return <div className="grid gap-4 pb-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="m-0 text-lg font-medium">个性化</h2>
        <span role="status" className="text-sm text-foreground-muted">{notice || '仅保存在当前浏览器，不改动原菜单排序。'}</span>
      </div>
      <div className="flex gap-2">
        <Button variant="outline" onClick={() => change(normalizePreferences())}>恢复默认</Button>
        <Button onClick={save}>保存偏好</Button>
      </div>
    </div>
    <SectionCard title="使用偏好">
      <div className="grid gap-4 xl:grid-cols-3">
        <label className="grid gap-2 text-sm font-medium">首页称呼
          <Input aria-label="首页称呼" value={draft.name} maxLength={20} placeholder="留空使用默认问候" onChange={e => change({ name: e.target.value })} />
        </label>
        <Choice label="启动页面" options={starts} value={draft.start} change={start => change({ start })} />
        <Choice label="AI 默认操作" options={modes} value={draft.mode} change={mode => change({ mode })} />
      </div>
      <p className="mb-0 text-sm text-foreground-muted">从根地址进入时打开启动页，直接访问其他页面不受影响。</p>
    </SectionCard>
    <SectionCard title={'侧栏入口 · 已置顶 ' + draft.pinned.length + ' / 5'}>
      <p className="mt-0 text-sm text-foreground-muted">按选择顺序置顶。隐藏仅影响侧栏，页面仍可搜索，定时任务不变。隐藏启动页会将启动页重置为首页。</p>
      {groups.map(group => <div key={group.id}>
        {group.label && <h3 className="mb-1 mt-4 text-sm text-foreground-muted">{group.label}</h3>}
        {group.items.filter(item => !['dashboard-v2', 'settings'].includes(item.key)).map(({ key, label }) => {
          const pinned = draft.pinned.includes(key);
          const hidden = draft.hidden.includes(key);
          return <div key={key} className="flex items-center gap-4 border-b border-border py-2">
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <Button size="sm" variant={pinned ? 'soft' : 'ghost'} aria-label={label + '置顶'} aria-pressed={pinned}
              disabled={hidden || (!pinned && draft.pinned.length >= 5)} onClick={() => toggle(key, 'pinned')}>
              {pinned ? '取消置顶' : '置顶'}
            </Button>
            <Switch aria-label={'显示' + label} checked={!hidden} onCheckedChange={() => toggle(key, 'hidden')} />
          </div>;
        })}
      </div>)}
    </SectionCard>
  </div>;
}
