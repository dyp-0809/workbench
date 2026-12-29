import { useEffect, useState } from 'react';
import { Button } from '@appica/ui-react/button';
import { Input } from '@appica/ui-react/input';
import { Textarea } from '@appica/ui-react/textarea';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@appica/ui-react/select';
import { DatePicker } from '@appica/ui-react/date-picker';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@appica/ui-react/table';
import { Field, FieldLabel } from '@appica/ui-react/field';
import { Badge } from '@appica/ui-react/badge';
import { AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogFooter, AlertDialogClose } from '@appica/ui-react/alert-dialog';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogBody, DialogFooter, DialogClose } from '@appica/ui-react/dialog';
import { Plus } from '@appica/icons-react';
import { Progress } from '@appica/ui-react/progress';
import dayjs from 'dayjs';
import { api, SectionCard, Empty, LoadingButton } from '@personal-workbench/core';

function dueStatus(task) {
  if (!task.dueDate) return null;
  const start = new Date(task.createdAt).getTime();
  const end = new Date(`${task.dueDate}T23:59:59`).getTime();
  const nowTime = Date.now();
  const total = end - start;
  if (!Number.isFinite(total) || total <= 0) return { progress: 100, label: task.dueDate };
  const progress = Math.min(100, Math.max(0, Math.round(((nowTime - start) / total) * 100)));
  const daysLeft = Math.ceil((end - nowTime) / 86400000);
  const label = daysLeft > 0 ? `剩 ${daysLeft} 天` : daysLeft === 0 ? '今天到期' : `已逾期 ${-daysLeft} 天`;
  return { progress, label };
}
function TaskPage({ focusId = null, command }) {
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState(command?.status === 'completed' ? 'completed' : 'open');
  const [input, setInput] = useState({ title: '', notes: '', category: '', dueDate: '' });
  const [createOpen, setCreateOpen] = useState(false);
  useEffect(() => {
    if (command?.draft) {
      const title = command.draft.trim().split('\n')[0].slice(0, 80);
      setInput({ title, notes: command.draft, category: '', dueDate: '' });
    }
    if (command?.create) setCreateOpen(true);
    if (command?.entityId) setStatus(command.status === 'completed' ? 'completed' : 'open');
    if (command?.create) setStatus('open');
  }, [command]);
  const load = async () => { setLoading(true); try { setTasks((await api(`/tasks?status=${status}`)).tasks); } finally { setLoading(false); } };
  useEffect(() => { load().catch(() => setTasks([])); }, [status]);

  useEffect(() => {
    if (!focusId || loading) return;
    document.querySelector('[data-focus-target="task"]')?.scrollIntoView({ block: 'center' });
  }, [focusId, loading, tasks]);
  const save = async () => { setSaving(true); try { await api('/tasks', { method: 'POST', body: JSON.stringify(input) }); setInput({ title: '', notes: '', category: '', dueDate: '' }); setCreateOpen(false); await load(); } finally { setSaving(false); } };
  const update = async (id, nextStatus) => { await api(`/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ status: nextStatus }) }); await load(); };
  const remove = async (id) => { await api(`/tasks/${id}`, { method: 'DELETE' }); await load(); };

  return (
    <SectionCard title="待办">
      <div className="mb-4 flex items-center justify-between gap-4">
        <Button onClick={() => setCreateOpen(true)}><Plus data-icon="start" />新增</Button>
        <Select items={{ open: '未完成', completed: '已完成', all: '全部' }} value={status} onValueChange={setStatus}>
          <SelectTrigger className="min-w-32"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="open">未完成</SelectItem>
            <SelectItem value="completed">已完成</SelectItem>
            <SelectItem value="all">全部</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {loading ? <p className="text-foreground-muted">正在加载待办…</p> : tasks.length ? (
        <div className="overflow-x-auto"><Table hoverableRows>
          <TableHeader>
            <TableRow><TableHead>标题</TableHead><TableHead>分类</TableHead><TableHead>截止</TableHead><TableHead>操作</TableHead></TableRow>
          </TableHeader>
          <TableBody>
            {tasks.map((task) => (
              <TableRow key={task.id} data-focus-target={focusId === task.id ? 'task' : undefined}>
                <TableCell className="font-medium">{task.title}</TableCell>
                <TableCell>{task.category ? <Badge variant="outline">{task.category}</Badge> : null}</TableCell>
                <TableCell>
                  {(() => {
                    const due = dueStatus(task);
                    if (!due) return '未安排';
                    return (
                      <div className="flex flex-col gap-1">
                        <span className="text-sm">{task.dueDate}</span>
                        <span className="text-xs text-foreground-muted">{due.label}</span>
                        <Progress value={due.progress} thickness={4} className="w-28" aria-label={due.label} />
                      </div>
                    );
                  })()}
                </TableCell>
                <TableCell>
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => update(task.id, task.status === 'open' ? 'completed' : 'open')}>{task.status === 'open' ? '完成' : '重新打开'}</Button>
                    <AlertDialog>
                      <AlertDialogTrigger render={<Button size="sm" variant="destructive">删除</Button>} />
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>永久删除此待办？</AlertDialogTitle>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogClose render={<Button variant="soft">取消</Button>} />
                          <AlertDialogClose render={<Button variant="destructive" onClick={() => remove(task.id)}>删除</Button>} />
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table></div>
      ) : <Empty description={status === 'completed' ? '没有已完成待办' : '没有待办'} />}

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:w-110">
          <DialogHeader>
            <DialogTitle>新增待办</DialogTitle>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-4">
            <Field>
              <FieldLabel><span className="text-error">*</span> 标题</FieldLabel>
              <Input required value={input.title} onChange={(event) => setInput({ ...input, title: event.target.value })} />
            </Field>
            <Field>
              <FieldLabel>分类</FieldLabel>
              <Input value={input.category} onChange={(event) => setInput({ ...input, category: event.target.value })} />
            </Field>
            <Field>
              <FieldLabel>截止日期</FieldLabel>
              <DatePicker value={input.dueDate ? dayjs(input.dueDate).toDate() : undefined} onValueChange={(date) => setInput({ ...input, dueDate: date ? dayjs(date).format('YYYY-MM-DD') : '' })} />
            </Field>
            <Field>
              <FieldLabel>备注</FieldLabel>
              <Textarea rows={3} value={input.notes} onChange={(event) => setInput({ ...input, notes: event.target.value })} />
            </Field>
          </DialogBody>
          <DialogFooter>
            <DialogClose render={<Button variant="soft">取消</Button>} />
            <LoadingButton loading={saving} disabled={!input.title} onClick={save}>保存</LoadingButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SectionCard>
  );
}

export { TaskPage };
