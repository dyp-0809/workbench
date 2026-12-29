const { createId, asIso } = require('./shared');
const { advanceFrom, nextOccurrence } = require('../recurrence');

function settleRecurring(dueAt, intervalValue, intervalUnit, advanceValue, advanceUnit, currentIso) {
  let settledDueAt = dueAt;
  let nextAt = advanceFrom(settledDueAt, advanceValue, advanceUnit);
  let guard = 0;
  while (nextAt <= currentIso && guard < 1000) {
    settledDueAt = nextOccurrence(settledDueAt, intervalValue, intervalUnit);
    nextAt = advanceFrom(settledDueAt, advanceValue, advanceUnit);
    guard += 1;
  }
  return { dueAt: settledDueAt, nextAt };
}
function formatDateTime(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function createExpiringService({ now, db, barkPusher, barkSettings }) {
  let expiringNow = null;

  function reminderStatus(item, currentTime = expiringNow || now()) {
    if (!item.enabled) return 'disabled';
    if (item.mode === 'once' && item.remindedAt) return 'notified';
    const currentIso = asIso(undefined, currentTime);
    const nextAt = item.nextAt || advanceFrom(item.dueAt, item.advanceValue, item.advanceUnit);
    if (nextAt > currentIso) return 'upcoming';
    if (item.mode === 'recurring-manual') return 'pending';
    if (item.mode === 'once' && item.dueAt <= currentIso) return 'overdue';
    return 'due';
  }

  function mapExpiringItem(row) {
    const item = { id: row.id, name: row.name, category: row.category, mode: row.mode || 'once', dueAt: row.due_at || `${row.due_date}T00:00:00.000Z`, dueDate: row.due_date, reminderDays: row.reminder_days, intervalValue: row.interval_value, intervalUnit: row.interval_unit, advanceValue: row.advance_value ?? row.reminder_days, advanceUnit: row.advance_unit || 'day', nextAt: row.next_at, remindedAt: row.reminded_at, notes: row.notes, enabled: Boolean(row.enabled), createdAt: row.created_at, updatedAt: row.updated_at };
    return { ...item, reminderStatus: reminderStatus(item) };
  }

  function createExpiringItem(input) {
    const name = String(input.name || '').trim();
    const mode = ['once', 'recurring-auto', 'recurring-manual'].includes(input.mode) ? input.mode : 'once';
    const dueAt = String(input.dueAt || (input.dueDate ? `${input.dueDate}T00:00:00.000Z` : '')).trim();
    if (!name || !Number.isFinite(new Date(dueAt).getTime())) throw new Error('到期项必须包含名称和有效的到期时间。');
    const advanceValue = Number.isInteger(Number(input.advanceValue)) ? Number(input.advanceValue) : (Number.isInteger(Number(input.reminderDays)) ? Number(input.reminderDays) : 0);
    const advanceUnit = ['minute', 'hour', 'day'].includes(input.advanceUnit) ? input.advanceUnit : 'day';
    if (advanceValue < 0) throw new Error('提前量不能为负。');
    let intervalValue = null;
    let intervalUnit = null;
    if (mode !== 'once') {
      intervalValue = Number(input.intervalValue);
      intervalUnit = input.intervalUnit;
      if (!Number.isInteger(intervalValue) || intervalValue < 1 || !['day', 'week', 'month', 'year'].includes(intervalUnit)) throw new Error('周期提醒必须包含有效的周期。');
    }
    const timestamp = asIso(undefined, now());
    let effectiveDueAt = dueAt;
    let nextAt = advanceFrom(dueAt, advanceValue, advanceUnit);
    if (mode === 'recurring-auto') {
      const settled = settleRecurring(dueAt, intervalValue, intervalUnit, advanceValue, advanceUnit, timestamp);
      effectiveDueAt = settled.dueAt;
      nextAt = settled.nextAt;
    }
    const item = { id: createId(), name, category: String(input.category || '').trim(), mode, dueAt: effectiveDueAt, dueDate: effectiveDueAt.slice(0, 10), reminderDays: advanceUnit === 'day' ? advanceValue : 0, intervalValue, intervalUnit, advanceValue, advanceUnit, nextAt, remindedAt: null, notes: String(input.notes || '').trim(), enabled: input.enabled !== false, createdAt: timestamp, updatedAt: timestamp };
    db.prepare('INSERT INTO expiring_items(id, name, category, due_date, reminder_days, notes, enabled, created_at, updated_at, mode, due_at, interval_value, interval_unit, advance_value, advance_unit, next_at, reminded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(item.id, item.name, item.category, item.dueDate, item.reminderDays, item.notes, Number(item.enabled), timestamp, timestamp, item.mode, item.dueAt, item.intervalValue, item.intervalUnit, item.advanceValue, item.advanceUnit, item.nextAt, item.remindedAt);
    return { ...item, reminderStatus: reminderStatus(item) };
  }

  function updateExpiringItem(id, input) {
    const current = db.prepare('SELECT * FROM expiring_items WHERE id = ?').get(id);
    if (!current) return null;
    const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : current.name;
    const notes = typeof input.notes === 'string' ? input.notes.trim() : current.notes;
    const category = typeof input.category === 'string' ? input.category.trim() : current.category;
    const dueAt = input.dueAt ? String(input.dueAt) : (input.dueDate ? `${input.dueDate}T00:00:00.000Z` : (current.due_at || `${current.due_date}T00:00:00.000Z`));
    if (!Number.isFinite(new Date(dueAt).getTime())) throw new Error('到期时间无效。');
    const enabled = typeof input.enabled === 'boolean' ? input.enabled : Boolean(current.enabled);
    const advanceValue = input.advanceValue !== undefined && input.advanceValue !== null ? Number(input.advanceValue) : (current.advance_value ?? current.reminder_days);
    const advanceUnit = input.advanceUnit || current.advance_unit || 'day';
    const mode = ['once', 'recurring-auto', 'recurring-manual'].includes(input.mode) ? input.mode : (current.mode || 'once');
    let intervalValue = current.interval_value;
    let intervalUnit = current.interval_unit;
    if (mode !== 'once') {
      if (input.intervalValue !== undefined && input.intervalValue !== null) intervalValue = Number(input.intervalValue);
      if (input.intervalUnit) intervalUnit = input.intervalUnit;
      if (!Number.isInteger(intervalValue) || intervalValue < 1 || !['day', 'week', 'month', 'year'].includes(intervalUnit)) throw new Error('周期提醒必须包含有效的周期。');
    } else {
      intervalValue = null;
      intervalUnit = null;
    }
    const updatedAt = asIso(undefined, now());
    let effectiveDueAt = dueAt;
    let nextAt = advanceFrom(dueAt, advanceValue, advanceUnit);
    if (mode === 'recurring-auto') {
      const settled = settleRecurring(dueAt, intervalValue, intervalUnit, advanceValue, advanceUnit, updatedAt);
      effectiveDueAt = settled.dueAt;
      nextAt = settled.nextAt;
    }
    const reschedules = input.mode !== undefined || input.intervalValue !== undefined || Boolean(input.dueAt || input.dueDate || input.advanceUnit || input.intervalUnit) || input.advanceValue !== undefined;
    db.prepare('UPDATE expiring_items SET name = ?, category = ?, due_date = ?, due_at = ?, advance_value = ?, advance_unit = ?, mode = ?, interval_value = ?, interval_unit = ?, next_at = ?, notes = ?, enabled = ?, reminded_at = ?, updated_at = ? WHERE id = ?').run(name, category, effectiveDueAt.slice(0, 10), effectiveDueAt, advanceValue, advanceUnit, mode, intervalValue, intervalUnit, nextAt, notes, Number(enabled), reschedules ? null : current.reminded_at, updatedAt, id);
    return mapExpiringItem(db.prepare('SELECT * FROM expiring_items WHERE id = ?').get(id));
  }

  function listExpiringItems() {
    return db.prepare('SELECT * FROM expiring_items ORDER BY enabled DESC, due_date').all().map(mapExpiringItem);
  }

  function deleteExpiringItem(id) {
    return db.prepare('DELETE FROM expiring_items WHERE id = ?').run(id).changes > 0;
  }

  function rolloverExpiringItems(currentTime = now()) {
    expiringNow = currentTime;
    const currentIso = asIso(undefined, currentTime);
    const dueItems = listExpiringItems().filter((item) => item.enabled && item.nextAt && item.nextAt <= currentIso && (item.mode !== 'once' || !item.remindedAt));
    const rolled = [];
    for (const item of dueItems) {
      if (item.mode === 'recurring-auto') {
        const nextDue = nextOccurrence(item.dueAt, item.intervalValue, item.intervalUnit);
        const nextAt = advanceFrom(nextDue, item.advanceValue, item.advanceUnit);
        db.prepare('UPDATE expiring_items SET due_at = ?, next_at = ?, updated_at = ? WHERE id = ?').run(nextDue, nextAt, currentIso, item.id);
        rolled.push({ ...item, nextDueAt: nextDue, nextAt });
      } else {
        rolled.push(item);
      }
    }
    return rolled;
  }

  function confirmExpiringItem(id) {
    const current = db.prepare('SELECT * FROM expiring_items WHERE id = ?').get(id);
    if (!current) return null;
    const item = mapExpiringItem(current);
    if (item.mode !== 'recurring-manual') throw new Error('仅周期手动确认项可确认。');
    const nextDue = nextOccurrence(item.dueAt, item.intervalValue, item.intervalUnit);
    const nextAt = advanceFrom(nextDue, item.advanceValue, item.advanceUnit);
    db.prepare('UPDATE expiring_items SET due_at = ?, next_at = ?, updated_at = ? WHERE id = ?').run(nextDue, nextAt, asIso(undefined, now()), id);
    return mapExpiringItem(db.prepare('SELECT * FROM expiring_items WHERE id = ?').get(id));
  }
  async function runExpiringReminders(currentTime = now()) {
    const currentIso = asIso(undefined, currentTime);
    const dueItems = rolloverExpiringItems(currentTime);
    if (!dueItems.length || typeof barkPusher !== 'function') return { pushed: 0, due: dueItems.length, results: [] };
    let configured = true;
    if (typeof barkSettings?.get === 'function') {
      configured = Boolean((await barkSettings.get())?.configured);
    }
    if (!configured) return { pushed: 0, due: dueItems.length, results: [] };
    const results = [];
    for (const item of dueItems) {
      try {
        await barkPusher('到期提醒', `${item.name} · ${formatDateTime(item.dueAt)}${item.notes ? ` · ${item.notes}` : ''}`);
        if (item.mode === 'once') {
          db.prepare('UPDATE expiring_items SET reminded_at = ?, updated_at = ? WHERE id = ?').run(currentIso, currentIso, item.id);
        }
        results.push({ id: item.id, pushed: true });
      } catch (error) {
        results.push({ id: item.id, pushed: false, error: error.message });
      }
    }
    return { pushed: results.filter((result) => result.pushed).length, due: dueItems.length, results };
  }
  async function testExpiringReminder(id) {
    const row = db.prepare('SELECT * FROM expiring_items WHERE id = ?').get(id);
    if (!row) return null;
    if (typeof barkPusher !== 'function') throw new Error('Bark 推送不可用。');
    if (typeof barkSettings?.get === 'function' && !(await barkSettings.get())?.configured) throw new Error('Bark 未配置。');
    const item = mapExpiringItem(row);
    await barkPusher('到期提醒测试', `${item.name} · ${formatDateTime(item.dueAt)}${item.notes ? ` · ${item.notes}` : ''}`);
    return { id: item.id, pushed: true };
  }

  return {
    listExpiringItems, createExpiringItem, updateExpiringItem, deleteExpiringItem,
    testExpiringReminder, confirmExpiringItem, rolloverExpiringItems, runExpiringReminders
  };
}

module.exports = { createExpiringService };
