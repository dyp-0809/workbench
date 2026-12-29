const { createId, asIso, parseJson } = require('./modules/shared');
const { createRecordsService, normalizeProgrammingText } = require('./modules/records');
const { createPromptsService } = require('./modules/prompts');
const { createSkillsService } = require('./modules/skills');
const { createAssistant } = require('./modules/assistant');
const { createSearch, createSystemStatus } = require('./modules/workspace');
const { createTasksService } = require('./modules/tasks');
const { createCycleService } = require('./modules/cycle');
const { createStockService } = require('./modules/stock');
const { createExpiringService } = require('./modules/expiring');
const { createOverseasService } = require('./modules/overseas');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const Database = require('better-sqlite3');
const { decryptBackup, encryptBackup } = require('./backup');
const { parseXArchive } = require('./archive-parser');
const { buildObjectiveProfile } = require('./archive-profile');

const { Solar } = require('lunar-javascript');
const { getSafeBarkSettings, pushBarkNotification, writeBarkSettings } = require('./bark');
const { runKindleSync } = require('./kindle-sync');
const { buildDashboardPromptCandidates, dashboardTimeContext, dashboardDateKey } = require('./dashboard-prompts');
const { createPublicWebCapture } = require('./public-web-capture');
const { createGitHubRepositoryCapture } = require('./github-repository-capture');
const { clearGitHubStarsToken, fetchGitHubStarredPage, getSafeGitHubStarsSettings, readGitHubStarsToken, writeGitHubStarsToken } = require('./github-stars');
const { createCredentialStore } = require('./credentials');

const { createStockResearch } = require('./stock-research-service');

const RETENTION_DAYS = 180;
const EXPIRY_GRACE_DAYS = 30;
const MAX_BODY_BYTES = 256 * 1024;
// X 官方归档 ZIP 含全部媒体，体积普遍超过 512MB；上限取 Node Buffer 单对象上限（2^32-1 字节）以内，
// 再大 Buffer.concat 会直接抛 RangeError
const MAX_ARCHIVE_BYTES = 4 * 1024 * 1024 * 1024 - 1;

const DEFAULT_STOCK_SYMBOLS = [
  { symbol: 'AAPL', name: '苹果', market: 'US' },
  { symbol: 'MSFT', name: '微软', market: 'US' },
  { symbol: 'GOOGL', name: '谷歌', market: 'US' },
  { symbol: 'AMZN', name: '亚马逊', market: 'US' },
  { symbol: 'META', name: 'Meta', market: 'US' },
  { symbol: 'NVDA', name: '英伟达', market: 'US' },
  { symbol: 'TSLA', name: '特斯拉', market: 'US' }
];

const DEFAULT_PROGRAMMING_RECORD_CATEGORIES = [
  { id: 'programming-tools', name: '工具', sortOrder: 0 },
  { id: 'programming-ai', name: 'AI', sortOrder: 1 },
  { id: 'programming-collections', name: '汇总', sortOrder: 2 },
  { id: 'programming-ui-frameworks', name: 'UI 框架', sortOrder: 3 },
  { id: 'programming-source-libraries', name: '来源库', sortOrder: 4 },
  { id: 'programming-frontend', name: '前端', sortOrder: 5 },
  { id: 'programming-backend', name: '后端', sortOrder: 6 }
];

function seedProgrammingRecordCategories(db) {
  const timestamp = asIso();
  const insert = db.prepare(`INSERT OR IGNORE INTO programming_record_categories(
    id, name, normalized_name, sort_order, is_active, created_at, updated_at
  ) VALUES (?, ?, ?, ?, 1, ?, ?)`);
  const seed = db.transaction(() => {
    for (const category of DEFAULT_PROGRAMMING_RECORD_CATEGORIES) {
      insert.run(category.id, category.name, normalizeProgrammingText(category.name).toLowerCase(), category.sortOrder, timestamp, timestamp);
    }
  });
  seed();
}

function directorySize(directory) {
  if (!directory || !fs.existsSync(directory)) return 0;
  let total = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) total += fs.statSync(full).size;
    }
  };
  walk(directory);
  return total;
}

function normalizeProfile(input = {}, now) {
  return {
    id: 'default',
    identity: String(input.identity || '').trim(),
    audience: String(input.audience || '').trim(),
    themes: Array.isArray(input.themes) ? [...new Set(input.themes.map((item) => String(item).trim()).filter(Boolean))].slice(0, 12) : [],
    perspective: String(input.perspective || '').trim(),
    boundaries: String(input.boundaries || '').trim(),
    language: String(input.language || 'zh').trim() || 'zh',
    tone: String(input.tone || 'direct').trim() || 'direct',
    length: String(input.length || 'short').trim() || 'short',
    updatedAt: asIso(input.updatedAt, now)
  };
}

function retentionFor(createdAt, now) {
  const createdAtTime = new Date(createdAt).getTime();
  const expiresAt = new Date(createdAtTime + RETENTION_DAYS * 86400000).toISOString();
  const purgesAt = new Date(createdAtTime + (RETENTION_DAYS + EXPIRY_GRACE_DAYS) * 86400000).toISOString();
  const age = now.getTime() - createdAtTime;
  if (age < RETENTION_DAYS * 86400000) return { retentionStatus: 'active', readOnly: false, expiresAt, purgesAt };
  if (age < (RETENTION_DAYS + EXPIRY_GRACE_DAYS) * 86400000) return { retentionStatus: 'expired', readOnly: true, expiresAt, purgesAt };
  return { retentionStatus: 'purgeable', readOnly: true, expiresAt, purgesAt };
}

function normalizeOperatingDate(value) {
  const date = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(`${date}T00:00:00.000Z`).toISOString().slice(0, 10) !== date) {
    throw new Error('发布日期无效。');
  }
  return date;
}
function nextOperatingDate(value) {
  const date = new Date(`${normalizeOperatingDate(value)}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}
function normalizePublishTime(value, label) {
  if (value === null || value === undefined || value === '') return null;
  const time = String(value).trim();
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error(`${label}无效。`);
  return time;
}

function migrateOverseasItems(db) {
  const columns = db.prepare('PRAGMA table_info(overseas_items)').all().map((column) => column.name);
  if (!columns.includes('card_color')) db.exec('ALTER TABLE overseas_items ADD COLUMN card_color TEXT');
}

function migrateExpiringItems(db) {
  const columns = db.prepare('PRAGMA table_info(expiring_items)').all().map((column) => column.name);
  if (!columns.includes('mode')) {
    db.exec(`
      ALTER TABLE expiring_items ADD COLUMN mode TEXT NOT NULL DEFAULT 'once';
      ALTER TABLE expiring_items ADD COLUMN due_at TEXT;
      ALTER TABLE expiring_items ADD COLUMN interval_value INTEGER;
      ALTER TABLE expiring_items ADD COLUMN interval_unit TEXT;
      ALTER TABLE expiring_items ADD COLUMN advance_value INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE expiring_items ADD COLUMN advance_unit TEXT NOT NULL DEFAULT 'day';
      ALTER TABLE expiring_items ADD COLUMN next_at TEXT;
    `);
    db.prepare("UPDATE expiring_items SET due_at = due_date || 'T00:00:00.000Z', advance_value = reminder_days WHERE due_at IS NULL").run();
  }
  if (!columns.includes('reminded_at')) {
    db.exec('ALTER TABLE expiring_items ADD COLUMN reminded_at TEXT');
  }
}
function migrateStockPositions(db, schema = 'main') {
  const columns = db.prepare(`PRAGMA ${schema}.table_info(stock_positions)`).all().map((column) => column.name);
  if (!columns.includes('target_percent')) db.exec(`ALTER TABLE ${schema}.stock_positions ADD COLUMN target_percent REAL`);
  if (!columns.includes('price_updated_at')) db.exec(`ALTER TABLE ${schema}.stock_positions ADD COLUMN price_updated_at TEXT`);
  if (!columns.includes('trailing_pe')) db.exec(`ALTER TABLE ${schema}.stock_positions ADD COLUMN trailing_pe REAL`);
  if (!columns.includes('forward_pe')) db.exec(`ALTER TABLE ${schema}.stock_positions ADD COLUMN forward_pe REAL`);
  if (!columns.includes('market_error')) db.exec(`ALTER TABLE ${schema}.stock_positions ADD COLUMN market_error TEXT`);
  if (!columns.includes('iopv')) db.exec(`ALTER TABLE ${schema}.stock_positions ADD COLUMN iopv REAL`);
  if (!columns.includes('asset_type')) db.exec(`ALTER TABLE ${schema}.stock_positions ADD COLUMN asset_type TEXT NOT NULL DEFAULT 'stock'`);
}

function migrateStockSoldPositions(db, schema = 'main') {
  const columns = db.prepare(`PRAGMA ${schema}.table_info(stock_sold_positions)`).all().map((column) => column.name);
  if (!columns.includes('asset_type')) db.exec(`ALTER TABLE ${schema}.stock_sold_positions ADD COLUMN asset_type TEXT NOT NULL DEFAULT 'stock'`);
}

function migrateStockEntryPlans(db) {
  const columns = db.prepare('PRAGMA table_info(stock_entry_plans)').all().map((column) => column.name);
  if (!columns.includes('current_price')) db.exec('ALTER TABLE stock_entry_plans ADD COLUMN current_price REAL');
  if (!columns.includes('trailing_pe')) db.exec('ALTER TABLE stock_entry_plans ADD COLUMN trailing_pe REAL');
  if (!columns.includes('forward_pe')) db.exec('ALTER TABLE stock_entry_plans ADD COLUMN forward_pe REAL');
  if (!columns.includes('market_status')) db.exec('ALTER TABLE stock_entry_plans ADD COLUMN market_status TEXT');
  if (!columns.includes('market_updated_at')) db.exec('ALTER TABLE stock_entry_plans ADD COLUMN market_updated_at TEXT');
  if (!columns.includes('market_error')) db.exec('ALTER TABLE stock_entry_plans ADD COLUMN market_error TEXT');
}

function migrateStockSettings(db, schema = 'main') {
  const columns = db.prepare(`PRAGMA ${schema}.table_info(stock_settings)`).all().map((column) => column.name);
  if (!columns.includes('cn_total_assets')) db.exec(`ALTER TABLE ${schema}.stock_settings ADD COLUMN cn_total_assets REAL NOT NULL DEFAULT 0`);
  if (!columns.includes('crypto_total_assets')) db.exec(`ALTER TABLE ${schema}.stock_settings ADD COLUMN crypto_total_assets REAL NOT NULL DEFAULT 0`);
}
function migrateContentCandidates(db) {
  const columns = db.prepare('PRAGMA table_info(content_candidates)').all().map((column) => column.name);
  if (!columns.includes('suggested_publish_time')) db.exec('ALTER TABLE content_candidates ADD COLUMN suggested_publish_time TEXT');
  if (!columns.includes('planned_publish_time')) db.exec('ALTER TABLE content_candidates ADD COLUMN planned_publish_time TEXT');
  db.exec('DROP INDEX IF EXISTS content_candidates_unique_planned_time');
}

function migratePrompts(db) {
  const columns = db.prepare('PRAGMA table_info(prompts)').all().map((column) => column.name);
  if (!columns.includes('kind')) db.exec("ALTER TABLE prompts ADD COLUMN kind TEXT NOT NULL DEFAULT 'full'");
  db.exec("UPDATE prompts SET kind = 'full' WHERE kind IS NULL OR kind NOT IN ('full', 'short')");
}

function migrateProgrammingRecords(db) {
  const columns = db.prepare('PRAGMA table_info(programming_records)').all().map((column) => column.name);
  if (!columns.includes('source_snapshot')) db.exec('ALTER TABLE programming_records ADD COLUMN source_snapshot TEXT');
  if (!columns.includes('is_digested')) db.exec('ALTER TABLE programming_records ADD COLUMN is_digested INTEGER NOT NULL DEFAULT 0 CHECK(is_digested IN (0, 1))');
}

function migrateProgrammingRecordTags(db) {
  const columns = db.prepare('PRAGMA table_info(programming_record_tag_links)').all().map((column) => column.name);
  if (!columns.includes('is_user')) db.exec('ALTER TABLE programming_record_tag_links ADD COLUMN is_user INTEGER NOT NULL DEFAULT 1 CHECK(is_user IN (0, 1))');
  if (!columns.includes('is_github')) db.exec('ALTER TABLE programming_record_tag_links ADD COLUMN is_github INTEGER NOT NULL DEFAULT 0 CHECK(is_github IN (0, 1))');
}

function migrateGenerationSchedules(db) {
  const timestamp = asIso();
  const migration = db.prepare('INSERT OR IGNORE INTO schema_migrations(name, applied_at) VALUES (?, ?)').run('daily-next-day-generation-at-22', timestamp);
  if (!migration.changes) return;

  const migrate = db.transaction(() => {
    db.prepare("UPDATE weekly_schedules SET time = '22:00', enabled = 1, updated_at = ?").run(timestamp);
    const insert = db.prepare(`INSERT OR IGNORE INTO weekly_schedules(weekday, time, enabled, time_zone, updated_at)
      VALUES (?, '22:00', 1, 'Asia/Shanghai', ?)`);
    for (let weekday = 0; weekday < 7; weekday += 1) insert.run(weekday, timestamp);
  });
  migrate();
}

function seedStockSymbols(db, schema = 'main') {
  const tablePrefix = `${schema}.`;
  const timestamp = asIso();
  const insertDefault = db.prepare(`INSERT OR IGNORE INTO ${tablePrefix}stock_symbols(symbol, name, market, is_default, created_at, updated_at)
    VALUES (?, ?, ?, 1, ?, ?)`);
  const insertExisting = db.prepare(`INSERT OR IGNORE INTO ${tablePrefix}stock_symbols(symbol, name, market, is_default, created_at, updated_at)
    SELECT symbol, name, market, 0, created_at, updated_at FROM ${tablePrefix}stock_positions`);
  const seed = db.transaction(() => {
    for (const item of DEFAULT_STOCK_SYMBOLS) insertDefault.run(item.symbol, item.name, item.market, timestamp, timestamp);
    insertExisting.run();
  });
  seed();
}

function initializeSchema(db) {
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS weekly_schedules (
      weekday INTEGER PRIMARY KEY CHECK(weekday BETWEEN 0 AND 6),
      time TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      time_zone TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS generation_runs (
      id TEXT PRIMARY KEY,
      operating_date TEXT NOT NULL,
      trigger_type TEXT NOT NULL CHECK(trigger_type IN ('scheduled', 'catchUp', 'manual')),
      status TEXT NOT NULL CHECK(status IN ('started', 'succeeded', 'failed')),
      error_message TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS preference_overrides (
      preference_key TEXT PRIMARY KEY,
      mode TEXT NOT NULL CHECK(mode IN ('automatic', 'fixed', 'reduced', 'ignored')),
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS credentials (
      name TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS extension_tokens (
      token_hash TEXT PRIMARY KEY,
      extension_origin TEXT NOT NULL,
      created_at TEXT NOT NULL,
      revoked_at TEXT
    );
    CREATE TABLE IF NOT EXISTS materials (
      id TEXT PRIMARY KEY,
      content TEXT NOT NULL,
      topic TEXT NOT NULL,
      may_quote_verbatim INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT
    );
    CREATE TABLE IF NOT EXISTS prompts (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL DEFAULT 'full' CHECK(kind IN ('full', 'short')),
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      content TEXT NOT NULL,
      notes TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS prompts_updated
      ON prompts(updated_at DESC);
    CREATE TABLE IF NOT EXISTS overseas_items (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK(type IN ('vpn', 'sim', 'finance')),
      name TEXT NOT NULL,
      url TEXT NOT NULL DEFAULT '',
      area_code TEXT NOT NULL DEFAULT '',
      phone_number TEXT NOT NULL DEFAULT '',
      purchased_at TEXT,
      plan_details TEXT NOT NULL DEFAULT '',
      expires_at TEXT,
      notes TEXT NOT NULL DEFAULT '',
      purpose TEXT NOT NULL DEFAULT '',
      owned INTEGER NOT NULL DEFAULT 0 CHECK(owned IN (0, 1)),
      card_color TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS overseas_items_type_updated
      ON overseas_items(type, updated_at DESC);
    CREATE TABLE IF NOT EXISTS skill_notes (
      skill_id TEXT PRIMARY KEY,
      note TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS personal_tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      notes TEXT NOT NULL,
      category TEXT NOT NULL,
      due_date TEXT,
      status TEXT NOT NULL CHECK(status IN ('open', 'completed')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS expiring_items (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      due_date TEXT NOT NULL,
      reminder_days INTEGER NOT NULL CHECK(reminder_days >= 0),
      notes TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'once',
      due_at TEXT,
      interval_value INTEGER,
      interval_unit TEXT,
      advance_value INTEGER NOT NULL DEFAULT 0,
      advance_unit TEXT NOT NULL DEFAULT 'day',
      next_at TEXT,
      reminded_at TEXT
    );
    CREATE TABLE IF NOT EXISTS content_packs (
      id TEXT PRIMARY KEY,
      trigger_type TEXT NOT NULL CHECK(trigger_type IN ('manual', 'scheduled', 'catchUp')),
      operating_date TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS scheduled_content_pack_per_day
      ON content_packs(operating_date, trigger_type)
      WHERE trigger_type IN ('scheduled', 'catchUp') AND operating_date IS NOT NULL;
    CREATE TABLE IF NOT EXISTS content_candidates (
      id TEXT PRIMARY KEY,
      pack_id TEXT NOT NULL REFERENCES content_packs(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      topic TEXT NOT NULL,
      format TEXT NOT NULL,
      language TEXT NOT NULL,
      tone TEXT NOT NULL,
      recommendation TEXT NOT NULL CHECK(recommendation IN ('recommended', 'explore')),
      source_material_ids TEXT NOT NULL DEFAULT '[]',
      suggested_publish_time TEXT,
      planned_publish_time TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS candidate_events (
      id TEXT PRIMARY KEY,
      candidate_id TEXT NOT NULL REFERENCES content_candidates(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL CHECK(event_type IN ('selected', 'copied', 'queued', 'published')),
      created_at TEXT NOT NULL,
      UNIQUE(candidate_id, event_type)
    );
    CREATE TABLE IF NOT EXISTS content_feedback_archive (
      id TEXT PRIMARY KEY,
      candidate_id TEXT UNIQUE REFERENCES content_candidates(id) ON DELETE SET NULL,
      content TEXT NOT NULL,
      topic TEXT NOT NULL,
      format TEXT NOT NULL,
      language TEXT NOT NULL,
      tone TEXT NOT NULL,
      operating_date TEXT,
      planned_publish_time TEXT,
      performance TEXT NOT NULL CHECK(performance IN ('pending', 'good', 'poor')),
      archived_at TEXT NOT NULL,
      assessed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS reply_sessions (
      id TEXT PRIMARY KEY,
      target_post_text TEXT NOT NULL,
      source_kind TEXT NOT NULL CHECK(source_kind IN ('clipboard', 'manualInput', 'xPage')),
      source_url TEXT,
      language TEXT NOT NULL,
      style TEXT NOT NULL,
      human_tone INTEGER NOT NULL,
      analysis TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reply_drafts (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES reply_sessions(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      translation TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reply_draft_events (
      id TEXT PRIMARY KEY,
      draft_id TEXT NOT NULL REFERENCES reply_drafts(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL CHECK(event_type IN ('selected', 'copied', 'queued')),
      created_at TEXT NOT NULL,
      UNIQUE(draft_id, event_type)
    );
    CREATE TABLE IF NOT EXISTS archive_imports (
      id TEXT PRIMARY KEY,
      account_id TEXT,
      tweet_count INTEGER NOT NULL,
      following_count INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS archive_profiles (
      import_id TEXT PRIMARY KEY REFERENCES archive_imports(id),
      objective TEXT NOT NULL,
      semantic TEXT,
      sample_tweets TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS menstrual_cycles (
      id TEXT PRIMARY KEY,
      start_date TEXT NOT NULL,
      end_date TEXT,
      flow TEXT NOT NULL CHECK(flow IN ('light', 'medium', 'heavy')),
      symptoms TEXT NOT NULL,
      notes TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS menstrual_mood_logs (
      id TEXT PRIMARY KEY,
      logged_on TEXT NOT NULL UNIQUE,
      mood INTEGER NOT NULL CHECK(mood BETWEEN 1 AND 5),
      notes TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS programming_records (
      id TEXT PRIMARY KEY,
      url TEXT NOT NULL,
      normalized_url TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      notes TEXT NOT NULL,
      source_type TEXT NOT NULL DEFAULT 'manual',
      github_owner TEXT,
      github_repository TEXT,
      source_stars INTEGER,
      source_snapshot TEXT,
      is_digested INTEGER NOT NULL DEFAULT 0 CHECK(is_digested IN (0, 1)),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'archived')),
      archived_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS programming_records_status_updated
      ON programming_records(status, updated_at DESC);
    CREATE TABLE IF NOT EXISTS programming_record_categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL UNIQUE,
      sort_order INTEGER NOT NULL,
      is_active INTEGER NOT NULL CHECK(is_active IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS programming_record_category_links (
      record_id TEXT NOT NULL REFERENCES programming_records(id) ON DELETE CASCADE,
      category_id TEXT NOT NULL REFERENCES programming_record_categories(id),
      PRIMARY KEY(record_id, category_id)
    );
    CREATE INDEX IF NOT EXISTS programming_record_category_links_category
      ON programming_record_category_links(category_id, record_id);
    CREATE TABLE IF NOT EXISTS programming_tags (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS programming_record_tag_links (
      record_id TEXT NOT NULL REFERENCES programming_records(id) ON DELETE CASCADE,
      tag_id TEXT NOT NULL REFERENCES programming_tags(id),
      is_user INTEGER NOT NULL DEFAULT 1 CHECK(is_user IN (0, 1)),
      is_github INTEGER NOT NULL DEFAULT 0 CHECK(is_github IN (0, 1)),
      PRIMARY KEY(record_id, tag_id)
    );
    CREATE INDEX IF NOT EXISTS programming_record_tag_links_tag
      ON programming_record_tag_links(tag_id, record_id);
  `);
  migrateOverseasItems(db);
  migrateExpiringItems(db);
  migrateGenerationSchedules(db);
  migratePrompts(db);
  migrateProgrammingRecords(db);
  migrateProgrammingRecordTags(db);
  seedProgrammingRecordCategories(db);
}
function migrateLegacyDataDirectory(dataDirectory, legacyDataDirectory) {
  if (dataDirectory === legacyDataDirectory) return;
  const legacyDatabasePath = path.join(legacyDataDirectory, 'x-assistant.sqlite');
  const databasePath = path.join(dataDirectory, 'workbench.sqlite');
  const movedLegacyDatabasePath = path.join(dataDirectory, 'x-assistant.sqlite');
  const legacyArchivePath = path.join(dataDirectory, 'workbench.sqlite.legacy');
  const oldLegacyArchivePath = path.join(dataDirectory, 'x-assistant.sqlite.legacy');
  if (fs.existsSync(legacyDataDirectory)) {
    if (!fs.existsSync(dataDirectory)) fs.renameSync(legacyDataDirectory, dataDirectory);
    if (!fs.existsSync(databasePath)) {
      if (fs.existsSync(movedLegacyDatabasePath)) fs.renameSync(movedLegacyDatabasePath, databasePath);
      else if (fs.existsSync(legacyDatabasePath)) fs.copyFileSync(legacyDatabasePath, databasePath);
    }
    const legacyBackups = path.join(legacyDataDirectory, 'backups');
    const backups = path.join(dataDirectory, 'backups');
    if (!fs.existsSync(backups) && fs.existsSync(legacyBackups)) fs.cpSync(legacyBackups, backups, { recursive: true });
  }
  if (fs.existsSync(movedLegacyDatabasePath) && fs.existsSync(databasePath) && !fs.existsSync(legacyArchivePath)) {
    fs.renameSync(movedLegacyDatabasePath, legacyArchivePath);
  } else if (fs.existsSync(oldLegacyArchivePath) && !fs.existsSync(legacyArchivePath)) {
    fs.renameSync(oldLegacyArchivePath, legacyArchivePath);
  }
}

function createDataDirectories(options) {
  const homeDirectory = process.env.HOME || process.cwd();
  const customDataDirectory = Boolean(options.dataDirectory);
  const dataDirectory = options.dataDirectory || path.join(homeDirectory, 'Library', 'Application Support', 'workbench');
  if (!customDataDirectory) migrateLegacyDataDirectory(dataDirectory, path.join(homeDirectory, 'Library', 'Application Support', 'X Assistant'));
  return dataDirectory;
}
const STOCK_TABLES = ['stock_positions', 'stock_sold_positions', 'stock_deposits', 'stock_entry_plans', 'stock_settings', 'stock_symbols', 'stock_alert_rules', 'stock_alert_snapshots', 'stock_alert_deliveries'];
const STOCK_TABLE_COLUMNS = {
  stock_positions: 'id, symbol, name, market, quantity, cost_price, current_price, notes, created_at, updated_at, target_percent, price_updated_at, trailing_pe, forward_pe, market_error, iopv, asset_type',
  stock_sold_positions: 'id, position_id, symbol, name, market, quantity, cost_price, sell_price, realized_pnl, sold_at, notes, created_at, asset_type',
  stock_deposits: 'id, market, amount, notes, created_at',
  stock_entry_plans: 'id, symbol, name, market, entry_price, target_percent, notes, created_at, updated_at, current_price, trailing_pe, forward_pe, market_status, market_updated_at, market_error',
  stock_settings: 'id, total_assets, cn_total_assets, crypto_total_assets, updated_at',
  stock_symbols: 'symbol, name, market, is_default, created_at, updated_at',
  stock_alert_rules: 'id, payload, updated_at',
  stock_alert_snapshots: 'symbol, trading_date, change_percent, captured_at',
  stock_alert_deliveries: 'rule_id, trading_date, pushed_at'
};

function hasTable(db, schema, table) {
  return Boolean(db.prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ?`).get(table));
}

function initializeStockDatabase(db, stockDatabasePath) {
  const legacyTables = STOCK_TABLES.filter((table) => hasTable(db, 'main', table));
  if (legacyTables.includes('stock_positions')) migrateStockPositions(db);
  if (legacyTables.includes('stock_sold_positions')) migrateStockSoldPositions(db);
  if (legacyTables.includes('stock_entry_plans')) migrateStockEntryPlans(db);
  if (legacyTables.includes('stock_settings')) migrateStockSettings(db);

  db.prepare('ATTACH DATABASE ? AS stock').run(stockDatabasePath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS stock.stock_positions (
      id TEXT PRIMARY KEY, symbol TEXT NOT NULL, name TEXT NOT NULL,
      market TEXT NOT NULL CHECK(market IN ('US', 'HK', 'CN')), quantity REAL NOT NULL,
      cost_price REAL NOT NULL, current_price REAL NOT NULL, notes TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, target_percent REAL,
      price_updated_at TEXT, trailing_pe REAL, forward_pe REAL, market_error TEXT, iopv REAL,
      asset_type TEXT NOT NULL DEFAULT 'stock'
    );
    CREATE TABLE IF NOT EXISTS stock.stock_sold_positions (
      id TEXT PRIMARY KEY, position_id TEXT NOT NULL, symbol TEXT NOT NULL, name TEXT NOT NULL,
      market TEXT NOT NULL CHECK(market IN ('US', 'HK', 'CN')), quantity REAL NOT NULL,
      cost_price REAL NOT NULL, sell_price REAL NOT NULL, realized_pnl REAL NOT NULL,
      sold_at TEXT NOT NULL, notes TEXT NOT NULL, created_at TEXT NOT NULL,
      asset_type TEXT NOT NULL DEFAULT 'stock'
    );
    CREATE TABLE IF NOT EXISTS stock.stock_deposits (
      id TEXT PRIMARY KEY, market TEXT NOT NULL CHECK(market IN ('US', 'CN', 'CRYPTO')),
      amount REAL NOT NULL, notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS stock.stock_entry_plans (
      id TEXT PRIMARY KEY, symbol TEXT NOT NULL, name TEXT NOT NULL,
      market TEXT NOT NULL CHECK(market IN ('US', 'HK', 'CN')), entry_price REAL NOT NULL,
      target_percent REAL, notes TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      current_price REAL, trailing_pe REAL, forward_pe REAL, market_status TEXT,
      market_updated_at TEXT, market_error TEXT
    );
    CREATE TABLE IF NOT EXISTS stock.stock_settings (
      id TEXT PRIMARY KEY, total_assets REAL NOT NULL, cn_total_assets REAL NOT NULL DEFAULT 0, crypto_total_assets REAL NOT NULL DEFAULT 0, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS stock.stock_symbols (
      symbol TEXT PRIMARY KEY, name TEXT NOT NULL,
      market TEXT NOT NULL CHECK(market IN ('US', 'HK', 'CN')),
      is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0, 1)),
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS stock.stock_alert_rules (
      id TEXT PRIMARY KEY, payload TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS stock.stock_alert_snapshots (
      symbol TEXT NOT NULL, trading_date TEXT NOT NULL, change_percent REAL,
      captured_at TEXT NOT NULL, PRIMARY KEY(symbol, trading_date)
    );
    CREATE TABLE IF NOT EXISTS stock.stock_alert_deliveries (
      rule_id TEXT NOT NULL, trading_date TEXT NOT NULL, pushed_at TEXT NOT NULL,
      PRIMARY KEY(rule_id, trading_date)
    );
  `);

  const migrate = db.transaction(() => {
    for (const table of legacyTables) {
      const columns = STOCK_TABLE_COLUMNS[table];
      db.exec(`INSERT OR IGNORE INTO stock.${table} (${columns}) SELECT ${columns} FROM main.${table}`);
    }
    for (const table of legacyTables) db.exec(`DROP TABLE main.${table}`);
  });
  migrate();
  migrateStockPositions(db, 'stock');
  migrateStockSoldPositions(db, 'stock');
  migrateStockSettings(db, 'stock');
  seedStockSymbols(db, 'stock');
}

const LEGACY_ARCHIVE_RESTORED_MIGRATION = 'legacy-workbench-archive-restored';
const RECOVERY_SEED_TABLES = new Set(['schema_migrations', 'weekly_schedules', 'programming_record_categories', 'generation_runs']);

function quoteSqlIdentifier(identifier) {
  return `"${String(identifier).replaceAll('"', '""')}"`;
}

function databaseTableNames(db, schema) {
  return db.prepare(`SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all().map(({ name }) => name);
}

function databaseTableColumns(db, schema, table) {
  return db.prepare(`PRAGMA ${schema}.table_info(${quoteSqlIdentifier(table)})`).all();
}

function restoreLegacyArchiveData(db, legacyArchivePath, now) {
  if (!fs.existsSync(legacyArchivePath) || db.prepare('SELECT 1 FROM schema_migrations WHERE name = ?').get(LEGACY_ARCHIVE_RESTORED_MIGRATION)) return;
  db.prepare('ATTACH DATABASE ? AS legacy').run(legacyArchivePath);
  const targetMainTables = new Set(databaseTableNames(db, 'main'));
  const legacyTables = new Set(databaseTableNames(db, 'legacy'));
  const hasCurrentUserData = [...targetMainTables]
    .filter((table) => !RECOVERY_SEED_TABLES.has(table) && !STOCK_TABLES.includes(table))
    .some((table) => db.prepare(`SELECT 1 FROM main.${quoteSqlIdentifier(table)} LIMIT 1`).get())
    || STOCK_TABLES.some((table) => hasTable(db, 'stock', table) && !['stock_symbols', 'stock_alert_rules'].includes(table)
      && db.prepare(`SELECT 1 FROM stock.${quoteSqlIdentifier(table)} LIMIT 1`).get());
  const conflictMode = hasCurrentUserData ? 'IGNORE' : 'REPLACE';
  const copyTable = (targetSchema, sourceSchema, table) => {
    if (!legacyTables.has(table) || !hasTable(db, targetSchema, table)) return;
    const sourceColumns = new Set(databaseTableColumns(db, sourceSchema, table).map(({ name }) => name));
    const targetColumns = databaseTableColumns(db, targetSchema, table);
    const columns = targetColumns.filter(({ name }) => sourceColumns.has(name)).map(({ name }) => name);
    const missingRequiredColumn = targetColumns.some(({ name, notnull, dflt_value, pk }) => notnull && !pk && dflt_value === null && !sourceColumns.has(name));
    if (!columns.length || missingRequiredColumn) return;
    const columnList = columns.map(quoteSqlIdentifier).join(', ');
    db.exec(`INSERT OR ${conflictMode} INTO ${targetSchema}.${quoteSqlIdentifier(table)} (${columnList}) SELECT ${columnList} FROM ${sourceSchema}.${quoteSqlIdentifier(table)}`);
  };
  const foreignKeysEnabled = Boolean(db.prepare('PRAGMA foreign_keys').get().foreign_keys);
  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    const restore = db.transaction(() => {
      for (const table of legacyTables) {
        if (STOCK_TABLES.includes(table) || table === 'schema_migrations') continue;
        copyTable('main', 'legacy', table);
      }
      for (const table of STOCK_TABLES) copyTable('stock', 'legacy', table);
      db.prepare('INSERT OR IGNORE INTO schema_migrations(name, applied_at) VALUES (?, ?)').run(LEGACY_ARCHIVE_RESTORED_MIGRATION, now().toISOString());
    });
    restore();
  } finally {
    if (foreignKeysEnabled) db.exec('PRAGMA foreign_keys = ON;');
    db.exec('DETACH DATABASE legacy');
  }
}

function createContentHub(options = {}) {
  const now = options.now || (() => new Date());
  const dataDirectory = createDataDirectories(options);
  const staticDirectory = options.staticDirectory ? path.resolve(options.staticDirectory) : null;
  const skillsDirectory = options.skillsDirectory ? path.resolve(options.skillsDirectory) : path.join(os.homedir(), '.agents', 'skills');
  const configuredSkillSources = Array.isArray(options.skillSources)
    ? options.skillSources.filter((source) => source && source.directory)
    : [];
  const skillSources = (configuredSkillSources.length ? configuredSkillSources : [{ directory: skillsDirectory }])
    .map((source) => ({ ...source, directory: path.resolve(source.directory) }));
  const generator = options.generator;
  const tweetGenerator = options.tweetGenerator;

  const semanticExtractor = options.semanticExtractor;
  fs.mkdirSync(dataDirectory, { recursive: true });
  const databasePath = path.join(dataDirectory, 'workbench.sqlite');
  const stockDatabasePath = path.join(dataDirectory, 'stock.sqlite');
  const db = new Database(databasePath);
  initializeSchema(db);
  initializeStockDatabase(db, stockDatabasePath);
  // Explicit options only: normal startup neither migrates research nor enables requests.
  const stockResearch = createStockResearch({ db, config: options.stockResearch, now: () => now().getTime() });
  const credentialStore = createCredentialStore(db, now);
  restoreLegacyArchiveData(db, path.join(dataDirectory, 'workbench.sqlite.legacy'), now);
  const bindCredentialStore = (handler) => typeof handler === 'function' ? (...args) => handler(...args, credentialStore) : undefined;
  const configuredModelSettings = options.modelSettings || {};
  const modelSettings = {
    discover: bindCredentialStore(configuredModelSettings.discover),
    get: bindCredentialStore(configuredModelSettings.get),
    set: bindCredentialStore(configuredModelSettings.set)
  };
  const configuredBarkSettings = options.barkSettings || {};
  const barkSettings = {
    get: bindCredentialStore(configuredBarkSettings.get),
    set: bindCredentialStore(configuredBarkSettings.set)
  };
  const barkPusher = bindCredentialStore(options.barkPusher);
  const configuredFinnhubSettings = options.finnhubSettings || {};
  const finnhubSettings = {
    get: bindCredentialStore(configuredFinnhubSettings.get),
    set: bindCredentialStore(configuredFinnhubSettings.set),
    test: bindCredentialStore(configuredFinnhubSettings.test)
  };
  const officialCalendarFetcher = options.officialCalendarFetcher;
  const quoteFetcher = bindCredentialStore(options.quoteFetcher);
  const cnQuoteFetcher = bindCredentialStore(options.cnQuoteFetcher);
  const cryptoQuoteFetcher = bindCredentialStore(options.cryptoQuoteFetcher);
  const valuationFetcher = bindCredentialStore(options.valuationFetcher);
  const configuredGitHubStarsSettings = options.githubStarsSettings || {};
  const githubStarsSettings = {
    get: bindCredentialStore(configuredGitHubStarsSettings.get || getSafeGitHubStarsSettings),
    set: bindCredentialStore(configuredGitHubStarsSettings.set || writeGitHubStarsToken),
    clear: bindCredentialStore(configuredGitHubStarsSettings.clear || clearGitHubStarsToken),
    readToken: bindCredentialStore(configuredGitHubStarsSettings.readToken || readGitHubStarsToken)
  };
  const githubStarsPageFetcher = typeof options.githubStarsPageFetcher === 'function' ? options.githubStarsPageFetcher : fetchGitHubStarredPage;
  const kindleSync = typeof options.kindleSync === 'function' ? options.kindleSync : runKindleSync;
  const capturePublicWebPage = createPublicWebCapture({
    hostnameResolver: options.hostnameResolver,
    webFetcher: options.webFetcher,
    now
  });
  const captureGitHubRepository = createGitHubRepositoryCapture({
    repositoryFetcher: options.githubRepositoryFetcher
  });
  const backupDirectory = path.join(dataDirectory, 'backups');
  fs.mkdirSync(backupDirectory, { recursive: true });
  let retentionNow = now();

  const githubStarsPreviews = new Map();
  let server;
  let pairing;

  function tokenHash(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  function pairingCode() {
    const currentTime = now().getTime();
    if (!pairing || pairing.expiresAt <= currentTime) {
      pairing = { code: String(crypto.randomInt(100000, 1000000)), expiresAt: currentTime + 5 * 60 * 1000 };
    }
    return { code: pairing.code, expiresAt: new Date(pairing.expiresAt).toISOString() };
  }

  function createExtensionToken(origin, code) {
    if (!origin?.startsWith('chrome-extension://') || !pairing || pairing.expiresAt < now().getTime() || code !== pairing.code) {
      throw new Error('配对码无效或已过期。');
    }
    const token = crypto.randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO extension_tokens(token_hash, extension_origin, created_at, revoked_at) VALUES (?, ?, ?, NULL)')
      .run(tokenHash(token), origin, asIso(undefined, now()));
    pairing = null;
    return { token };
  }

  function isAuthorizedExtension(request) {
    const origin = request.headers.origin;
    if (!origin?.startsWith('chrome-extension://')) return true;
    const token = String(request.headers.authorization || '').replace(/^Bearer\s+/i, '');
    return Boolean(token && db.prepare('SELECT token_hash FROM extension_tokens WHERE token_hash = ? AND extension_origin = ? AND revoked_at IS NULL').get(tokenHash(token), origin));
  }

  const {
    previewGitHubStarsImport, confirmGitHubStarsImport, listProgrammingRecordCategories,
    createProgrammingRecordCategory, updateProgrammingRecordCategory,
    listProgrammingRecords, captureProgrammingRecord, createProgrammingRecord,
    getProgrammingRecord, updateProgrammingRecord, deleteProgrammingRecord
  } = createRecordsService({ db, now, captureGitHubRepository, capturePublicWebPage, githubStarsPreviews,
    githubStarsSettings, githubStarsPageFetcher });

  function getProfile() {
    const row = db.prepare('SELECT payload FROM profiles WHERE id = ?').get('default');
    return row ? normalizeProfile(parseJson(row.payload, {}), new Date()) : normalizeProfile({}, new Date());
  }

  function setProfile(input) {
    const profile = normalizeProfile(input, now());
    db.prepare(`INSERT INTO profiles(id, payload, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`)
      .run('default', JSON.stringify(profile), profile.updatedAt);
    return profile;
  }

  function listMaterials() {
    return db.prepare(`SELECT id, content, topic, may_quote_verbatim, created_at, updated_at, archived_at
      FROM materials ORDER BY archived_at IS NOT NULL, updated_at DESC`).all().map((row) => ({
      id: row.id,
      content: row.content,
      topic: row.topic,
      mayQuoteVerbatim: Boolean(row.may_quote_verbatim),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      archivedAt: row.archived_at
    }));
  }

  function createMaterial(input) {
    const content = String(input.content || '').trim();
    const topic = String(input.topic || '').trim();
    if (!content || !topic) throw new Error('素材内容和主题不能为空。');
    const timestamp = asIso(undefined, now());
    const material = { id: createId(), content, topic, mayQuoteVerbatim: Boolean(input.mayQuoteVerbatim), createdAt: timestamp, updatedAt: timestamp, archivedAt: null };
    db.prepare(`INSERT INTO materials(id, content, topic, may_quote_verbatim, created_at, updated_at, archived_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(material.id, material.content, material.topic, Number(material.mayQuoteVerbatim), timestamp, timestamp, null);
    return material;
  }
  const {
    listPrompts, createPrompt, getPrompt, updatePrompt, deletePrompt
  } = createPromptsService({ db, now });

  const {
    listSkills, updateSkillNote
  } = createSkillsService({ skillSources, db, now });

  function materialCount() {
    return db.prepare('SELECT COUNT(*) AS count FROM materials WHERE archived_at IS NULL').get().count;
  }

  const {
    listTasks, createTask, updateTask, deleteTask
  } = createTasksService({ db, now });

  const {
    getMenstrualSettings, listMenstrualCycles, listMenstrualMoodLogs, setMenstrualSettings,
    createMenstrualCycle, updateMenstrualCycle, deleteMenstrualCycle,
    createMenstrualMoodLog, updateMenstrualMoodLog, deleteMenstrualMoodLog
  } = createCycleService({ db, setPreferenceOverride, now });

  const {
    getDashboardStockAlerts, listStockEntryPlans, refreshStockEntryPlanMarketData,
    createStockEntryPlan, moveStockEntryPlanToPosition, updateStockEntryPlan,
    deleteStockEntryPlan, getStockSettings, setStockSettings, listStockPositions,
    listStockSoldPositions, listStockDeposits, createStockDeposit, refreshStockPrices,
    createStockPosition, sellStockPosition, updateStockPosition, deleteStockPosition,
    listStockSymbols, getStockAlertRules, setStockAlertRules, getStockMarketQuotes,
    getStockEvents
  } = createStockService({ db, now, cryptoQuoteFetcher, quoteFetcher, cnQuoteFetcher, valuationFetcher, barkSettings,
    barkPusher, officialCalendarFetcher, finnhubSettings });

  const {
    listExpiringItems, createExpiringItem, updateExpiringItem, deleteExpiringItem,
    testExpiringReminder, confirmExpiringItem, rolloverExpiringItems, runExpiringReminders
  } = createExpiringService({ now, db, barkPusher, barkSettings });

  function normalizeSchedule(input) {
    const weekday = Number(input.weekday);
    const time = String(input.time || '').trim();
    const timeZone = String(input.timeZone || 'Asia/Shanghai').trim();
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6 || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      throw new Error('排期必须包含有效的星期和时间。');
    }
    try {
      Intl.DateTimeFormat('en-US', { timeZone }).format();
    } catch {
      throw new Error('时区无效。');
    }
    return { weekday, time, enabled: Boolean(input.enabled), timeZone, updatedAt: asIso(undefined, now()) };
  }

  function setSchedule(input) {
    const schedule = normalizeSchedule(input);
    db.prepare(`INSERT INTO weekly_schedules(weekday, time, enabled, time_zone, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(weekday) DO UPDATE SET time = excluded.time, enabled = excluded.enabled, time_zone = excluded.time_zone, updated_at = excluded.updated_at`)
      .run(schedule.weekday, schedule.time, Number(schedule.enabled), schedule.timeZone, schedule.updatedAt);
    return schedule;
  }

  function listSchedules() {
    return db.prepare('SELECT weekday, time, enabled, time_zone, updated_at FROM weekly_schedules ORDER BY weekday').all().map((row) => ({
      weekday: row.weekday,
      time: row.time,
      enabled: Boolean(row.enabled),
      timeZone: row.time_zone,
      updatedAt: row.updated_at
    }));
  }

  function localDateTime(date, timeZone) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(date);
    const value = Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
    const weekday = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[value.weekday];
    return { weekday, date: `${value.year}-${value.month}-${value.day}`, time: `${value.hour}:${value.minute}` };
  }

  async function runDueSchedules(generator, currentTime = now()) {
    if (typeof generator !== 'function') throw new Error('排期生成器不可用。');
    const created = [];
    for (const schedule of listSchedules().filter((item) => item.enabled)) {
      const local = localDateTime(currentTime, schedule.timeZone);
      if (local.weekday !== schedule.weekday || local.time < schedule.time) continue;
      const operatingDate = nextOperatingDate(local.date);
      const alreadyStarted = db.prepare(`SELECT id FROM generation_runs
        WHERE operating_date = ? AND trigger_type IN ('scheduled', 'catchUp')`).get(operatingDate);
      if (alreadyStarted) continue;

      const runId = createId();
      const startedAt = asIso(undefined, currentTime);
      db.prepare(`INSERT INTO generation_runs(id, operating_date, trigger_type, status, error_message, created_at, completed_at)
        VALUES (?, ?, 'scheduled', 'started', NULL, ?, NULL)`).run(runId, operatingDate, startedAt);
      try {
          const candidates = await generator({
            trigger: 'scheduled',
            operatingDate,
            profile: getProfile(),
            materials: listMaterials().filter((material) => !material.archivedAt),
            preferences: getStyle(),
            archiveProfile: getArchiveProfile().objective,
            credentialStore
          });
        if (!Array.isArray(candidates) || candidates.length !== 10) throw new Error('定时生成必须返回完整的十条候选。');
        const pack = createContentPack({ trigger: 'scheduled', operatingDate, candidates, createdAt: startedAt });
        db.prepare(`UPDATE generation_runs SET status = 'succeeded', completed_at = ? WHERE id = ?`).run(asIso(undefined, currentTime), runId);
        created.push(pack);
      } catch (error) {
        db.prepare(`UPDATE generation_runs SET status = 'failed', error_message = ?, completed_at = ? WHERE id = ?`)
          .run(String(error.message || '生成失败').slice(0, 500), asIso(undefined, currentTime), runId);
      }
    }
    return { created };
  }
  async function runManualGeneration(generator, currentTime = now(), targetOperatingDate) {
    if (typeof generator !== 'function') throw new Error('内容生成器不可用。');
    const runId = createId();
    const createdAt = asIso(undefined, currentTime);
    const operatingDate = targetOperatingDate ? normalizeOperatingDate(targetOperatingDate) : createdAt.slice(0, 10);
    db.prepare(`INSERT INTO generation_runs(id, operating_date, trigger_type, status, error_message, created_at, completed_at)
      VALUES (?, ?, 'manual', 'started', NULL, ?, NULL)`).run(runId, operatingDate, createdAt);
    try {
      const candidates = await generator({ trigger: 'manual', operatingDate, profile: getProfile(), materials: listMaterials().filter((material) => !material.archivedAt), preferences: getStyle(), archiveProfile: getArchiveProfile().objective, credentialStore });
      if (!Array.isArray(candidates) || candidates.length !== 10) throw new Error('手动生成必须返回完整的十条候选。');
      const pack = createContentPack({ trigger: 'manual', operatingDate, candidates, createdAt });
      db.prepare(`UPDATE generation_runs SET status = 'succeeded', completed_at = ? WHERE id = ?`).run(asIso(undefined, currentTime), runId);
      return pack;
    } catch (error) {
      db.prepare(`UPDATE generation_runs SET status = 'failed', error_message = ?, completed_at = ? WHERE id = ?`)
        .run(String(error.message || '生成失败').slice(0, 500), asIso(undefined, currentTime), runId);
      throw error;
    }
  }

  function mapCandidate(row) {
    return {
      id: row.id,
      content: row.content,
      topic: row.topic,
      format: row.format,
      language: row.language,
      tone: row.tone,
      recommendation: row.recommendation,
      sourceMaterialIds: parseJson(row.source_material_ids, []),
      suggestedPublishTime: row.suggested_publish_time,
      plannedPublishTime: row.planned_publish_time,
      createdAt: row.created_at
    };
  }

  function getPack(id, currentTime = retentionNow) {
    const pack = db.prepare('SELECT * FROM content_packs WHERE id = ?').get(id);
    if (!pack) return null;
    const candidates = db.prepare('SELECT * FROM content_candidates WHERE pack_id = ? ORDER BY created_at').all(id).map(mapCandidate);
    return {
      id: pack.id,
      trigger: pack.trigger_type,
      operatingDate: pack.operating_date,
      createdAt: pack.created_at,
      updatedAt: pack.updated_at,
      ...retentionFor(pack.created_at, currentTime),
      candidates
    };
  }

  function createContentPack(input) {
    const trigger = ['manual', 'scheduled', 'catchUp'].includes(input.trigger) ? input.trigger : 'manual';
    const candidates = Array.isArray(input.candidates) ? input.candidates : [];
    if (!candidates.length) throw new Error('内容包至少需要一条候选。');
    if (candidates.length > 10) throw new Error('内容包最多保留十条候选。');
    const timestamp = asIso(input.createdAt, now());
    const pack = { id: createId(), trigger, operatingDate: input.operatingDate ? String(input.operatingDate) : null, createdAt: timestamp, updatedAt: timestamp };
    const insert = db.transaction(() => {
      db.prepare('INSERT INTO content_packs(id, trigger_type, operating_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(pack.id, trigger, pack.operatingDate, timestamp, timestamp);
      const statement = db.prepare(`INSERT INTO content_candidates(
        id, pack_id, content, topic, format, language, tone, recommendation, source_material_ids, suggested_publish_time, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const item of candidates) {
        const content = String(item.content || '').trim();
        if (!content) throw new Error('候选内容不能为空。');
        statement.run(createId(), pack.id, content, String(item.topic || '未分类').trim(), String(item.format || 'post').trim(), String(item.language || 'zh').trim(), String(item.tone || 'direct').trim(), item.recommendation === 'explore' ? 'explore' : 'recommended', JSON.stringify(Array.isArray(item.sourceMaterialIds) ? item.sourceMaterialIds : []), normalizePublishTime(item.suggestedPublishTime, '建议发布时间'), timestamp);
      }
    });
    insert();
    return getPack(pack.id);
  }
  function setCandidatePublicationPlan(candidateId, plannedPublishTime) {
    const candidate = db.prepare(`SELECT c.*, p.operating_date
      FROM content_candidates c JOIN content_packs p ON p.id = c.pack_id
      WHERE c.id = ?`).get(candidateId);
    if (!candidate) return null;

    const time = normalizePublishTime(plannedPublishTime, '计划发布时间');
    if (time && !candidate.operating_date) throw new Error('该候选没有对应的发布日期。');
    db.prepare('UPDATE content_candidates SET planned_publish_time = ? WHERE id = ?').run(time, candidateId);
    if (time) createCandidateEvent(candidateId, 'queued');
    return mapCandidate(db.prepare('SELECT * FROM content_candidates WHERE id = ?').get(candidateId));
  }

  function createCandidateEvent(candidateId, type) {
    if (!['selected', 'copied', 'queued', 'published'].includes(type)) throw new Error('候选行为无效。');
    const candidate = db.prepare('SELECT id FROM content_candidates WHERE id = ?').get(candidateId);
    if (!candidate) return null;
    const timestamp = asIso(undefined, now());
    db.prepare('INSERT OR IGNORE INTO candidate_events(id, candidate_id, event_type, created_at) VALUES (?, ?, ?, ?)')
      .run(createId(), candidateId, type, timestamp);
    return { candidateId, type, createdAt: timestamp };
  }

  function mapContentFeedbackArchive(row) {
    return {
      id: row.id,
      candidateId: row.candidate_id,
      content: row.content,
      topic: row.topic,
      format: row.format,
      language: row.language,
      tone: row.tone,
      operatingDate: row.operating_date,
      plannedPublishTime: row.planned_publish_time,
      performance: row.performance,
      archivedAt: row.archived_at,
      assessedAt: row.assessed_at
    };
  }

  function archiveCandidateCopy(candidateId) {
    const candidate = db.prepare(`SELECT c.*, p.operating_date
      FROM content_candidates c JOIN content_packs p ON p.id = c.pack_id
      WHERE c.id = ?`).get(candidateId);
    if (!candidate) return null;
    const timestamp = asIso(undefined, now());
    db.prepare(`INSERT INTO content_feedback_archive(
      id, candidate_id, content, topic, format, language, tone, operating_date, planned_publish_time, performance, archived_at, assessed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL)
      ON CONFLICT(candidate_id) DO NOTHING`)
      .run(createId(), candidate.id, candidate.content, candidate.topic, candidate.format, candidate.language, candidate.tone, candidate.operating_date, candidate.planned_publish_time, timestamp);
    createCandidateEvent(candidateId, 'copied');
    return mapContentFeedbackArchive(db.prepare('SELECT * FROM content_feedback_archive WHERE candidate_id = ?').get(candidateId));
  }

  function listContentFeedbackArchive() {
    return db.prepare('SELECT * FROM content_feedback_archive ORDER BY archived_at DESC').all().map(mapContentFeedbackArchive);
  }

  function setContentFeedbackPerformance(archiveId, performance) {
    if (!['good', 'poor'].includes(performance)) throw new Error('流量表现只能标记为好或一般。');
    const timestamp = asIso(undefined, now());
    db.prepare('UPDATE content_feedback_archive SET performance = ?, assessed_at = ? WHERE id = ?').run(performance, timestamp, archiveId);
    const entry = db.prepare('SELECT * FROM content_feedback_archive WHERE id = ?').get(archiveId);
    return entry ? mapContentFeedbackArchive(entry) : null;
  }

  function listPacks(filters = {}) {
    const rows = db.prepare('SELECT id FROM content_packs ORDER BY created_at DESC').all();
    return rows.map(({ id }) => getPack(id)).filter((pack) => {
      if (filters.status && pack.retentionStatus !== filters.status) return false;
      if (filters.topic && !pack.candidates.some((candidate) => candidate.topic === filters.topic)) return false;
      if (filters.language && !pack.candidates.some((candidate) => candidate.language === filters.language)) return false;
      return true;
    });
  }

  function getReplySession(id, currentTime = retentionNow) {
    const session = db.prepare('SELECT * FROM reply_sessions WHERE id = ?').get(id);
    if (!session) return null;
    const drafts = db.prepare('SELECT * FROM reply_drafts WHERE session_id = ? ORDER BY created_at').all(id).map((draft) => ({
      id: draft.id,
      content: draft.content,
      translation: draft.translation,
      createdAt: draft.created_at
    }));
    return {
      id: session.id,
      targetPostText: session.target_post_text,
      sourceKind: session.source_kind,
      sourceUrl: session.source_url,
      language: session.language,
      style: session.style,
      humanTone: session.human_tone,
      ...parseJson(session.analysis, {}),
      createdAt: session.created_at,
      ...retentionFor(session.created_at, currentTime),
      drafts
    };
  }

  function createReplySession(input) {
    const targetPostText = String(input.targetPostText || '').trim();
    if (!targetPostText) throw new Error('回复目标帖子不能为空。');
    const sourceKind = ['clipboard', 'manualInput', 'xPage'].includes(input.sourceKind) ? input.sourceKind : 'manualInput';
    const timestamp = asIso(undefined, now());
    const result = input.result && typeof input.result === 'object' ? input.result : {};
    const drafts = Array.isArray(result.drafts) ? result.drafts.map((item) => String(item).trim()).filter(Boolean).slice(0, 5) : [];
    const session = { id: createId(), targetPostText, sourceKind, sourceUrl: input.sourceUrl ? String(input.sourceUrl) : null, language: String(input.language || 'zh'), style: String(input.style || 'insightful'), humanTone: Number.isInteger(input.humanTone) ? input.humanTone : 3, createdAt: timestamp };
    const insert = db.transaction(() => {
      db.prepare(`INSERT INTO reply_sessions(id, target_post_text, source_kind, source_url, language, style, human_tone, analysis, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(session.id, session.targetPostText, session.sourceKind, session.sourceUrl, session.language, session.style, session.humanTone, JSON.stringify({ shouldReply: Boolean(result.shouldReply), recommendedAction: String(result.recommendedAction || 'skip'), reason: String(result.reason || ''), risk: String(result.risk || ''), angle: String(result.angle || '') }), timestamp);
      const insertDraft = db.prepare('INSERT INTO reply_drafts(id, session_id, content, translation, created_at) VALUES (?, ?, ?, ?, ?)');
      drafts.forEach((content, index) => insertDraft.run(createId(), session.id, content, Array.isArray(result.translations) ? String(result.translations[index] || '') || null : null, timestamp));
    });
    insert();
    return getReplySession(session.id);
  }

  function createReplyDraftEvent(draftId, type) {
    if (!['selected', 'copied', 'queued'].includes(type)) throw new Error('回复草稿行为无效。');
    const exists = db.prepare('SELECT id FROM reply_drafts WHERE id = ?').get(draftId);
    if (!exists) return null;
    const timestamp = asIso(undefined, now());
    db.prepare('INSERT OR IGNORE INTO reply_draft_events(id, draft_id, event_type, created_at) VALUES (?, ?, ?, ?)').run(createId(), draftId, type, timestamp);
    return { draftId, type, createdAt: timestamp };
  }

  function preferenceEntries(rows, dimensions, weights) {
    const values = Object.fromEntries(dimensions.map((dimension) => [dimension, new Map()]));
    for (const row of rows) {
      const weight = weights[row.event_type] || 0;
      for (const dimension of dimensions) {
        const value = String(row[dimension]);
        values[dimension].set(value, (values[dimension].get(value) || 0) + weight);
      }
    }
    const overrides = new Map(db.prepare('SELECT preference_key, mode FROM preference_overrides').all().map((row) => [row.preference_key, row.mode]));
    return Object.fromEntries(dimensions.map((dimension) => [dimension, [...values[dimension]].map(([value, weight]) => ({
      value,
      weight,
      mode: overrides.get(`${dimension}:${value}`) || 'automatic'
    })).sort((left, right) => right.weight - left.weight)]));
  }

  function setPreferenceOverride(input) {
    const key = String(input.key || '').trim();
    const mode = String(input.mode || '').trim();
    if (!key || !['automatic', 'fixed', 'reduced', 'ignored'].includes(mode)) throw new Error('偏好控制无效。');
    const updatedAt = asIso(undefined, now());
    db.prepare(`INSERT INTO preference_overrides(preference_key, mode, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(preference_key) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at`).run(key, mode, updatedAt);
    return { key, mode, updatedAt };
  }

  function getStyle() {
    const weights = { selected: 1, copied: 2, queued: 3, published: 3 };
    const replyRows = db.prepare(`SELECT s.language, s.style, s.human_tone AS humanTone, e.event_type
      FROM reply_draft_events e JOIN reply_drafts d ON d.id = e.draft_id JOIN reply_sessions s ON s.id = d.session_id`).all();
    const candidateRows = db.prepare(`SELECT c.topic, c.format, c.language, c.tone, e.event_type
      FROM candidate_events e JOIN content_candidates c ON c.id = e.candidate_id`).all();
    const feedbackRows = db.prepare(`SELECT topic, format, language, tone, performance
      FROM content_feedback_archive WHERE performance != 'pending'`).all();
    const replyEntries = preferenceEntries(replyRows, ['style', 'language', 'humanTone'], weights);
    const originalEntries = preferenceEntries(candidateRows, ['topic', 'format', 'language', 'tone'], weights);
    const feedbackEntries = (performance) => {
      const entries = preferenceEntries(
        feedbackRows.filter((row) => row.performance === performance).map((row) => ({ ...row, event_type: 'feedback' })),
        ['topic', 'format', 'language', 'tone'],
        { feedback: 1 }
      );
      return { topics: entries.topic, formats: entries.format, languages: entries.language, tones: entries.tone };
    };
    return {
      profile: getProfile(),
      originalPreferences: { topics: originalEntries.topic, formats: originalEntries.format, languages: originalEntries.language, tones: originalEntries.tone },
      archiveFeedback: { good: feedbackEntries('good'), poor: feedbackEntries('poor') },
      replyPreferences: {
        styles: replyEntries.style,
        languages: replyEntries.language,
        humanTones: replyEntries.humanTone,
        style: Object.fromEntries(replyEntries.style.map((item) => [item.value, item.weight])),
        language: Object.fromEntries(replyEntries.language.map((item) => [item.value, item.weight])),
        humanTone: Object.fromEntries(replyEntries.humanTone.map((item) => [item.value, item.weight]))
      }
    };
  }

  function lunarLabelForDate(dateKey) {
    try {
      const [year, month, day] = dateKey.split('-').map(Number);
      const lunar = Solar.fromYmd(year, month, day).getLunar();
      return `农历${lunar.getMonthInChinese()}月${lunar.getDayInChinese()}`;
    } catch {
      return null;
    }
  }

  function dashboardCalendar(tasks, expiringItems, currentTime = now()) {
    const events = [
      ...tasks.filter((task) => task.dueDate).map((task) => ({ id: `task-${task.id}`, entityId: `task:${task.id}`, date: dashboardDateKey(task.dueDate), time: null, title: task.title, type: 'task', status: task.status, action: { label: '去处理', page: 'tasks', entityId: task.id } })),
      ...expiringItems.filter((item) => item.dueDate).map((item) => ({ id: `expiring-${item.id}`, entityId: `expiring:${item.id}`, date: dashboardDateKey(item.dueDate), time: item.dueAt ? new Date(item.dueAt).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }) : null, title: item.name, type: 'expiring', status: item.reminderStatus, action: { label: '去查看', page: 'expiring', entityId: item.id } })),
    ];
    const eventDates = new Set(events.map((event) => event.date));
    const today = dashboardDateKey(currentTime);
    const todayDate = new Date(`${today}T00:00:00+08:00`);
    const days = Array.from({ length: 42 }, (_, index) => {
      const date = new Date(todayDate);
      date.setDate(date.getDate() + index - 14);
      const dateKey = dashboardDateKey(date);
      return { date: dateKey, lunarLabel: lunarLabelForDate(dateKey), hasEvents: eventDates.has(dateKey) };
    });
    return { timezone: 'Asia/Shanghai', days, events };
  }

  async function getDashboard() {
    const packs = listPacks();
    const tasks = listTasks('open');
    const expiringItems = listExpiringItems();
    const promptGeneratedAt = asIso(undefined, now());
    const contentPromptActions = packs
      .filter((pack) => pack.retentionStatus === 'active')
      .flatMap((pack) => pack.candidates
        .filter((candidate) => candidate.plannedPublishTime)
        .map((candidate) => {
          const content = String(candidate.content || '').trim();
          return {
            id: candidate.id,
            title: content.length > 60 ? `${content.slice(0, 60)}…` : content,
            reason: `已加入 ${candidate.plannedPublishTime} 发布计划`,
            date: candidate.plannedPublishTime,
            updatedAt: candidate.createdAt,
            action: { label: '去内容库', page: 'library', entityId: candidate.id }
          };
        }));
    const specialDays = { configured: false, available: false, events: [] };
    const pendingCandidateCount = packs.flatMap((pack) => pack.retentionStatus === 'active' ? pack.candidates : []).length;
    const completedTaskCount = db.prepare("SELECT COUNT(*) AS count FROM personal_tasks WHERE status = 'completed'").get().count;
    const expiredCandidateCount = packs.flatMap((pack) => pack.retentionStatus !== 'active' ? pack.candidates : []).length;
    const archivedMaterialCount = db.prepare('SELECT COUNT(*) AS count FROM materials WHERE archived_at IS NOT NULL').get().count;
    const databaseSizeBytes = fs.statSync(databasePath).size;
    const stockDatabaseSizeBytes = fs.statSync(stockDatabasePath).size;
    const backupSizeBytes = directorySize(backupDirectory);
    const frontendSizeBytes = directorySize(staticDirectory);
    const calendar = dashboardCalendar(tasks, expiringItems, promptGeneratedAt);
    const menstrualSettings = getMenstrualSettings();
    const menstrualCycles = menstrualSettings.menstrualEnabled ? listMenstrualCycles() : [];
    const menstrualMoodLogs = menstrualSettings.menstrualEnabled ? listMenstrualMoodLogs() : [];
    const menstrualPrediction = null;
    const stockAlertResult = await getDashboardStockAlerts();
    const personalizedPrompts = buildDashboardPromptCandidates({
      tasks,
      expiringItems,
      calendarEvents: calendar.events,
      menstrual: { enabled: menstrualSettings.menstrualEnabled, prediction: menstrualPrediction },
      stocks: stockAlertResult,
      content: { available: contentPromptActions.length > 0, actions: contentPromptActions },
      specialDays,
      now: promptGeneratedAt
    });
    const personalizedPrompt = personalizedPrompts[0] || null;
    return {
      profile: getProfile(),
      materialCount: materialCount(),
      contentPackCount: packs.length,
      replySessionCount: db.prepare('SELECT COUNT(*) AS count FROM reply_sessions').get().count,
      expiringCount: packs.filter((pack) => pack.retentionStatus === 'expired').length,
      recentPacks: packs.slice(0, 5),
      tasks,
      expiringItems,
      calendar,
      contentPromptActions,
      specialDays,
      stockHistory: { available: false, points: [] },
      stockAlertResult,
      personalizedPrompt,
      personalizedPrompts,
      personalizedPromptGeneratedAt: promptGeneratedAt,
      personalizedPromptTimeContext: dashboardTimeContext(promptGeneratedAt),
      privacy: menstrualSettings,
      menstrualCycles,
      menstrualMoodLogs,
      menstrualPrediction,
      personalizedSources: {
        tasks: { configured: true, available: tasks.length > 0 },
        expiring: { configured: true, available: expiringItems.length > 0 },
        calendar: { configured: true, available: calendar.events.length > 0 },
        menstrual: { configured: menstrualSettings.menstrualEnabled, available: menstrualCycles.length > 0 || Boolean(menstrualPrediction) },
        stocks: { configured: stockAlertResult.configured, available: stockAlertResult.available, status: stockAlertResult.status },
        content: { configured: true, available: contentPromptActions.length > 0 },
        specialDays: { configured: specialDays.configured, available: specialDays.available },
      },
      pendingCandidateCount,
      taskStats: { open: tasks.length, completed: completedTaskCount },
      candidateStats: { active: pendingCandidateCount, expired: expiredCandidateCount },
      materialStats: { active: materialCount(), archived: archivedMaterialCount },
      databasePath,
      databaseSizeBytes,
      stockDatabasePath,
      dataLocations: { database: databasePath, stockDatabase: stockDatabasePath, backups: backupDirectory, frontend: staticDirectory, credentials: 'SQLite credentials table (excluded from backups)' },
      storageBreakdown: [
        { key: 'sqlite', label: '工作台 SQLite', bytes: databaseSizeBytes },
        { key: 'stock-sqlite', label: '股票 SQLite', bytes: stockDatabaseSizeBytes },
        { key: 'backups', label: '加密备份', bytes: backupSizeBytes },
        { key: 'frontend', label: '工作台前端', bytes: frontendSizeBytes }
      ]
    };
  }

  async function readRawBody(request) {
    const chunks = [];
    let length = 0;
    for await (const chunk of request) {
      length += chunk.length;
      if (length > MAX_ARCHIVE_BYTES) throw new Error('归档文件过大。');
      chunks.push(chunk);
    }
    if (!length) throw new Error('归档文件为空。');
    return Buffer.concat(chunks);
  }

  async function importArchive(buffer) {
    const archive = parseXArchive(buffer);
    if (!archive.tweets.length) throw new Error('归档中没有推文。');
    const objective = buildObjectiveProfile(archive.tweets);
    const samples = [...archive.tweets]
      .sort((a, b) => (b.favoriteCount + b.retweetCount + b.replyCount) - (a.favoriteCount + a.retweetCount + a.replyCount))
      .slice(0, 20)
      .map((tweet) => ({ id: tweet.id, text: tweet.text, lang: tweet.lang, createdAt: tweet.createdAt, favoriteCount: tweet.favoriteCount, retweetCount: tweet.retweetCount, replyCount: tweet.replyCount }));
    const importId = createId();
    const timestamp = asIso(undefined, now());
    db.transaction(() => {
      db.prepare('INSERT INTO archive_imports(id, account_id, tweet_count, following_count, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(importId, archive.account?.accountId || null, archive.tweets.length, archive.following.length, timestamp);
      db.prepare('INSERT INTO archive_profiles(import_id, objective, semantic, sample_tweets, created_at) VALUES (?, ?, NULL, ?, ?)')
        .run(importId, JSON.stringify(objective), JSON.stringify(samples), timestamp);
    })();
    let semantic = null;
    if (typeof semanticExtractor === 'function') {
      try {
        semantic = await semanticExtractor({ tweets: archive.tweets, account: archive.account, profile: archive.profile, following: archive.following, objective, credentialStore });
        if (semantic) db.prepare('UPDATE archive_profiles SET semantic = ? WHERE import_id = ?').run(JSON.stringify(semantic), importId);
      } catch {
        semantic = null;
      }
    }
    return { import: { id: importId, accountId: archive.account?.accountId || null, tweetCount: archive.tweets.length, followingCount: archive.following.length }, profile: { objective, semantic, sampleTweets: samples, importedAt: timestamp } };
  }

  function getArchiveProfile() {
    const row = db.prepare('SELECT import_id, objective, semantic, sample_tweets, created_at FROM archive_profiles ORDER BY created_at DESC LIMIT 1').get();
    if (!row) return { objective: null, semantic: null, sampleTweets: [], importedAt: null, tweetCount: 0, followingCount: 0 };
    const importRow = db.prepare('SELECT tweet_count, following_count FROM archive_imports WHERE id = ?').get(row.import_id);
    return { objective: parseJson(row.objective, null), semantic: parseJson(row.semantic, null), sampleTweets: parseJson(row.sample_tweets, []), importedAt: row.created_at, tweetCount: importRow?.tweet_count || 0, followingCount: importRow?.following_count || 0 };
  }

  function confirmArchiveProfile(input) {
    const current = getProfile();
    const fields = ['identity', 'audience', 'tone', 'perspective'];
    const updates = {};
    for (const field of fields) {
      if (input[field] === undefined || input[field] === null) continue;
      updates[field] = String(input[field]).trim();
    }
    if (!Object.keys(updates).length) throw new Error('没有需要确认的语义项。');
    return setProfile({ ...current, ...updates, updatedAt: null });
  }

  function runMaintenance(currentTime = now()) {
    retentionNow = currentTime;
    const purgeBefore = new Date(currentTime.getTime() - (RETENTION_DAYS + EXPIRY_GRACE_DAYS) * 86400000).toISOString();
    const packs = db.prepare('SELECT id FROM content_packs WHERE created_at <= ?').all(purgeBefore);
    const sessions = db.prepare('SELECT id FROM reply_sessions WHERE created_at <= ?').all(purgeBefore);
    const remove = db.transaction(() => {
      db.prepare('DELETE FROM content_packs WHERE created_at <= ?').run(purgeBefore);
      db.prepare('DELETE FROM reply_sessions WHERE created_at <= ?').run(purgeBefore);
    });
    remove();
    return { purgedContentPacks: packs.length, purgedReplySessions: sessions.length };
  }

  function snapshotTables(schema, excluded = []) {
    const excludedSet = new Set(excluded);
    const tables = db.prepare(`SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all()
      .map(({ name }) => name)
      .filter((name) => !excludedSet.has(name))
      .sort();
    return Object.fromEntries(tables.map((table) => [table, db.prepare(`SELECT * FROM ${schema}."${table}"`).all()]));
  }

  function snapshotDatabase() {
    return {
      exportedAt: now().toISOString(),
      tables: snapshotTables('main', ['extension_tokens', 'credentials']),
      stockTables: snapshotTables('stock')
    };
  }

  function exportEncryptedBackup(password) {
    stockResearch.assertIdle();
    return { createdAt: now().toISOString(), archive: encryptBackup(snapshotDatabase(), password) };
  }

  function restoreEncryptedBackup(archive, password) {
    const snapshot = decryptBackup(archive, password);
    if (!snapshot?.tables || typeof snapshot.tables !== 'object') throw new Error('备份内容无效。');
    const stockTables = stockResearch.prepareRestore({
      ...Object.fromEntries(STOCK_TABLES.filter((table) => Array.isArray(snapshot.tables[table])).map((table) => [table, snapshot.tables[table]])),
      ...(snapshot.stockTables && typeof snapshot.stockTables === 'object' ? snapshot.stockTables : {})
    });
    const availableTables = new Set(Object.keys(snapshot.tables).filter((table) => hasTable(db, 'main', table)));
    const availableStockTables = new Set(Object.keys(stockTables).filter((table) => hasTable(db, 'stock', table)));
    if (!availableTables.size && !availableStockTables.size) throw new Error('备份不包含可恢复的数据。');
    fs.writeFileSync(path.join(backupDirectory, `before-restore-${Date.now()}.json`), encryptBackup(snapshotDatabase(), password), { mode: 0o600 });
    const foreignKeysEnabled = Boolean(db.prepare('PRAGMA foreign_keys').get().foreign_keys);
    const restoreTableSet = (schema, tableNames, source) => {
      for (const table of tableNames) db.prepare(`DELETE FROM ${schema}."${table}"`).run();
      for (const table of tableNames) {
        const rows = Array.isArray(source[table]) ? source[table] : [];
        if (!rows.length) continue;
        const columns = Object.keys(rows[0]);
        const insert = db.prepare(`INSERT INTO ${schema}."${table}" (${columns.map((column) => `"${column}"`).join(', ')}) VALUES (${columns.map((column) => `@${column}`).join(', ')})`);
        for (const row of rows) insert.run(row);
      }
    };
    const restore = db.transaction(() => {
      restoreTableSet('main', availableTables, snapshot.tables);
      restoreTableSet('stock', availableStockTables, stockTables);
      const foreignKeyViolations = db.prepare('PRAGMA foreign_key_check').all();
      if (foreignKeyViolations.length) throw new Error('备份恢复后存在数据关联错误。');
    });
    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      restore();
    } finally {
      if (foreignKeysEnabled) db.exec('PRAGMA foreign_keys = ON;');
    }
    return { restoredAt: now().toISOString(), tableCount: availableTables.size + availableStockTables.size };
  }

  const {
    listOverseasItems, createOverseasItem, updateOverseasItem, deleteOverseasItem
  } = createOverseasService({ db, now });

  function sendJson(response, status, payload) {
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
    if (response.extensionOrigin) Object.assign(headers, { 'Access-Control-Allow-Origin': response.extensionOrigin, 'Access-Control-Allow-Headers': 'Authorization, Content-Type', Vary: 'Origin' });
    response.writeHead(status, headers);
    response.end(JSON.stringify(payload));
  }
  function serveStatic(pathname, response) {
    if (!staticDirectory) return sendJson(response, 404, { error: '接口不存在。' });
    const requestedPath = pathname === '/' ? 'index.html' : pathname.slice(1);
    const resolved = path.resolve(staticDirectory, requestedPath);
    const filePath = resolved.startsWith(`${staticDirectory}${path.sep}`) || resolved === staticDirectory
      ? resolved
      : path.join(staticDirectory, 'index.html');
    const fallback = fs.existsSync(filePath) && fs.statSync(filePath).isFile() ? filePath : path.join(staticDirectory, 'index.html');
    if (!fs.existsSync(fallback)) return sendJson(response, 404, { error: '本地工作台尚未构建。' });
    const contentTypes = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8' };
    const immutable = /^\/assets\/[\w.-]+-[\w-]{8,}\.(js|css)$/.test(pathname) && fallback === resolved;
    response.writeHead(200, { 'Content-Type': contentTypes[path.extname(fallback)] || 'application/octet-stream', 'Cache-Control': immutable ? 'private, max-age=31536000, immutable' : 'no-store' });
    response.end(fs.readFileSync(fallback));
  }

  async function parseRequest(request) {
    const chunks = [];
    let length = 0;
    for await (const chunk of request) {
      length += chunk.length;
      if (length > MAX_BODY_BYTES) throw new Error('请求内容过大。');
      chunks.push(chunk);
    }
    if (!chunks.length) return {};
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new Error('请求必须是 JSON。');
    }
  }

  const assistant = createAssistant(credentialStore, options.assistantTransport);
  const search = createSearch(db);
  const systemStatus = createSystemStatus({ db, dataDirectory, listSchedules, runtime: options.runtime });

  async function handle(request, response) {
    const url = new URL(request.url, 'http://127.0.0.1');
    const { pathname } = url;
    const origin = request.headers.origin;
    if (origin?.startsWith('chrome-extension://')) response.extensionOrigin = origin;
    try {
      if (request.method === 'OPTIONS' && response.extensionOrigin) {
        response.writeHead(204, { 'Access-Control-Allow-Origin': response.extensionOrigin, 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS', Vary: 'Origin' });
        return response.end();
      }
      if (request.method === 'GET' && pathname === '/v1/health') return sendJson(response, 200, { ok: true });
      if (request.method === 'GET' && pathname === '/v1/pairing-code') return sendJson(response, 200, pairingCode());
      if (request.method === 'POST' && pathname === '/v1/pairings') return sendJson(response, 201, createExtensionToken(origin, (await parseRequest(request)).code));
      if (!isAuthorizedExtension(request)) return sendJson(response, 401, { error: '本机服务未配对或访问令牌已失效。' });
      if (pathname.startsWith('/v1/assistant/')) {
        if (response.extensionOrigin || ['cross-site', 'same-site'].includes(request.headers['sec-fetch-site'])) {
          return sendJson(response, 403, { error: '仅限工作台页面访问。' });
        }
        if (request.method === 'GET' && pathname === '/v1/assistant/status') {
          return sendJson(response, 200, await assistant.status());
        }
        if (request.method === 'POST' && pathname === '/v1/assistant/generate') {
          if (request.headers['x-workbench-action'] !== 'generate') return sendJson(response, 403, { error: '请在助手中确认发送。' });
          return sendJson(response, 200, await assistant.generate(await parseRequest(request)));
        }
      }
      if (pathname === '/v1/search' || pathname.startsWith('/v1/system/')) {
        if (response.extensionOrigin || request.headers['sec-fetch-site'] === 'cross-site') {
          return sendJson(response, 403, { error: '仅限工作台页面访问。' });
        }
        if (request.method === 'POST' && pathname === '/v1/search') {
          return sendJson(response, 200, { results: search(await parseRequest(request)) });
        }
        if (request.method === 'GET' && pathname === '/v1/system/status') return sendJson(response, 200, await systemStatus());
        if (request.method === 'POST' && pathname === '/v1/system/check') {
          return sendJson(response, 200, {
            main: db.pragma('main.quick_check', { simple: true }) === 'ok',
            stock: db.pragma('stock.quick_check', { simple: true }) === 'ok'
          });
        }
      }
      if (request.method === 'GET' && pathname === '/v1/dashboard') return sendJson(response, 200, await getDashboard());
      if (request.method === 'GET' && pathname === '/v1/materials') return sendJson(response, 200, { materials: listMaterials() });
      if (request.method === 'POST' && pathname === '/v1/materials') return sendJson(response, 201, { material: createMaterial(await parseRequest(request)) });
      if (request.method === 'GET' && pathname === '/v1/skills') return sendJson(response, 200, listSkills());
      const skillMatch = pathname.match(/^\/v1\/skills\/([^/]+)$/);
      if (skillMatch && request.method === 'PATCH') {
        let skillId;
        try {
          skillId = decodeURIComponent(skillMatch[1]);
        } catch {
          return sendJson(response, 404, { error: 'skill 不存在。' });
        }
        const result = updateSkillNote(skillId, await parseRequest(request));
        return result ? sendJson(response, 200, result) : sendJson(response, 404, { error: 'skill 不存在。' });
      }
      if (request.method === 'GET' && pathname === '/v1/model-settings') {
        return sendJson(response, 200, typeof modelSettings?.get === 'function' ? await modelSettings.get() : { configured: false });
      }
      if (request.method === 'PUT' && pathname === '/v1/model-settings') {
        if (typeof modelSettings?.set !== 'function') return sendJson(response, 503, { error: '模型配置不可用。' });
        return sendJson(response, 200, { settings: await modelSettings.set(await parseRequest(request)) });
      }
      if (request.method === 'POST' && pathname === '/v1/model-settings/discover') {
        if (typeof modelSettings?.discover !== 'function') return sendJson(response, 503, { error: '模型发现不可用。' });
        return sendJson(response, 200, await modelSettings.discover(await parseRequest(request)));
      }
      if (request.method === 'GET' && pathname === '/v1/bark-settings') {
        return sendJson(response, 200, typeof barkSettings?.get === 'function' ? await barkSettings.get() : { configured: false, serverUrl: 'https://api.day.app' });
      }
      if (request.method === 'GET' && pathname === '/v1/finnhub-settings') {
        return sendJson(response, 200, typeof finnhubSettings?.get === 'function' ? await finnhubSettings.get() : { configured: false, provider: 'Finnhub' });
      }
      if (request.method === 'PUT' && pathname === '/v1/finnhub-settings') {
        if (typeof finnhubSettings?.set !== 'function') return sendJson(response, 503, { error: 'Finnhub 配置不可用。' });
        return sendJson(response, 200, { settings: await finnhubSettings.set(await parseRequest(request)) });
      }
      if (request.method === 'POST' && pathname === '/v1/finnhub-settings/test') {
        if (typeof finnhubSettings?.test !== 'function') return sendJson(response, 503, { error: 'Finnhub 连接检测不可用。' });
        return sendJson(response, 200, await finnhubSettings.test(await parseRequest(request)));
      }
      if (request.method === 'PUT' && pathname === '/v1/bark-settings') {
        if (typeof barkSettings?.set !== 'function') return sendJson(response, 503, { error: 'Bark 配置不可用。' });
        return sendJson(response, 200, { settings: await barkSettings.set(await parseRequest(request)) });
      }
      if (request.method === 'POST' && pathname === '/v1/backups/export') {
        const input = await parseRequest(request);
        return sendJson(response, 201, exportEncryptedBackup(input.password));
      }
      if (request.method === 'POST' && pathname === '/v1/archive-profile/confirm') {
        return sendJson(response, 200, { profile: confirmArchiveProfile(await parseRequest(request)) });
      }
      if (request.method === 'POST' && pathname === '/v1/backups/restore') {
        const input = await parseRequest(request);
        if (input.confirmation !== 'RESTORE') return sendJson(response, 400, { error: '恢复操作必须输入 RESTORE 确认。' });
        return sendJson(response, 200, restoreEncryptedBackup(input.archive, input.password));
      }
      if (request.method === 'POST' && pathname === '/v1/archive/import') {
        const buffer = await readRawBody(request);
        return sendJson(response, 201, await importArchive(buffer));
      }
      if (request.method === 'GET' && pathname === '/v1/archive-profile') {
        return sendJson(response, 200, getArchiveProfile());
      }
      if (request.method === 'GET' && pathname === '/v1/profile') return sendJson(response, 200, { profile: getProfile() });
      if (request.method === 'PUT' && pathname === '/v1/profile') return sendJson(response, 200, { profile: setProfile(await parseRequest(request)) });
      if (request.method === 'PUT' && pathname === '/v1/preference-overrides') return sendJson(response, 200, { preference: setPreferenceOverride(await parseRequest(request)) });
      if (request.method === 'GET' && pathname === '/v1/github-stars-settings') {
        try {
          const settings = await githubStarsSettings.get();
          return sendJson(response, 200, { settings: { configured: Boolean(settings?.configured) } });
        } catch {
          return sendJson(response, 400, { error: '无法读取 GitHub Stars 配置。' });
        }
      }
      if (request.method === 'PUT' && pathname === '/v1/github-stars-settings') {
        try {
          await githubStarsSettings.set(await parseRequest(request));
          githubStarsPreviews.clear();
          return sendJson(response, 200, { settings: { configured: true } });
        } catch {
          return sendJson(response, 400, { error: '无法保存 GitHub Stars 配置。' });
        }
      }
      if (request.method === 'DELETE' && pathname === '/v1/github-stars-settings') {
        try {
          await githubStarsSettings.clear();
          githubStarsPreviews.clear();
          return sendJson(response, 200, { settings: { configured: false } });
        } catch {
          return sendJson(response, 400, { error: '无法清除 GitHub Stars 配置。' });
        }
      }
      if (request.method === 'POST' && pathname === '/v1/programming-records/github-stars/preview') {
        return sendJson(response, 200, await previewGitHubStarsImport());
      }
      if (request.method === 'POST' && pathname === '/v1/programming-records/github-stars/import') {
        return sendJson(response, 200, confirmGitHubStarsImport(await parseRequest(request)));
      }
      if (request.method === 'GET' && pathname === '/v1/programming-records/categories') {
        return sendJson(response, 200, { categories: listProgrammingRecordCategories() });
      }
      if (request.method === 'POST' && pathname === '/v1/programming-records/categories') {
        return sendJson(response, 201, { category: createProgrammingRecordCategory(await parseRequest(request)) });
      }
      const programmingRecordCategoryMatch = pathname.match(/^\/v1\/programming-records\/categories\/([^/]+)$/);
      if (programmingRecordCategoryMatch && request.method === 'PATCH') {
        const category = updateProgrammingRecordCategory(programmingRecordCategoryMatch[1], await parseRequest(request));
        return category ? sendJson(response, 200, { category }) : sendJson(response, 404, { error: '分类不存在。' });
      }
      if (request.method === 'GET' && pathname === '/v1/programming-records') {
        const categoryIds = String(url.searchParams.get('categoryIds') || '').split(',').map((id) => id.trim()).filter(Boolean);
        return sendJson(response, 200, listProgrammingRecords({
          query: url.searchParams.get('query') || '',
          categoryIds,
          status: url.searchParams.get('status') || 'active',
          unclassified: url.searchParams.get('unclassified') === 'true',
          sort: url.searchParams.get('sort') || 'updatedAt',
          page: url.searchParams.get('page'),
          pageSize: url.searchParams.get('pageSize')
        }));
      }
      if (request.method === 'POST' && pathname === '/v1/programming-records/capture') {
        const result = await captureProgrammingRecord(await parseRequest(request));
        return result.existingRecord
          ? sendJson(response, 409, { error: '该地址已经存在。', existingRecord: result.existingRecord })
          : sendJson(response, 200, result);
      }
      if (request.method === 'POST' && pathname === '/v1/programming-records') {
        const result = createProgrammingRecord(await parseRequest(request));
        return result.existingRecord
          ? sendJson(response, 409, { error: '该地址已经存在。', existingRecord: result.existingRecord })
          : sendJson(response, 201, result);
      }
      const programmingRecordMatch = pathname.match(/^\/v1\/programming-records\/([^/]+)$/);
      if (programmingRecordMatch && request.method === 'GET') {
        const record = getProgrammingRecord(programmingRecordMatch[1]);
        return record ? sendJson(response, 200, { record }) : sendJson(response, 404, { error: '编程记录不存在。' });
      }
      if (programmingRecordMatch && request.method === 'PATCH') {
        const result = updateProgrammingRecord(programmingRecordMatch[1], await parseRequest(request));
        if (!result) return sendJson(response, 404, { error: '编程记录不存在。' });
        return result.existingRecord
          ? sendJson(response, 409, { error: '该地址已经存在。', existingRecord: result.existingRecord })
          : sendJson(response, 200, result);
      }
      if (programmingRecordMatch && request.method === 'DELETE') return deleteProgrammingRecord(programmingRecordMatch[1]) ? sendJson(response, 204, {}) : sendJson(response, 404, { error: '编程记录不存在。' });
      if (request.method === 'GET' && pathname === '/v1/overseas-items') return sendJson(response, 200, { items: listOverseasItems() });
      if (request.method === 'POST' && pathname === '/v1/overseas-items') return sendJson(response, 201, { item: createOverseasItem(await parseRequest(request)) });
      const overseasItemMatch = pathname.match(/^\/v1\/overseas-items\/([^/]+)$/);
      if (overseasItemMatch && request.method === 'PATCH') {
        const item = updateOverseasItem(overseasItemMatch[1], await parseRequest(request));
        return item ? sendJson(response, 200, { item }) : sendJson(response, 404, { error: '出海服务不存在。' });
      }
      if (overseasItemMatch && request.method === 'DELETE') return deleteOverseasItem(overseasItemMatch[1])
        ? sendJson(response, 204, {})
        : sendJson(response, 404, { error: '出海服务不存在。' });
      if (request.method === 'GET' && pathname === '/v1/expiring-items') return sendJson(response, 200, { items: listExpiringItems() });
      if (request.method === 'POST' && pathname === '/v1/expiring-items') return sendJson(response, 201, { item: createExpiringItem(await parseRequest(request)) });
      const expiringItemMatch = pathname.match(/^\/v1\/expiring-items\/([^/]+)$/);
      if (expiringItemMatch && request.method === 'PATCH') {
        const item = updateExpiringItem(expiringItemMatch[1], await parseRequest(request));
        return item ? sendJson(response, 200, { item }) : sendJson(response, 404, { error: '到期项不存在。' });
      }
      if (expiringItemMatch && request.method === 'DELETE') return deleteExpiringItem(expiringItemMatch[1]) ? sendJson(response, 204, {}) : sendJson(response, 404, { error: '到期项不存在。' });
      const expiringTestMatch = pathname.match(/^\/v1\/expiring-items\/([^/]+)\/test$/);
      if (request.method === 'POST' && expiringTestMatch) {
        const result = await testExpiringReminder(expiringTestMatch[1]);
        return result ? sendJson(response, 200, { result }) : sendJson(response, 404, { error: '到期项不存在。' });
      }
      const expiringConfirmMatch = pathname.match(/^\/v1\/expiring-items\/([^/]+)\/confirm$/);
      if (request.method === 'POST' && expiringConfirmMatch) {
        const item = confirmExpiringItem(expiringConfirmMatch[1]);
        return item ? sendJson(response, 200, { item }) : sendJson(response, 404, { error: '到期项不存在。' });
      }
      if (request.method === 'GET' && pathname === '/v1/menstrual-settings') return sendJson(response, 200, { settings: getMenstrualSettings() });
      if (request.method === 'PUT' && pathname === '/v1/menstrual-settings') return sendJson(response, 200, { settings: setMenstrualSettings(await parseRequest(request)) });
      if (request.method === 'GET' && pathname === '/v1/menstrual-cycles') return sendJson(response, 200, { cycles: listMenstrualCycles() });
      if (request.method === 'POST' && pathname === '/v1/menstrual-cycles') return sendJson(response, 201, { cycle: createMenstrualCycle(await parseRequest(request)) });
      const menstrualCycleMatch = pathname.match(/^\/v1\/menstrual-cycles\/([^/]+)$/);
      if (menstrualCycleMatch && request.method === 'PATCH') {
        const cycle = updateMenstrualCycle(menstrualCycleMatch[1], await parseRequest(request));
        return cycle ? sendJson(response, 200, { cycle }) : sendJson(response, 404, { error: '经期记录不存在。' });
      }
      if (menstrualCycleMatch && request.method === 'DELETE') return deleteMenstrualCycle(menstrualCycleMatch[1]) ? sendJson(response, 204, {}) : sendJson(response, 404, { error: '经期记录不存在。' });
      if (request.method === 'GET' && pathname === '/v1/menstrual-mood-logs') return sendJson(response, 200, { logs: listMenstrualMoodLogs() });
      if (request.method === 'POST' && pathname === '/v1/menstrual-mood-logs') return sendJson(response, 201, { log: createMenstrualMoodLog(await parseRequest(request)) });
      const menstrualMoodLogMatch = pathname.match(/^\/v1\/menstrual-mood-logs\/([^/]+)$/);
      if (menstrualMoodLogMatch && request.method === 'PATCH') {
        const moodLog = updateMenstrualMoodLog(menstrualMoodLogMatch[1], await parseRequest(request));
        return moodLog ? sendJson(response, 200, { log: moodLog }) : sendJson(response, 404, { error: '情绪记录不存在。' });
      }
      if (menstrualMoodLogMatch && request.method === 'DELETE') return deleteMenstrualMoodLog(menstrualMoodLogMatch[1]) ? sendJson(response, 204, {}) : sendJson(response, 404, { error: '情绪记录不存在。' });
      if (request.method === 'GET' && pathname === '/v1/tasks') return sendJson(response, 200, { tasks: listTasks(url.searchParams.get('status') || 'open') });
      if (request.method === 'POST' && pathname === '/v1/tasks') return sendJson(response, 201, { task: createTask(await parseRequest(request)) });
      const taskMatch = pathname.match(/^\/v1\/tasks\/([^/]+)$/);
      if (taskMatch && request.method === 'PATCH') {
        const task = updateTask(taskMatch[1], await parseRequest(request));
        return task ? sendJson(response, 200, { task }) : sendJson(response, 404, { error: '待办不存在。' });
      }
      if (taskMatch && request.method === 'DELETE') return deleteTask(taskMatch[1]) ? sendJson(response, 204, {}) : sendJson(response, 404, { error: '待办不存在。' });
      if (request.method === 'POST' && pathname === '/v1/kindle/sync') return sendJson(response, 200, await kindleSync(await parseRequest(request)));
      if (request.method === 'GET' && pathname === '/v1/stock-entry-plans') return sendJson(response, 200, { plans: listStockEntryPlans() });
      if (request.method === 'POST' && pathname === '/v1/stock-entry-plans/refresh-market-data') return sendJson(response, 200, await refreshStockEntryPlanMarketData());
      if (request.method === 'POST' && pathname === '/v1/stock-entry-plans') return sendJson(response, 201, { plan: createStockEntryPlan(await parseRequest(request)) });
      const stockEntryPlanMatch = pathname.match(/^\/v1\/stock-entry-plans\/([^/]+)$/);
      const stockEntryPlanOpenMatch = pathname.match(/^\/v1\/stock-entry-plans\/([^/]+)\/open-position$/);
      if (stockEntryPlanOpenMatch && request.method === 'POST') {
        const result = await moveStockEntryPlanToPosition(stockEntryPlanOpenMatch[1], await parseRequest(request));
        return result ? sendJson(response, 201, result) : sendJson(response, 404, { error: '待开仓股票不存在。' });
      }
      if (stockEntryPlanMatch && request.method === 'PATCH') {
        const plan = updateStockEntryPlan(stockEntryPlanMatch[1], await parseRequest(request));
        return plan ? sendJson(response, 200, { plan }) : sendJson(response, 404, { error: '待开仓股票不存在。' });
      }
      if (stockEntryPlanMatch && request.method === 'DELETE') return deleteStockEntryPlan(stockEntryPlanMatch[1]) ? sendJson(response, 204, {}) : sendJson(response, 404, { error: '待开仓股票不存在。' });
      if (pathname === '/v1/stock-research' || pathname.startsWith('/v1/stock-research/')) return await stockResearch.handle({ request, pathname, url, response, sendJson, parseRequest });
      if (request.method === 'GET' && pathname === '/v1/stock-settings') return sendJson(response, 200, { settings: getStockSettings() });
      if (request.method === 'PUT' && pathname === '/v1/stock-settings') return sendJson(response, 200, { settings: setStockSettings(await parseRequest(request)) });
      if (request.method === 'GET' && pathname === '/v1/stock-positions') return sendJson(response, 200, { positions: listStockPositions() });
      if (request.method === 'GET' && pathname === '/v1/stock-sold-positions') return sendJson(response, 200, { soldPositions: listStockSoldPositions() });
      if (request.method === 'GET' && pathname === '/v1/stock-deposits') return sendJson(response, 200, { deposits: listStockDeposits() });
      if (request.method === 'POST' && pathname === '/v1/stock-deposits') return sendJson(response, 201, { deposit: createStockDeposit(await parseRequest(request)) });
      if (request.method === 'POST' && pathname === '/v1/stock-positions/refresh-prices') return sendJson(response, 200, await refreshStockPrices(await parseRequest(request)));
      if (request.method === 'POST' && pathname === '/v1/stock-positions') return sendJson(response, 201, { position: await createStockPosition(await parseRequest(request)) });
      const stockPositionSellMatch = pathname.match(/^\/v1\/stock-positions\/([^/]+)\/sell$/);
      if (stockPositionSellMatch && request.method === 'POST') {
        const result = sellStockPosition(stockPositionSellMatch[1], await parseRequest(request));
        return result ? sendJson(response, 201, result) : sendJson(response, 404, { error: '持仓不存在。' });
      }
      const stockPositionMatch = pathname.match(/^\/v1\/stock-positions\/([^/]+)$/);
      if (stockPositionMatch && request.method === 'PATCH') {
        const position = updateStockPosition(stockPositionMatch[1], await parseRequest(request));
        return position ? sendJson(response, 200, { position }) : sendJson(response, 404, { error: '持仓不存在。' });
      }
      if (stockPositionMatch && request.method === 'DELETE') return deleteStockPosition(stockPositionMatch[1]) ? sendJson(response, 204, {}) : sendJson(response, 404, { error: '持仓不存在。' });
      if (request.method === 'GET' && pathname === '/v1/stock-symbols') return sendJson(response, 200, { symbols: listStockSymbols() });
      if (request.method === 'GET' && pathname === '/v1/stock-market/alerts') return sendJson(response, 200, { rules: getStockAlertRules() });
      if (request.method === 'PUT' && pathname === '/v1/stock-market/alerts') return sendJson(response, 200, { rules: setStockAlertRules(await parseRequest(request)) });
      if (request.method === 'GET' && pathname === '/v1/stock-market') {
        const symbols = String(url.searchParams.get('symbols') || '').split(',');
        return sendJson(response, 200, await getStockMarketQuotes(symbols));
      }
      if (request.method === 'GET' && pathname === '/v1/stock-events') return sendJson(response, 200, await getStockEvents());
      if (request.method === 'GET' && pathname === '/v1/prompts') {
        return sendJson(response, 200, listPrompts({
          query: url.searchParams.get('query') || '',
          category: url.searchParams.get('category') || '',
          status: url.searchParams.get('status') || 'all',
          kind: url.searchParams.get('kind') || 'all'
        }));
      }
      if (request.method === 'POST' && pathname === '/v1/prompts') return sendJson(response, 201, { prompt: createPrompt(await parseRequest(request)) });
      const promptMatch = pathname.match(/^\/v1\/prompts\/([^/]+)$/);
      if (promptMatch && request.method === 'GET') {
        const prompt = getPrompt(promptMatch[1]);
        return prompt ? sendJson(response, 200, { prompt }) : sendJson(response, 404, { error: '提示词不存在。' });
      }
      if (promptMatch && request.method === 'PATCH') {
        const prompt = updatePrompt(promptMatch[1], await parseRequest(request));
        return prompt ? sendJson(response, 200, { prompt }) : sendJson(response, 404, { error: '提示词不存在。' });
      }
      if (promptMatch && request.method === 'DELETE') return deletePrompt(promptMatch[1])
        ? sendJson(response, 204, {})
        : sendJson(response, 404, { error: '提示词不存在。' });
      if (request.method === 'POST' && pathname === '/v1/daily-tweets/generate') {
        if (typeof tweetGenerator !== 'function') return sendJson(response, 503, { error: '推文生成服务尚未配置。' });
        const input = await parseRequest(request);
        const prompt = getPrompt(String(input.promptId || '').trim());
        if (!prompt || prompt.kind !== 'full') throw new Error('请选择一条完整提示词。');
        if (!prompt.enabled) throw new Error('所选提示词已停用，请先启用后再生成。');
        const result = await tweetGenerator({ ...input, prompt, credentialStore });
        return sendJson(response, 201, { result: { ...result, promptId: prompt.id, promptTitle: prompt.title } });
      }
      if (request.method === 'POST' && pathname === '/v1/daily-tweets/remix') {
        if (typeof tweetGenerator !== 'function') return sendJson(response, 503, { error: '推文生成服务尚未配置。' });
        const input = await parseRequest(request);
        const result = await tweetGenerator({ ...input, credentialStore });
        return sendJson(response, 201, { result: { ...result, promptTitle: '推文二创' } });
      }
      if (request.method === 'GET' && pathname === '/v1/style') return sendJson(response, 200, getStyle());
      if (request.method === 'GET' && pathname === '/v1/schedules') return sendJson(response, 200, { schedules: listSchedules() });
      const scheduleMatch = pathname.match(/^\/v1\/schedules\/([0-6])$/);
      if (request.method === 'PUT' && scheduleMatch) {
        return sendJson(response, 200, { schedule: setSchedule({ ...(await parseRequest(request)), weekday: Number(scheduleMatch[1]) }) });
      }
      if (request.method === 'POST' && pathname === '/v1/generation-runs') {
        if (typeof generator !== 'function') return sendJson(response, 503, { error: '模型服务尚未配置。' });
        const input = await parseRequest(request);
        return sendJson(response, 201, { pack: await runManualGeneration(generator, now(), input.operatingDate) });
      }
      if (request.method === 'GET' && pathname === '/v1/content-packs') return sendJson(response, 200, { packs: listPacks(Object.fromEntries(url.searchParams)) });
      if (request.method === 'POST' && pathname === '/v1/content-packs') return sendJson(response, 201, { pack: createContentPack(await parseRequest(request)) });
      if (request.method === 'GET' && pathname === '/v1/content-feedback-archive') return sendJson(response, 200, { entries: listContentFeedbackArchive() });
      const packMatch = pathname.match(/^\/v1\/content-packs\/([^/]+)$/);
      if (request.method === 'GET' && packMatch) {
        const pack = getPack(packMatch[1]);
        return pack ? sendJson(response, 200, { pack }) : sendJson(response, 404, { error: '内容包不存在。' });
      }
      if (request.method === 'POST' && pathname === '/v1/reply-sessions') return sendJson(response, 201, { session: createReplySession(await parseRequest(request)) });
      const candidatePlanMatch = pathname.match(/^\/v1\/content-candidates\/([^/]+)\/publication-plan$/);
      if (request.method === 'PUT' && candidatePlanMatch) {
        const candidate = setCandidatePublicationPlan(candidatePlanMatch[1], (await parseRequest(request)).plannedPublishTime);
        return candidate ? sendJson(response, 200, { candidate }) : sendJson(response, 404, { error: '内容候选不存在。' });
      }
      const candidateArchiveMatch = pathname.match(/^\/v1\/content-candidates\/([^/]+)\/archive$/);
      if (request.method === 'POST' && candidateArchiveMatch) {
        const entry = archiveCandidateCopy(candidateArchiveMatch[1]);
        return entry ? sendJson(response, 201, { entry }) : sendJson(response, 404, { error: '内容候选不存在。' });
      }
      const contentFeedbackMatch = pathname.match(/^\/v1\/content-feedback-archive\/([^/]+)$/);
      if (request.method === 'PUT' && contentFeedbackMatch) {
        const entry = setContentFeedbackPerformance(contentFeedbackMatch[1], (await parseRequest(request)).performance);
        return entry ? sendJson(response, 200, { entry }) : sendJson(response, 404, { error: '归档内容不存在。' });
      }
      const candidateEventMatch = pathname.match(/^\/v1\/content-candidates\/([^/]+)\/events$/);
      if (request.method === 'POST' && candidateEventMatch) {
        const event = createCandidateEvent(candidateEventMatch[1], (await parseRequest(request)).type);
        return event ? sendJson(response, 201, { event }) : sendJson(response, 404, { error: '内容候选不存在。' });
      }
      if (request.method === 'GET' && pathname === '/v1/reply-sessions') return sendJson(response, 200, { sessions: db.prepare('SELECT id FROM reply_sessions ORDER BY created_at DESC').all().map(({ id }) => getReplySession(id)) });
      const replyEventMatch = pathname.match(/^\/v1\/reply-drafts\/([^/]+)\/events$/);
      if (request.method === 'POST' && replyEventMatch) {
        const event = createReplyDraftEvent(replyEventMatch[1], (await parseRequest(request)).type);
        return event ? sendJson(response, 201, { event }) : sendJson(response, 404, { error: '回复草稿不存在。' });
      }
      if (request.method === 'GET' && !pathname.startsWith('/v1/')) return serveStatic(pathname, response);
      return sendJson(response, 404, { error: '接口不存在。' });
    } catch (error) {
      return sendJson(response, 400, { error: error.message || '请求失败。' });
    }
  }

  return {
    async listen(port = 4318, host = '127.0.0.1') {
      if (server) throw new Error('服务已经启动。');
      server = http.createServer(handle);
      await new Promise((resolve) => server.listen(port, host, resolve));
      return server.address();
    },
    async close() {
      if (server) await new Promise((resolve) => server.close(resolve));
      db.exec('DETACH DATABASE stock');
      db.close();
    },
    runMaintenance,
    runDueSchedules,
    rolloverExpiringItems,
    runExpiringReminders,
    runManualGeneration,
    setSchedule,
    listSchedules,
    createContentPack,
    setCandidatePublicationPlan,
    archiveCandidateCopy,
    listContentFeedbackArchive,
    setContentFeedbackPerformance,
    getStyle,
    runKindleSync: kindleSync
  };
}

module.exports = { createContentHub, EXPIRY_GRACE_DAYS, RETENTION_DAYS };
