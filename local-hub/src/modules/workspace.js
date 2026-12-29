const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const exec = promisify(require('node:child_process').execFile);
const root = path.resolve(__dirname, '../../..');
const { version } = require('../../../package.json');

// Only fixed SQL expressions are allowed here. Never return record bodies or settings.
const sources = [
  ['tasks', '待办', 'personal_tasks', 'title', 'category', 'status'],
  ['expiring', '到期提醒', 'expiring_items', 'name', 'category'],
  ['ai-prompts', '提示词', 'prompts', 'title', "category || ' ' || tags"],
  ['programming-records', '编程记录', 'programming_records', 'title', "coalesce(github_repository, '')", 'status'],
  ['stock-positions', '持仓', 'stock.stock_positions', "symbol || ' · ' || name", 'market'],
  ['stock-entry-plans', '待开仓', 'stock.stock_entry_plans', "symbol || ' · ' || name", 'market'],
  ['library', '内容库', 'content_candidates', 'substr(content,1,80)', "topic || ' ' || content", null, 'created_at']
];

function createSearch(db) {
  const queries = sources.map(([page, label, table, title, extra, status, date = 'updated_at']) => ({
    page, label,
    statement: db.prepare(`SELECT id, ${title} AS title, ${status || 'NULL'} AS status,
      instr(lower(${title}), lower(@q)) AS hit FROM ${table}
      WHERE hit > 0 OR instr(lower(${extra}), lower(@q)) > 0
      ORDER BY (lower(${title}) = lower(@q)) DESC, (hit = 1) DESC, (hit > 0) DESC, ${date} DESC LIMIT 6`)
  }));
  return input => {
    const q = typeof input?.query === 'string' ? input.query.trim() : '';
    if (!q || q.length > 100) return [];
    return queries.flatMap(({ page, label, statement }) =>
      statement.all({ q }).map(row => ({ ...row, page, label })))
      .sort((a, b) => (a.hit || Infinity) - (b.hit || Infinity))
      .map(({ id, title, page, label, status }) => ({ id, title: title.slice(0, 100), page, label, status }));
  };
}

async function revision() {
  try {
    const { stdout } = await exec('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, timeout: 2000 });
    return /^[a-f0-9]+$/.test(stdout.trim()) ? stdout.trim() : null;
  } catch { return null; }
}

async function backupAgent() {
  if (process.platform !== 'darwin') return null;
  try {
    await exec('/bin/launchctl', ['print', 'gui/' + process.getuid() + '/com.workbench.backup'], { timeout: 2000 });
    return true;
  } catch { return false; }
}

function backupInfo(dir) {
  if (!fs.existsSync(dir)) return { count: 0, last: null, automatic: null };
  const entries = fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && /^(manual|auto|deploy|migration)-\d{13}\.wbenc$/.test(entry.name))
    .map(entry => {
      const [kind, stamp] = entry.name.split('-');
      return { kind, time: Number(stamp.slice(0, 13)) };
    }).sort((a, b) => b.time - a.time);
  return { count: entries.length, last: entries[0] || null, automatic: entries.find(e => e.kind === 'auto')?.time || null };
}

function logSummary(dir) {
  if (!dir) return [];
  return ['content-hub.log', 'content-hub.error.log', 'backup.log', 'backup.error.log'].flatMap(name => {
    try {
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      if (!stat.isFile()) return [];
      // Logs can contain credentials, file paths and provider responses.
      return [{ name, size: stat.size, modified: stat.mtimeMs }];
    } catch { return []; }
  });
}

function createSystemStatus({ db, dataDirectory, listSchedules, runtime }) {
  return async () => {
    const [commit, registered] = await Promise.all([revision(), runtime ? backupAgent() : null]);
    const databases = ['workbench.sqlite', 'stock.sqlite'].map((name, index) => ({
      name, bytes: fs.statSync(path.join(dataDirectory, name)).size,
      tables: db.prepare('SELECT count(*) FROM ' + (index ? 'stock' : 'main') + ".sqlite_master WHERE type='table'").pluck().get()
    }));
    const backup = backupInfo(path.join(dataDirectory, 'backups', 'automatic'));
    return {
      version, commit, node: process.version, uptime: Math.floor(process.uptime()),
      sqlite: db.prepare('SELECT sqlite_version()').pluck().get(), databases,
      backup: { ...backup, registered }, logs: logSummary(runtime?.logs),
      schedules: listSchedules().filter(s => s.enabled).map(({ weekday, time, timeZone }) => ({ weekday, time, timeZone })),
      events: runtime?.events.slice(-12).reverse() || [], checkedAt: Date.now()
    };
  };
}

module.exports = { createSearch, createSystemStatus };
