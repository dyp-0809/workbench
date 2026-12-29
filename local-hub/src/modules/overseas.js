const { createId, asIso, normalizePromptText } = require('./shared');

function createOverseasService({ db, now }) {
  function normalizeOverseasItem(input = {}, existing = {}) {
    const type = input.type === undefined ? existing.type : normalizePromptText(input.type, 20);
    if (!['vpn', 'sim', 'finance'].includes(type)) throw new Error('出海服务类型无效。');
    const name = input.name === undefined ? existing.name : normalizePromptText(input.name, 120);
    if (!name) throw new Error('名称不能为空。');
    const date = (value, field) => {
      if (value === undefined) return existing[field] || null;
      if (value === null || value === '') return null;
      const normalized = normalizePromptText(value, 40);
      if (Number.isNaN(new Date(normalized).getTime())) throw new Error(`${field} 日期无效。`);
      return normalized;
    };
    const owned = input.owned === undefined ? Boolean(existing.owned) : input.owned;
    if (typeof owned !== 'boolean') throw new Error('持有状态必须是布尔值。');
    const cardColor = input.cardColor === undefined ? (existing.card_color || null) : normalizePromptText(input.cardColor, 20);
    if (cardColor && !['primary', 'info', 'success', 'warning'].includes(cardColor)) throw new Error('银行卡颜色无效。');
    return {
      type, name,
      url: input.url === undefined ? (existing.url || '') : normalizePromptText(input.url, 1000),
      areaCode: input.areaCode === undefined ? (existing.area_code || '') : normalizePromptText(input.areaCode, 20),
      phoneNumber: input.phoneNumber === undefined ? (existing.phone_number || '') : normalizePromptText(input.phoneNumber, 80),
      purchasedAt: date(input.purchasedAt, 'purchased_at'),
      planDetails: input.planDetails === undefined ? (existing.plan_details || '') : normalizePromptText(input.planDetails, 2000),
      expiresAt: date(input.expiresAt, 'expires_at'),
      notes: input.notes === undefined ? (existing.notes || '') : normalizePromptText(input.notes, 2000),
      purpose: input.purpose === undefined ? (existing.purpose || '') : normalizePromptText(input.purpose, 500),
      owned,
      cardColor: type === 'finance' ? cardColor : null
    };
  }

  function mapOverseasItem(row) {
    return {
      id: row.id, type: row.type, name: row.name, url: row.url, areaCode: row.area_code,
      phoneNumber: row.phone_number, purchasedAt: row.purchased_at, planDetails: row.plan_details,
      expiresAt: row.expires_at, notes: row.notes, purpose: row.purpose, owned: Boolean(row.owned), cardColor: row.card_color || 'primary',
      createdAt: row.created_at, updatedAt: row.updated_at
    };
  }

  function listOverseasItems() {
    return db.prepare('SELECT * FROM overseas_items ORDER BY type, updated_at DESC').all().map(mapOverseasItem);
  }

  function createOverseasItem(input) {
    const item = normalizeOverseasItem(input);
    if (item.type === 'finance' && !item.cardColor) item.cardColor = ['primary', 'info', 'success', 'warning'][db.prepare("SELECT COUNT(*) AS count FROM overseas_items WHERE type = 'finance'").get().count % 4];
    const timestamp = asIso(undefined, now());
    const record = { id: createId(), ...item, createdAt: timestamp, updatedAt: timestamp };
    db.prepare(`INSERT INTO overseas_items(
      id, type, name, url, area_code, phone_number, purchased_at, plan_details, expires_at, notes, purpose, owned, card_color, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(record.id, record.type, record.name, record.url, record.areaCode, record.phoneNumber, record.purchasedAt, record.planDetails, record.expiresAt, record.notes, record.purpose, Number(record.owned), record.cardColor, record.createdAt, record.updatedAt);
    return mapOverseasItem(db.prepare('SELECT * FROM overseas_items WHERE id = ?').get(record.id));
  }

  function updateOverseasItem(id, input) {
    const existing = db.prepare('SELECT * FROM overseas_items WHERE id = ?').get(id);
    if (!existing) return null;
    const item = normalizeOverseasItem(input, existing);
    const updatedAt = asIso(undefined, now());
    db.prepare(`UPDATE overseas_items SET type = ?, name = ?, url = ?, area_code = ?, phone_number = ?, purchased_at = ?, plan_details = ?, expires_at = ?, notes = ?, purpose = ?, owned = ?, card_color = ?, updated_at = ? WHERE id = ?`)
      .run(item.type, item.name, item.url, item.areaCode, item.phoneNumber, item.purchasedAt, item.planDetails, item.expiresAt, item.notes, item.purpose, Number(item.owned), item.cardColor, updatedAt, id);
    return mapOverseasItem(db.prepare('SELECT * FROM overseas_items WHERE id = ?').get(id));
  }

  function deleteOverseasItem(id) {
    return db.prepare('DELETE FROM overseas_items WHERE id = ?').run(id).changes > 0;
  }

  return {
    listOverseasItems, createOverseasItem, updateOverseasItem, deleteOverseasItem
  };
}

module.exports = { createOverseasService };
