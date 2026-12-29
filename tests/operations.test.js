const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const Database = require('better-sqlite3');
const { restore, obsolete } = require('../scripts/backup');

function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-ops-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('encrypted migration includes committed WAL and credentials, never replaces a directory', t => {
  const root = temp(t);
  const data = path.join(root, 'Library/Application Support/workbench');
  const key = path.join(root, '.config/workbench/recovery.key');
  const run = (...args) => execFileSync(process.execPath, ['scripts/ops.js', ...args], {
    env: { ...process.env, HOME: root }, stdio: 'pipe'
  });
  fs.mkdirSync(data, { recursive: true });
  for (const [file, table] of [['workbench.sqlite', 'credentials'], ['stock.sqlite', 'stock_positions'], ['workbench.sqlite.legacy', 'old']]) {
    const db = new Database(path.join(data, file));
    t.after(() => db.close());
    db.pragma('journal_mode=WAL');
    db.exec("CREATE TABLE " + table + "(value TEXT); INSERT INTO " + table + " VALUES ('fixture-only')");
  }
  run('migrate:export');
  const vault = path.join(data, 'backups/automatic');
  const file = path.join(vault, fs.readdirSync(vault)[0]);
  assert.equal(fs.statSync(key).mode & 0o777, 0o600);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('fixture-only'));
  const mirror = path.join(root, 'mirror');
  fs.mkdirSync(mirror);
  fs.writeFileSync(path.join(root, '.config/workbench/mirror-dir'), mirror);
  run('backup');
  const [copy] = fs.readdirSync(mirror);
  assert.match(copy, /^manual-\d+\.wbenc$/);
  assert.deepEqual(fs.readFileSync(path.join(mirror, copy)), fs.readFileSync(path.join(vault, copy)));
  const dest = path.join(root, 'restored');
  run('migrate:import', file, dest);
  const db = new Database(path.join(dest, 'workbench.sqlite'), { readonly: true });
  assert.equal(db.prepare('SELECT value FROM credentials').pluck().get(), 'fixture-only');
  db.close();
  assert.equal(fs.readdirSync(dest).length, 3);
  assert.throws(() => restore(file, dest, key), /EEXIST/);
  const wrong = path.join(root, 'wrong');
  fs.writeFileSync(wrong, '0'.repeat(64));
  const invalid = path.join(root, 'invalid');
  assert.throws(() => restore(file, invalid, wrong));
  const archive = JSON.parse(fs.readFileSync(file));
  archive.payload = (archive.payload.startsWith('A') ? 'B' : 'A') + archive.payload.slice(1);
  fs.writeFileSync(file, JSON.stringify(archive));
  assert.throws(() => restore(file, invalid, key));
  assert.equal(fs.existsSync(invalid), false);
});

test('retention preserves daily, weekly, monthly, manual and migration archives', () => {
  const dates = Array.from({ length: 420 }, (_, i) => new Date(2026, 11, 29 - i, 12));
  const names = dates.map(d => 'auto-' + d.getTime() + '.wbenc');
  const removed = obsolete([...names, 'manual-1234567890123.wbenc', 'migration-1234567890123.wbenc', 'other']);
  assert.ok(removed.every(n => names.includes(n)));
  const kept = names.filter(n => !removed.includes(n));
  assert.ok(names.slice(0, 7).every(n => kept.includes(n)));
  assert.ok([0, 2, 9, 16].every(i => kept.includes(names[i])));
  assert.equal(new Set(kept.map(n => new Date(Number(n.slice(5,18))).toISOString().slice(0,7))).size, 12);
  assert.ok(kept.length <= 23);
});

test('staged scanner rejects a simulated token without printing it', t => {
  const cwd = temp(t);
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  git('init');
  const token = 'ghp_' + 'X'.repeat(36);
  fs.writeFileSync(path.join(cwd, 'example.js'), token);
  git('add', 'example.js');
  fs.writeFileSync(path.join(cwd, 'example.js'), '');
  assert.throws(() => execFileSync(process.execPath, [path.resolve('scripts/check.js'), '--staged'], { cwd, stdio: 'pipe' }),
    e => e.status === 1 && e.stderr.includes('example.js') && !e.stderr.includes(token));
});
