const { createId, asIso } = require('./shared');

function createTasksService({ db, now }) {
  function mapTask(row) {
    return { id: row.id, title: row.title, notes: row.notes, category: row.category, dueDate: row.due_date, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at, completedAt: row.completed_at };
  }

  function listTasks(status) {
    const validStatus = status === 'completed' ? 'completed' : status === 'all' ? null : 'open';
    const rows = validStatus
      ? db.prepare('SELECT * FROM personal_tasks WHERE status = ? ORDER BY due_date IS NULL, due_date, created_at').all(validStatus)
      : db.prepare('SELECT * FROM personal_tasks ORDER BY status, due_date IS NULL, due_date, created_at').all();
    return rows.map(mapTask);
  }

  function createTask(input) {
    const title = String(input.title || '').trim();
    if (!title) throw new Error('待办标题不能为空。');
    const dueDate = input.dueDate ? String(input.dueDate) : null;
    if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new Error('截止日期必须是有效日期。');
    const timestamp = asIso(undefined, now());
    const task = { id: createId(), title, notes: String(input.notes || '').trim(), category: String(input.category || '').trim(), dueDate, status: 'open', createdAt: timestamp, updatedAt: timestamp, completedAt: null };
    db.prepare('INSERT INTO personal_tasks(id, title, notes, category, due_date, status, created_at, updated_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(task.id, task.title, task.notes, task.category, task.dueDate, task.status, timestamp, timestamp, null);
    return task;
  }

  function updateTask(id, input) {
    const existing = db.prepare('SELECT * FROM personal_tasks WHERE id = ?').get(id);
    if (!existing) return null;
    const status = ['open', 'completed'].includes(input.status) ? input.status : existing.status;
    const timestamp = asIso(undefined, now());
    db.prepare('UPDATE personal_tasks SET status = ?, updated_at = ?, completed_at = ? WHERE id = ?')
      .run(status, timestamp, status === 'completed' ? timestamp : null, id);
    return mapTask(db.prepare('SELECT * FROM personal_tasks WHERE id = ?').get(id));
  }

  function deleteTask(id) {
    return db.prepare('DELETE FROM personal_tasks WHERE id = ?').run(id).changes > 0;
  }

  return {
    listTasks, createTask, updateTask, deleteTask
  };
}

module.exports = { createTasksService };
