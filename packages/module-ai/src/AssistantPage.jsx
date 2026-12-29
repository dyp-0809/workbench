import { useEffect, useState } from 'react';
import { Button } from '@appica/ui-react/button';
import { Textarea } from '@appica/ui-react/textarea';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@appica/ui-react/select';
import { api, copyToClipboard, SectionCard } from '@personal-workbench/core';

export default function AssistantPage({ modes, draft, update, navigate }) {
  const [status, setStatus] = useState(null);
  const [sources, setSources] = useState([]);
  const [notice, setNotice] = useState('');
  const busy = Boolean(draft.busy);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    let active = true;
    api('/assistant/status').then(info => { if (active) setStatus(info); })
      .catch(() => { if (active) setStatus({ configured: false }); });
    return () => { active = false; };
  }, []);

  async function list(kind) {
    setLoading(true);
    setSources([]);
    setNotice('');
    try {
      const entries = kind === 'tasks'
        ? (await api('/tasks?status=open')).tasks.map(task => ({ id: task.id, title: task.title, text: task.title }))
        : (await api('/prompts?status=active')).prompts.map(p => ({ id: p.id, title: p.title, text: p.content }));
      setSources(entries);
      if (!entries.length) setNotice('当前没有可插入的内容。');
    } catch { setNotice('读取失败，请稍后重试。'); }
    finally { setLoading(false); }
  }
  function insert(id) {
    const source = sources.find(item => item.id === id);
    if (!source) return;
    const text = [draft.text, source.text].filter(Boolean).join('\n');
    if (text.length > 12000) { setNotice('插入后超过字数限制，请先精简内容。'); return; }
    update({ ...draft, text });
    setSources([]);
    setNotice('');
  }
  async function send() {
    if (busy || !status?.configured) return;
    update(current => ({ ...current, busy: true }));
    setNotice('');
    try {
      const result = await api('/assistant/generate', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Workbench-Action': 'generate' },
        body: JSON.stringify({ mode: draft.mode, text: draft.text, origin: status.origin, model: status.model })
      });
      update(current => ({ ...current, result: result.text }));
    } catch (error) { setNotice(error.message); }
    finally { update(current => ({ ...current, busy: false })); }
  }
  return <div className="grid gap-5 pb-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 break-words">
        <h2 className="m-0 text-lg font-medium">{status?.configured ? status.model : status ? '尚未连接可用模型' : '正在读取配置…'}</h2>
        <p className="m-0 text-sm text-foreground-muted">{status?.configured ? status.origin : '支持 HTTPS 模型服务和本机 HTTP 服务'}</p>
      </div>
      <Button variant="outline" onClick={() => navigate('settings', null, { section: 'model' })}>模型设置</Button>
    </div>
    <div className="grid items-start gap-4 xl:grid-cols-2">
      <SectionCard title="输入材料">
        <div className="grid gap-4">
          <div className="flex flex-wrap gap-2">
            {Object.entries(modes).map(([key, label]) => <Button key={key} size="sm" disabled={busy}
              variant={key === draft.mode ? 'soft' : 'outline'} aria-pressed={key === draft.mode}
              onClick={() => update({ ...draft, mode: key })}>{label}</Button>)}
          </div>
          <Textarea rows={9} aria-label="AI 输入" value={draft.text} disabled={busy} maxLength={12000}
            placeholder="输入文字，或从下方选择一条提示词、待办标题。" onChange={e => update({ ...draft, text: e.target.value })} />
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled={busy || loading} onClick={() => list('prompts')}>插入提示词</Button>
            <Button size="sm" variant="outline" disabled={busy || loading} onClick={() => list('tasks')}>插入待办标题</Button>
            <span className="ms-auto text-xs text-foreground-muted">{draft.text.length} / 12000</span>
          </div>
          {sources.length > 0 && <Select items={Object.fromEntries(sources.map(s => [s.id, s.title]))} disabled={busy} onValueChange={insert}>
            <SelectTrigger aria-label="选择本地材料"><SelectValue placeholder="选择要插入的内容" /></SelectTrigger>
            <SelectContent>{sources.map(s => <SelectItem key={s.id} value={s.id}>{s.title}</SelectItem>)}</SelectContent>
          </Select>}
          <p className="m-0 text-sm text-foreground-muted">点击发送后，输入框内容与所选操作指令会发给上方模型服务。请先移除敏感信息。草稿与结果仅保留在当前标签页内，刷新后清空。</p>
          <div className="flex items-center justify-between gap-2">
            <Button variant="ghost" disabled={busy || loading} onClick={() => { update({ ...draft, text: '', result: '' }); setNotice(''); setSources([]); }}>清空</Button>
            <Button disabled={busy || !status?.configured || !draft.text.trim()} onClick={send}>{busy ? '生成中…' : '发送给模型'}</Button>
          </div>
          <div role="status" className="text-sm">{notice}</div>
        </div>
      </SectionCard>
      <SectionCard title="最近生成结果">
        {draft.result ? <>
          <div className="whitespace-pre-wrap break-words text-sm leading-relaxed">{draft.result}</div>
          <div className="mt-5 flex flex-wrap gap-2">
            <Button variant="outline" onClick={async () => setNotice(await copyToClipboard(draft.result) ? '已复制结果' : '复制失败')}>复制结果</Button>
            <Button disabled={busy} onClick={() => navigate('tasks', null, { create: true, draft: draft.result })}>转为待办草稿</Button>
          </div>
        </> : <p className="text-sm text-foreground-muted">生成后可复制或转为待办草稿。保存前请核对内容。</p>}
      </SectionCard>
    </div>
  </div>;
}
