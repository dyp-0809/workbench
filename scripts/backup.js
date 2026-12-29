const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');
const { encryptBackup, decryptBackup } = require('../local-hub/src/backup');

const home = os.homedir();
const data = path.join(home, 'Library/Application Support/workbench');
const config = path.join(home, '.config/workbench');
const key = path.join(config, 'recovery.key');
const vault = path.join(data, 'backups/automatic');
const files = ['workbench.sqlite', 'stock.sqlite', 'workbench.sqlite.legacy'];
const mkdir = dir => fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const read = file => fs.readFileSync(file, 'utf8');
const options = { readonly: true, fileMustExist: true };

function snapshot(dir) {
  const db = new Database(path.join(dir, files[0]), options);
  try {
    const names = fs.existsSync(path.join(dir, files[2])) ? files : files.slice(0, 2);
    const schemas = ['main', 'stock', 'legacy'].slice(0, names.length);
    for (const [i, name] of names.entries()) {
      if (i) db.prepare('ATTACH DATABASE ? AS ' + schemas[i]).run(path.join(dir, name));
    }
    db.exec('BEGIN');
    // Pin all read snapshots together before serializing either database.
    db.prepare(schemas.map(s => 'SELECT count(*) FROM ' + s + '.sqlite_master').join(' UNION ALL ')).all();
    return Object.fromEntries(names.map((name, i) => {
      const bytes = db.serialize({ attached: schemas[i] });
      // Serialized WAL snapshots already include the committed frames.
      if (bytes[18] === 2 && bytes[19] === 2) bytes[18] = bytes[19] = 1;
      return [name, bytes.toString('base64')];
    }));
  } finally { db.close(); }
}

function verify(file, secret) {
  const payload = decryptBackup(read(file), secret);
  if (payload.format !== 'workbench-sqlite-v1') throw Error('不支持的整库备份格式');
  const result = {};
  for (const name of files) {
    if (name === files[2] && !payload.databases[name]) continue;
    const bytes = Buffer.from(payload.databases[name], 'base64');
    const db = new Database(bytes);
    try {
      if (!bytes.length || db.pragma('integrity_check', { simple: true }) !== 'ok') throw Error('数据库完整性检查失败');
      const required = name === files[0] ? 'credentials' : name === files[1] ? 'stock_positions' : null;
      if (required && !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(required)) throw Error('数据库结构不匹配');
      result[name] = bytes;
    } finally { db.close(); }
  }
  return result;
}

function restore(file, target, keyPath = key) {
  const content = verify(file, read(keyPath).trim());
  // Exclusive directory creation prevents merging into a running installation.
  mkdir(path.dirname(target));
  fs.mkdirSync(target, { mode: 0o700 });
  try {
    for (const [name, bytes] of Object.entries(content)) {
      fs.writeFileSync(path.join(target, name), bytes, { flag: 'wx', mode: 0o600, flush: true });
    }
  } catch (error) {
    // Never delete files created by another process.
    throw Error('还原中断，目标目录可能不完整，请保留并检查。', { cause: error });
  }
}

function obsolete(names) {
  const keep = new Set();
  const sorted = names.filter(n => /^(auto|deploy)-\d{13}\.wbenc$/.test(n)).sort().reverse();
  for (const [prefix, count, bucket] of [
    ['auto', 7, d => d.toDateString()],
    ['auto', 4, d => { d.setDate(d.getDate() - (d.getDay() + 6) % 7); return d.toDateString(); }],
    ['auto', 12, d => d.getFullYear() + '-' + d.getMonth()],
    ['deploy', 5, d => d.getTime()]
  ]) {
    const seen = new Set();
    for (const n of sorted.filter(n => n.startsWith(prefix))) {
      const id = bucket(new Date(Number(n.split('-')[1].split('.')[0])));
      if (seen.size < count && !seen.has(id)) { keep.add(n); seen.add(id); }
    }
  }
  return sorted.filter(n => !keep.has(n));
}

function save(file, encrypted, secret) {
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(temp, encrypted, { flag: 'wx', mode: 0o600, flush: true });
  try {
    verify(temp, secret);
    fs.linkSync(temp, file);
  } finally { fs.unlinkSync(temp); }
}

function backup(kind = 'manual') {
  const databases = snapshot(data);
  mkdir(config);
  mkdir(vault);
  if (!fs.existsSync(key)) {
    if (fs.readdirSync(vault).some(n => n.endsWith('.wbenc'))) throw Error('请先找回原恢复密钥');
    fs.writeFileSync(key, crypto.randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
  }
  const secret = read(key).trim();
  if (!/^[a-f0-9]{64}$/.test(secret)) throw Error('恢复密钥格式错误');
  const name = kind + '-' + Date.now() + '.wbenc';
  const encrypted = encryptBackup({ format: 'workbench-sqlite-v1', databases }, secret);
  const file = path.join(vault, name);
  save(file, encrypted, secret);
  console.log('整库备份已校验', file);
  const mirror = path.join(config, 'mirror-dir');
  if (fs.existsSync(mirror)) {
    const dir = read(mirror).trim();
    if (!path.isAbsolute(dir) || !fs.statSync(dir).isDirectory()) throw Error('异地目录不可用');
    save(path.join(dir, name), encrypted, secret);
  }
  if (kind === 'auto' || kind === 'deploy') {
    for (const old of obsolete(fs.readdirSync(vault))) fs.unlinkSync(path.join(vault, old));
  }
  return file;
}

async function notify() {
  const db = new Database(path.join(data, files[0]), options);
  try {
    const { pushBarkNotification } = require('../local-hub/src/bark');
    const store = require('../local-hub/src/credentials').createCredentialStore(db);
    await pushBarkNotification('工作台自动备份失败', '请检查本机备份日志及剩余空间。', store);
  } finally { db.close(); }
}

module.exports = { snapshot, restore, verify, backup, obsolete, data, key, vault, notify };
