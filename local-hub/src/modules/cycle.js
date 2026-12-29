const { createId, asIso } = require('./shared');

function createCycleService({ db, setPreferenceOverride, now }) {
  function normalizeCycleDate(value, label, { optional = false } = {}) {
    if (optional && (value === undefined || value === null || value === '')) return null;
    const date = String(value || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`${label}必须是有效日期。`);
    const parsed = new Date(`${date}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) throw new Error(`${label}必须是有效日期。`);
    return date;
  }

  function normalizeCycleFlow(value, fallback = 'medium') {
    if (value === undefined || value === null || value === '') return fallback;
    if (!['light', 'medium', 'heavy'].includes(value)) throw new Error('经量必须是少量、适中或较多。');
    return value;
  }

  function mapMenstrualCycle(row) {
    return {
      id: row.id,
      startDate: row.start_date,
      endDate: row.end_date,
      flow: row.flow,
      symptoms: row.symptoms,
      notes: row.notes,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  function listMenstrualCycles() {
    return db.prepare('SELECT * FROM menstrual_cycles ORDER BY start_date DESC, created_at DESC').all().map(mapMenstrualCycle);
  }


  function getMenstrualSettings() {
    const row = db.prepare("SELECT mode FROM preference_overrides WHERE preference_key = 'privacy:menstrual'").get();
    return { menstrualEnabled: row ? row.mode === 'fixed' : true };
  }

  function setMenstrualSettings(input) {
    const enabled = input?.menstrualEnabled === true;
    setPreferenceOverride({ key: 'privacy:menstrual', mode: enabled ? 'fixed' : 'ignored' });
    return getMenstrualSettings();
  }

  function createMenstrualCycle(input) {
    const startDate = normalizeCycleDate(input.startDate, '开始日期');
    const endDate = normalizeCycleDate(input.endDate, '结束日期', { optional: true });
    if (endDate && endDate < startDate) throw new Error('结束日期不能早于开始日期。');
    const timestamp = asIso(undefined, now());
    const cycle = {
      id: createId(),
      startDate,
      endDate,
      flow: normalizeCycleFlow(input.flow),
      symptoms: String(input.symptoms || '').trim(),
      notes: String(input.notes || '').trim(),
      createdAt: timestamp,
      updatedAt: timestamp
    };
    db.prepare('INSERT INTO menstrual_cycles(id, start_date, end_date, flow, symptoms, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(cycle.id, cycle.startDate, cycle.endDate, cycle.flow, cycle.symptoms, cycle.notes, timestamp, timestamp);
    return cycle;
  }

  function updateMenstrualCycle(id, input) {
    const existing = db.prepare('SELECT * FROM menstrual_cycles WHERE id = ?').get(id);
    if (!existing) return null;
    const startDate = input.startDate === undefined ? existing.start_date : normalizeCycleDate(input.startDate, '开始日期');
    const endDate = input.endDate === undefined ? existing.end_date : normalizeCycleDate(input.endDate, '结束日期', { optional: true });
    if (endDate && endDate < startDate) throw new Error('结束日期不能早于开始日期。');
    const flow = input.flow === undefined ? existing.flow : normalizeCycleFlow(input.flow);
    const symptoms = typeof input.symptoms === 'string' ? input.symptoms.trim() : existing.symptoms;
    const notes = typeof input.notes === 'string' ? input.notes.trim() : existing.notes;
    const timestamp = asIso(undefined, now());
    db.prepare('UPDATE menstrual_cycles SET start_date = ?, end_date = ?, flow = ?, symptoms = ?, notes = ?, updated_at = ? WHERE id = ?')
      .run(startDate, endDate, flow, symptoms, notes, timestamp, id);
    return mapMenstrualCycle(db.prepare('SELECT * FROM menstrual_cycles WHERE id = ?').get(id));
  }

  function deleteMenstrualCycle(id) {
    return db.prepare('DELETE FROM menstrual_cycles WHERE id = ?').run(id).changes > 0;
  }
  function normalizeMood(value) {
    const mood = Number(value);
    if (!Number.isInteger(mood) || mood < 1 || mood > 5) throw new Error('情绪评分必须在 1 到 5 之间。');
    return mood;
  }

  function mapMenstrualMoodLog(row) {
    return {
      id: row.id,
      loggedOn: row.logged_on,
      mood: row.mood,
      notes: row.notes,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  function listMenstrualMoodLogs() {
    return db.prepare('SELECT * FROM menstrual_mood_logs ORDER BY logged_on DESC, created_at DESC').all().map(mapMenstrualMoodLog);
  }

  function assertMoodLogDateAvailable(loggedOn, excludedId) {
    const existing = excludedId
      ? db.prepare('SELECT id FROM menstrual_mood_logs WHERE logged_on = ? AND id != ?').get(loggedOn, excludedId)
      : db.prepare('SELECT id FROM menstrual_mood_logs WHERE logged_on = ?').get(loggedOn);
    if (existing) throw new Error('当天已有情绪记录，请编辑该记录。');
  }

  function createMenstrualMoodLog(input) {
    const loggedOn = normalizeCycleDate(input.loggedOn, '记录日期');
    assertMoodLogDateAvailable(loggedOn);
    const timestamp = asIso(undefined, now());
    const moodLog = {
      id: createId(),
      loggedOn,
      mood: normalizeMood(input.mood),
      notes: String(input.notes || '').trim(),
      createdAt: timestamp,
      updatedAt: timestamp
    };
    db.prepare('INSERT INTO menstrual_mood_logs(id, logged_on, mood, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(moodLog.id, moodLog.loggedOn, moodLog.mood, moodLog.notes, timestamp, timestamp);
    return moodLog;
  }

  function updateMenstrualMoodLog(id, input) {
    const existing = db.prepare('SELECT * FROM menstrual_mood_logs WHERE id = ?').get(id);
    if (!existing) return null;
    const loggedOn = input.loggedOn === undefined ? existing.logged_on : normalizeCycleDate(input.loggedOn, '记录日期');
    assertMoodLogDateAvailable(loggedOn, id);
    const mood = input.mood === undefined ? existing.mood : normalizeMood(input.mood);
    const notes = typeof input.notes === 'string' ? input.notes.trim() : existing.notes;
    const timestamp = asIso(undefined, now());
    db.prepare('UPDATE menstrual_mood_logs SET logged_on = ?, mood = ?, notes = ?, updated_at = ? WHERE id = ?')
      .run(loggedOn, mood, notes, timestamp, id);
    return mapMenstrualMoodLog(db.prepare('SELECT * FROM menstrual_mood_logs WHERE id = ?').get(id));
  }

  function deleteMenstrualMoodLog(id) {
    return db.prepare('DELETE FROM menstrual_mood_logs WHERE id = ?').run(id).changes > 0;
  }

  return {
    getMenstrualSettings, listMenstrualCycles, listMenstrualMoodLogs, setMenstrualSettings,
    createMenstrualCycle, updateMenstrualCycle, deleteMenstrualCycle,
    createMenstrualMoodLog, updateMenstrualMoodLog, deleteMenstrualMoodLog
  };
}

module.exports = { createCycleService };
