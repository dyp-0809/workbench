import { useEffect, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogBody, DialogFooter } from '@appica/ui-react/dialog';
import { Input } from '@appica/ui-react/input';
import { Button } from '@appica/ui-react/button';
import { api } from '@personal-workbench/core';

const actions = [
  { title: '新增待办', page: 'tasks', create: true },
  { title: '新增到期提醒', page: 'expiring', create: true },
  { title: '新建提示词', page: 'ai-prompts', create: true },
  { title: '新增编程记录', page: 'programming-records', create: true },
  { title: '新增待开仓股票', page: 'stock-entry-plans', create: true },
  { title: '打开 AI 助手', page: 'ai-assistant' },
  { title: '个性化', page: 'settings', section: 'preferences' },
  { title: '系统管理', page: 'settings', section: 'system' },
  { title: '网页备份与恢复', action: 'backup' },
  { title: '切换明暗主题', action: 'theme' }
].map(item => ({ ...item, label: '操作' }));

export default function CommandPalette({ pages, close, choose }) {
  const [text, setText] = useState('');
  const [hits, setHits] = useState([]);
  const [state, setState] = useState('');
  const [index, setIndex] = useState(0);
  const input = useRef(null);
  const active = useRef(null);
  const query = text.trim();
  const matches = [...actions, ...pages].filter(item =>
    (item.title + ' ' + (item.alias || '')).toLowerCase().includes(query.toLowerCase()));
  const rows = [...matches, ...hits];
  const current = Math.min(index, rows.length - 1);

  useEffect(() => {
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    if (!query) return;
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const data = await api('/search', { method: 'POST', body: JSON.stringify({ query }) });
        if (!stale) { setHits(data.results); setState(''); }
      } catch { if (!stale) setState('搜索失败，请检查本机服务'); }
    }, 160);
    return () => { stale = true; clearTimeout(timer); };
  }, [text]);
  useEffect(() => { active.current?.scrollIntoView({ block: 'nearest' }); }, [current, query]);
  function onKey(event) {
    if (event.nativeEvent.isComposing || !rows.length) return;
    if (event.key === 'Enter') { event.preventDefault(); choose(rows[current]); }
    if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      setIndex((current + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length);
    }
  }
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>全局搜索与快捷操作</DialogTitle>
        <DialogDescription>查找页面、待办、提醒、提示词、编程记录、股票和内容库。</DialogDescription>
      </DialogHeader>
      <DialogBody>
        <Input autoFocus ref={input} role="combobox" aria-label="全局搜索" aria-expanded="true"
          aria-controls="wb-results" aria-activedescendant={current >= 0 ? 'wb-row-' + current : undefined}
          maxLength={100} autoComplete="off" placeholder="输入名称、股票代码或操作…" value={text}
          onKeyDown={onKey} onChange={event => {
            setText(event.target.value); setIndex(0); setHits([]);
            setState(event.target.value.trim() ? '正在搜索…' : '');
          }} />
        <div id="wb-results" role="listbox" aria-label="搜索结果" className="mt-3 max-h-[44vh] overflow-y-auto">
          {rows.map((item, i) => <Button type="button" role="option" tabIndex={-1} aria-selected={current === i}
            ref={current === i ? active : null} id={'wb-row-' + i} key={i}
            className="flex w-full justify-between gap-3" variant={i === current ? 'soft' : 'ghost'}
            onClick={() => choose(item)}>
            <span className="min-w-0 truncate">{item.title}</span>
            <span className="shrink-0 text-xs text-foreground-muted">{item.status === 'completed' ? '已完成 · ' : item.status === 'archived' ? '已归档 · ' : ''}{item.label}</span>
          </Button>)}
        </div>
        <div role="status" className="text-sm text-foreground-muted">{state || (!rows.length ? '未找到匹配结果' : '')}</div>
      </DialogBody>
      <DialogFooter><span className="text-xs text-foreground-muted">每类记录最多 6 条　↑ ↓ 选择　Enter 打开　Esc 关闭</span></DialogFooter>
    </DialogContent>
  </Dialog>;
}
