import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Badge } from '@appica/ui-react/badge';
import { Button } from '@appica/ui-react/button';
import { Card } from '@appica/ui-react/card';
import { Input } from '@appica/ui-react/input';
import { Dialog, DialogTrigger, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogBody, DialogFooter, DialogClose } from '@appica/ui-react/dialog';
import { api, Empty, SectionCard } from '@personal-workbench/core';
import { createResearchView, researchKey, researchPresentation, safeResearchUrl } from './stockResearchView.js';

const STANCE = { bullish: '偏多', neutral: '中性', bearish: '偏空', insufficient: '证据不足' };
const VARIANT = { bullish: 'success', neutral: 'secondary', bearish: 'error', insufficient: 'warning' };
const SOURCES = { news: '公司新闻', filings: 'SEC 披露', quote: '报价快照', valuation: '估值快照', calendar: '事件日历' };
const STATUS = { ok: '可用', partial: '部分可用', empty: '暂无材料', unavailable: '不可用', error: '失败' };
const LEVEL = { summary: '新闻摘要 · 未读取全文', excerpt: '披露片段 · 非完整文件', snapshot: '公开数据快照', schedule: '事件安排 · 可能变更' };
const GAP = { SOURCE_UNAVAILABLE: '来源未完整可用', SOURCE_LIMITED: '来源覆盖受限', SUMMARY_NOT_FULL_TEXT: '新闻仅含摘要，不代表已读全文', EXCERPT_NOT_FULL_FILING: '披露仅含受限片段，不代表完整财报', STALE_SOURCE: '含超出模板时效的材料', PUBLICATION_TIME_UNKNOWN: '材料发布时间未确认', EVENT_TIME_UNKNOWN: '事件日期未确认', NO_CURRENT_CORE_EVIDENCE: '缺少当前可支撑核心判断的证据', NEXT_TRADING_DAY_UNVERIFIED: '下一交易日未核实，不推算为明天', NO_SUPPORTING_EVIDENCE: '暂无支持证据', NO_OPPOSING_EVIDENCE: '暂无反向证据' };
const time = value => value && Number.isFinite(Date.parse(value)) ? `${new Date(value).toISOString().replace('T', ' ').replace('.000Z', ' UTC')}` : '未确认';

function SourceLink({ value, children }) {
  const href = safeResearchUrl(value);
  return href ? <a href={href} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring">{children}</a> : <span className="text-foreground-muted">来源地址不可用</span>;
}
function Claim({ claim, evidence }) {
  return <div className="grid gap-2 border-b border-border pb-3 last:border-b-0">
    <p className="whitespace-pre-wrap break-words text-sm leading-6">{claim.text}</p>
    <div className="flex flex-wrap gap-3 text-xs">{claim.sourceIds.map(id => { const i = evidence.findIndex(item => item.sourceId === id); const source = evidence[i]; return source ? <SourceLink key={id} value={source.originalUrl}>[{i + 1}] {source.title}</SourceLink> : <span key={id}>引用不可用</span>; })}</div>
  </div>;
}
function ClaimSection({ title, claims, evidence }) {
  return <section className="grid content-start gap-3"><h3 className="text-sm font-semibold text-foreground-intense">{title}</h3>{claims.length ? claims.map((claim, i) => <Claim key={i} claim={claim} evidence={evidence} />) : <p className="text-sm text-foreground-muted">暂无已收录证据，不用常识补齐。</p>}</section>;
}
function ResearchReport({ report, previous }) {
  const presentation = researchPresentation(report, previous);
  const evidence = report.evidence || [];
  return <article className="grid min-w-0 gap-5" aria-label="研判报告">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 className="text-lg font-semibold">{report.target.symbol}</h2><p className="mt-1 text-sm text-foreground-muted">未来数周 · {time(report.dataCutoff)} 截止</p></div>
      <Badge variant={VARIANT[report.stance]}>{STANCE[report.stance]}</Badge>
    </div>
    <p className="text-sm text-foreground-muted">仅通过结构校验，仍需人工复核；观点不是交易指令，不提供目标价、胜率或自动交易。</p>
    {presentation.stale && <p className="text-sm text-warning-emphasis" role="status">时效警告：截止时间已超过 24 小时或材料已过期；这是页面提示规则，不是交易日判断。请重新研究。</p>}
    <section className="grid gap-3"><h3 className="text-sm font-semibold">本期判断</h3>{report.conclusion ? <Claim claim={report.conclusion} evidence={evidence} /> : <p className="text-sm">证据不足，暂不形成方向判断；证据不足不等于中性。</p>}</section>
    <div className="grid grid-cols-2 gap-5 border-t border-border pt-5">
      <ClaimSection title="支持当前判断的依据" claims={report.supportingEvidence || []} evidence={evidence} />
      <ClaimSection title="反对当前判断的依据" claims={report.opposingEvidence || []} evidence={evidence} />
    </div>
    <div className="grid grid-cols-2 gap-5 border-t border-border pt-5">
      <ClaimSection title="什么会推翻这个判断？" claims={report.invalidationConditions || []} evidence={evidence} />
      <section className="grid content-start gap-3"><h3 className="text-sm font-semibold">下一次需要关注（页面内）</h3><p className="text-xs text-foreground-muted">下一交易日未核实，不将以下事件称作下一交易日提醒；不发送推送。</p>{report.nextEvents?.length ? report.nextEvents.map(event => <div key={event.sourceId} className="grid gap-1 text-sm"><SourceLink value={event.originalUrl}>{event.title}</SourceLink><p className="text-xs tabular-nums">{time(event.eventAt)} · 来源时区 {event.timeZone}</p><p className="break-words">{event.reason}</p></div>) : <p className="text-sm text-foreground-muted">暂无可靠事件；日期未确认时不猜测。</p>}</section>
    </div>
    <section className="grid gap-2 border-t border-border pt-5"><h3 className="text-sm font-semibold">与上一期相比</h3><p className="text-sm text-foreground-muted">{presentation.comparison}</p>{previous && <p className="text-xs text-foreground-muted">上一期截止：{time(previous.dataCutoff)}。快照不自动称为“昨日”。</p>}</section>
    <section className="grid gap-2"><h3 className="text-sm font-semibold">来源覆盖与信息缺口</h3><div className="flex flex-wrap gap-2">{Object.entries(report.sources || {}).map(([key, source]) => <Badge key={key} variant={source.status === 'ok' ? 'outline' : 'warning'}>{SOURCES[key] || key}：{STATUS[source.status] || '未知'}</Badge>)}</div><ul className="list-disc space-y-1 ps-5 text-xs leading-5 text-foreground-muted">{report.gaps?.map((gap, i) => <li key={i}>{gap.code === 'MODEL_GAP' ? gap.text : GAP[gap.code] || '未确认的信息缺口'}{gap.source ? ` · ${SOURCES[gap.source] || gap.source}` : ''}</li>)}</ul></section>
    <details className="min-w-0 border-t border-border pt-4"><summary className="cursor-pointer text-sm font-semibold focus-visible:outline-2 focus-visible:outline-ring">证据目录与生成版本（{evidence.length} 条）</summary><p className="mt-3 break-words text-xs leading-5 text-foreground-muted">生成：{time(report.generatedAt)} · 模板 {report.templateVersion} · 模型 {report.model || '未调用模型'} · 校验：仅结构 · 需人工复核</p><div className="mt-4 grid gap-4">{evidence.map((source, i) => <section key={source.sourceId} className="grid min-w-0 gap-2 border-t border-border pt-3 text-xs"><SourceLink value={source.originalUrl}>[{i + 1}] {source.title}</SourceLink><p>{LEVEL[source.contentLevel] || '未知内容层级'}</p><p className="tabular-nums text-foreground-muted">发布：{time(source.publishedAt)} · 数据：{time(source.dataAsOf)} · 抓取：{time(source.fetchedAt)}</p>{source.form && <p>{source.form} · 报告期 {source.reportDate || '未确认'} · 披露精度 {source.publicationPrecision === 'date-conservative' ? '按日期保守处理' : '时间点'}</p>}<p className="whitespace-pre-wrap break-words leading-5">{source.content}</p><p className="break-all text-foreground-muted">{source.sourceId}</p></section>)}</div></details>
  </article>;
}

export function StockResearchPage({ positions = [] }) {
  const view = useMemo(() => createResearchView(api), []);
  const state = useSyncExternalStore(view.subscribe, view.getSnapshot);
  const [query, setQuery] = useState('');
  const [confirmTarget, setConfirmTarget] = useState(null);
  useEffect(() => { view.refresh(); }, [view]);
  const selected = state.index?.targets.find(item => researchKey(item.target) === state.selected);
  const target = selected?.target;
  useEffect(() => { if (target) view.load(target); }, [view, state.selected]);
  const entry = state.entries[state.selected] || {};
  const report = entry.report;
  const history = entry.history;
  const reportIndex = history?.reports.findIndex(item => item.id === report?.id) ?? -1;
  const previous = reportIndex >= 0 ? history.reports[reportIndex + 1] : null;
  const busy = Boolean(state.pending[state.selected] || selected?.latestRun?.status === 'running');
  const enabled = Boolean(state.index?.enabled && state.index.ready && state.index.configured);
  const localPositions = positions.filter(item => target && item.market === target.market && item.symbol === target.symbol && item.assetType === target.assetType && item.quantity > 0);
  const latestRun = entry.run || selected?.latestRun;
  return <div className="grid min-w-0 gap-4 pb-6" aria-label="持仓研判工作区">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-sm text-foreground-muted">美股已持仓股票 · 未来数周</p><p className="mt-1 text-sm text-foreground-muted">先核对依据，再独立判断仓位。只手动生成单个标的，不自动调度。</p></div><Button variant="outline" disabled={state.loading} focusableWhenDisabled onClick={() => { if (!state.loading) { view.refresh(); if (target) view.load(target); } }}>{state.loading ? '读取中…' : '刷新已保存报告'}</Button></div>
    {state.index && !enabled && <p className="rounded-md border border-border bg-background-muted p-3 text-sm">研究生成未启用或尚未就绪。可阅读已保存快照；真实数据源、模型费用与迁移须另行授权。</p>}
    {state.error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm text-error-emphasis"><p>{state.error}</p><Button variant="outline" disabled={state.loading} focusableWhenDisabled onClick={() => view.refresh()}>重试读取持仓</Button></div>}
    {state.loading && !state.index && <p role="status">正在读取持仓与已保存报告…</p>}
    {state.index?.targets.length === 0 && <SectionCard title="暂无可研究的持仓" titleAs="h2"><Empty description="仅覆盖已持仓美股股票；A 股、港股、加密货币不在本轮范围。" /></SectionCard>}
    {Boolean(state.index?.targets.length) && <div className="grid min-w-0 grid-cols-[minmax(12rem,1fr)_minmax(0,3fr)] items-start gap-4">
      <Card contentProps={{ className: 'gap-3 p-3' }}><h2 className="text-sm font-semibold">我的持仓</h2><Input aria-label="筛选持仓代码" placeholder="筛选代码…" value={query} onChange={event => setQuery(event.target.value)} /><nav aria-label="研究标的" className="grid gap-2">{state.index.targets.filter(item => item.target.symbol.toLowerCase().includes(query.toLowerCase())).map(item => { const key = researchKey(item.target); const run = state.entries[key]?.run || item.latestRun; return <Button key={key} className="h-auto min-w-0 justify-start whitespace-normal px-3 py-3 text-start" variant={key === state.selected ? 'soft' : 'ghost'} aria-pressed={key === state.selected} onClick={() => view.select(item.target)}><span className="grid min-w-0 gap-1"><strong>{item.target.symbol}</strong><span className="text-xs text-foreground-muted">{state.pending[key] || run?.status === 'running' ? '生成中…' : run?.status === 'failed' ? '最近生成失败' : item.latestReport ? STANCE[item.latestReport.stance] : '尚无报告'}</span></span></Button>; })}{!state.index.targets.some(item => item.target.symbol.toLowerCase().includes(query.toLowerCase())) && <p className="text-sm text-foreground-muted">无匹配标的；当前详情保留。</p>}</nav><p className="text-xs leading-5 text-foreground-muted">同代码合并研究。缺少证据不等于中性；单标的失败不影响其他报告。</p></Card>
      {target && <Card contentProps={{ className: 'gap-4 p-5' }}>
        <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-base font-semibold">{target.symbol} · 持仓研判</h2><Dialog open={Boolean(confirmTarget)} onOpenChange={open => { if (!open) setConfirmTarget(null); }}><DialogTrigger render={<Button disabled={!enabled || busy} focusableWhenDisabled onClick={() => { if (enabled && !busy) setConfirmTarget({ ...target }); }}>{busy ? '生成中…' : latestRun?.status === 'failed' || entry.generationError ? '重试生成' : '生成单标的研判'}</Button>} /><DialogContent><DialogHeader><DialogTitle>确认生成 {confirmTarget?.symbol} 研判？</DialogTitle><DialogDescription>单标的、未来数周。只发送代码、公开材料及研究周期，不发送持仓数量、成本、账户金额或备注。</DialogDescription></DialogHeader><DialogBody><p className="text-sm leading-6">确认后才调用已配置的采集与模型，可能产生请求和模型费用；未配置或未授权时不可用。只记录供应商返回的实际 usage，不估造金额。报告仅结构校验，需人工复核，不自动交易或推送。</p></DialogBody><DialogFooter><DialogClose render={<Button variant="outline">取消</Button>} /><Button onClick={() => { const chosen = confirmTarget; setConfirmTarget(null); if (chosen) view.generate(chosen); }}>确认生成</Button></DialogFooter></DialogContent></Dialog></div>
        {busy && <p role="status" className="text-sm text-foreground-muted">正在生成；不重复提交。已有快照仍可阅读。若是其他窗口运行，请手动刷新已保存报告查看状态。</p>}
        {(entry.generationError || latestRun?.status === 'failed') && <p role="status" className="text-sm text-error-emphasis">{entry.generationError || '最近一次生成失败，已有成功快照保留。可手动重试生成。'}{latestRun?.errorCode ? `（${latestRun.errorCode}）` : ''}</p>}
        {entry.loadError && <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-error-emphasis"><p>{entry.loadError}</p><Button variant="outline" onClick={() => view.load(target)}>重试读取报告</Button></div>}
        {entry.loading && <p role="status" className="text-sm text-foreground-muted">读取报告中，已有快照仍保留…</p>}
        <section className="rounded-md bg-background-muted p-3 text-xs leading-5"><h3 className="font-semibold">你的本地仓位另行看待</h3>{localPositions.length ? localPositions.map(item => <p key={item.id}>{item.name || item.symbol} · 数量 {item.quantity} · 目标仓位 {item.targetPercent == null ? '未设定' : `${item.targetPercent}%`}</p>) : <p>当前未提供本地仓位明细；不推算账户仓位或用零替代。</p>}<p className="text-foreground-muted">本地会话快照，不传模型；未读取完整账户资产，不计算当前仓位百分比或偏差。</p></section>
        {report ? <ResearchReport report={report} previous={previous} /> : !entry.loading && !entry.loadError && <Empty description="尚无报告。确认生成后才采集材料；证据不足时不强行给出方向。" />}
        <details key={state.selected} className="min-w-0 border-t border-border pt-3"><summary className="cursor-pointer text-sm font-semibold focus-visible:outline-2 focus-visible:outline-ring">历史快照与运行记录（最近 50 条）</summary><div className="mt-3 grid gap-2">{history?.reports.length ? history.reports.map(item => <Button key={item.id} className="h-auto justify-start whitespace-normal py-2 text-start text-xs" variant={item.id === report?.id ? 'soft' : 'ghost'} aria-pressed={item.id === report?.id} onClick={() => view.openReport(target, item.id)}>{time(item.dataCutoff)} · {STANCE[item.stance]} · {item.templateVersion}</Button>) : <p className="text-xs text-foreground-muted">暂无历史快照。</p>}{history?.runs.map(run => <p key={run.id} className="break-words text-xs text-foreground-muted">{time(run.startedAt)} · {{ running: '运行中', succeeded: '已完成', failed: '失败' }[run.status] || '未知'}{run.errorCode ? ` · ${run.errorCode}` : ''}{run.usage ? ` · usage ${JSON.stringify(run.usage)}` : ' · 无供应商 usage'}</p>)}</div></details>
      </Card>}
    </div>}
  </div>;
}
