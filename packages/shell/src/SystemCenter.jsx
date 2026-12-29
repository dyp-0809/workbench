import { useEffect, useRef, useState } from 'react';
import { Button } from '@appica/ui-react/button';
import { Badge } from '@appica/ui-react/badge';
import { api, DescriptionList, formatBytes, SectionCard } from '@personal-workbench/core';

const when = time => time ? new Date(time).toLocaleString('zh-CN', { hour12: false }) : '暂无记录';
const kinds = { auto: '自动', manual: '手动', migration: '迁移', deploy: '部署前' };

export default function SystemCenter({ onBackup, onSchedules }) {
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [checks, setChecks] = useState(null);
  const sequence = useRef(0);
  async function refresh(check = false) {
    const id = ++sequence.current;
    setBusy(true);
    setError('');
    setChecks(null);
    try {
      const result = await api('/system/status');
      if (id !== sequence.current) return;
      setInfo(result);
      if (check) {
        const verification = await api('/system/check', { method: 'POST', body: '{}' });
        if (id === sequence.current) setChecks(verification);
      }
    } catch {
      if (id === sequence.current) setError('无法完成检查，请确认本地服务状态。');
    } finally {
      if (id === sequence.current) setBusy(false);
    }
  }
  useEffect(() => { refresh(); return () => { sequence.current++; }; }, []);
  const backup = info?.backup;
  const recent = backup?.automatic && info.checkedAt - backup.automatic < 36 * 3600000;
  return <div className="system-center grid gap-5 pb-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="m-0 text-lg font-medium">系统管理</h2>
        <div className="text-sm text-foreground-muted" role="status">{busy ? '正在检查…' : error || '更新于 ' + when(info?.checkedAt)}</div>
      </div>
      <Button variant="outline" disabled={busy} onClick={() => refresh()}>刷新状态</Button>
    </div>
    {info && <div className="grid gap-4 xl:grid-cols-2">
      <SectionCard title="本地服务">
        <DescriptionList items={[
          ['连接', <Badge key="state" variant={error ? 'outline' : 'success'}>{error ? '请重新检查' : '已连接'}</Badge>],
          ['持续运行', Math.floor(info.uptime / 3600) + ' 小时 ' + Math.floor(info.uptime / 60) % 60 + ' 分钟'],
          ['工作台版本', 'v' + info.version], ['本地 Git 版本', info.commit || '不可用'],
          ['运行环境', 'Node ' + info.node + ' · SQLite ' + info.sqlite]
        ]} />
      </SectionCard>
      <SectionCard title="整库加密备份">
        <DescriptionList items={[
          ['任务注册', backup.registered == null ? '不可用' : backup.registered ? '已注册 · 登录时及每日 03:00' : '未检测到'],
          ['最近自动备份', when(backup.automatic)],
          ['最新文件', backup.last ? kinds[backup.last.kind] + ' · ' + when(backup.last.time) : '暂无'],
          ['本机留存', backup.count + ' 份']
        ]} />
        {!recent && <p role="alert" className="text-sm">最近 36 小时未发现自动备份，请检查备份任务。</p>}
        <Button className="mt-3" variant="outline" onClick={onBackup}>网页备份与恢复（不含凭证）</Button>
      </SectionCard>
      <SectionCard title="数据库">
        <DescriptionList items={info.databases.map((db, i) => [i ? '股票库' : '主库', formatBytes(db.bytes) + ' · ' + db.tables + ' 张表'])} />
        <Button variant="outline" className="mt-3" disabled={busy} onClick={() => refresh(true)}>只读检查数据库</Button>
        {checks && <p role="status">{checks.main && checks.stock ? '两份数据库快速检查通过' : '快速检查异常，请保留备份并排查'}</p>}
      </SectionCard>
      <SectionCard title="定时任务">
        <p className="mt-0 text-sm">服务运行期间，每分钟检查内容排期和到期提醒。</p>
        {info.schedules.length ? [...new Set(info.schedules.map(s => s.time + ' · ' + s.timeZone))].map(slot => {
          const days = info.schedules.filter(s => s.time + ' · ' + s.timeZone === slot);
          return <p className="text-sm" key={slot}>{days.length === 7 ? '每天' : days.map(s => '周' + '日一二三四五六'[s.weekday]).join('、')} · {slot}</p>;
        }) : <p className="text-sm text-foreground-muted">暂无启用的内容排期</p>}
        <Button variant="outline" onClick={onSchedules}>管理排期与推送</Button>
      </SectionCard>
      <SectionCard title="运行日志" className="xl:col-span-2">
        <p className="mt-0 text-sm text-foreground-muted">本次启动最近 12 条事件。仅展示状态，不显示业务内容及原始错误。</p>
        {info.events.map((event, index) => <div key={index} className="flex gap-4 py-1 text-sm">
          <time className="tabular-nums text-foreground-muted">{when(event.time)}</time>
          <span>{event.label}</span>
        </div>)}
        {!info.events.length && <p>暂无事件</p>}
        <details className="mt-4 text-sm"><summary className="cursor-pointer">日志文件与修改时间</summary>
          {info.logs.map(log => <div key={log.name} className="flex flex-wrap justify-between gap-2 py-2">
            <span>{log.name}</span><span>{formatBytes(log.size)} · {when(log.modified)}</span>
          </div>)}
        </details>
      </SectionCard>
    </div>}
  </div>;
}
