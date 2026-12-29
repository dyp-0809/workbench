const { createId, asIso, parseJson, normalizePromptText } = require('./shared');

function createPromptsService({ db, now }) {
  function normalizePromptTags(value) {
    const values = Array.isArray(value) ? value : String(value ?? '').split(/[、,，\n]/);
    const tags = [];
    const seen = new Set();
    for (const item of values) {
      const tag = normalizePromptText(item, 100);
      const key = tag.toLocaleLowerCase();
      if (!tag || seen.has(key)) continue;
      seen.add(key);
      tags.push(tag);
    }
    return tags.slice(0, 30);
  }

  function mapPrompt(row) {
    return {
      id: row.id,
      kind: row.kind === 'short' ? 'short' : 'full',
      title: row.title,
      category: row.category,
      content: row.content,
      notes: row.notes,
      tags: parseJson(row.tags, []),
      enabled: Boolean(row.enabled),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  function getPrompt(id) {
    const row = db.prepare('SELECT * FROM prompts WHERE id = ?').get(id);
    return row ? mapPrompt(row) : null;
  }
  function listPrompts(filters = {}) {
    const status = ['active', 'disabled'].includes(filters.status) ? filters.status : 'all';
    const kind = ['full', 'short'].includes(filters.kind) ? filters.kind : 'all';
    const conditions = [];
    const values = [];
    if (kind !== 'all') {
      conditions.push('kind = ?');
      values.push(kind);
    }
    if (status !== 'all') {
      conditions.push('enabled = ?');
      values.push(status === 'active' ? 1 : 0);
    }
    const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
    const rows = db.prepare(`SELECT * FROM prompts${where} ORDER BY updated_at DESC, created_at DESC`).all(...values);
    const query = normalizePromptText(filters.query, 200).toLocaleLowerCase();
    const category = normalizePromptText(filters.category, 100);
    const prompts = rows.map(mapPrompt).filter((prompt) => {
      if (category && prompt.category !== category) return false;
      if (!query) return true;
      return [prompt.title, prompt.category, prompt.content, prompt.notes, ...prompt.tags]
        .some((value) => value.toLocaleLowerCase().includes(query));
    });
    const categories = db.prepare(`SELECT DISTINCT category FROM prompts${kind === 'all' ? '' : ' WHERE kind = ?'} ORDER BY category COLLATE NOCASE`)
      .all(...(kind === 'all' ? [] : [kind]))
      .map(({ category: name }) => name);
    return { prompts, categories };
  }

  function createPrompt(input = {}) {
    const kind = input.kind === 'short' ? 'short' : 'full';
    const title = normalizePromptText(input.title, 200);
    const content = normalizePromptText(input.content, kind === 'short' ? 2_000 : 20_000);
    if (!title || !content) throw new Error('提示词名称和正文不能为空。');
    const timestamp = asIso(undefined, now());
    const prompt = {
      id: createId(),
      kind,
      title,
      category: normalizePromptText(input.category, 100) || '未分类',
      content,
      notes: normalizePromptText(input.notes, 2_000),
      tags: normalizePromptTags(input.tags),
      enabled: input.enabled !== false,
      createdAt: timestamp,
      updatedAt: timestamp
    };
    db.prepare(`INSERT INTO prompts(id, kind, title, category, content, notes, tags, enabled, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(prompt.id, prompt.kind, prompt.title, prompt.category, prompt.content, prompt.notes, JSON.stringify(prompt.tags), Number(prompt.enabled), timestamp, timestamp);
    return getPrompt(prompt.id);
  }

  function updatePrompt(id, input = {}) {
    const existing = getPrompt(id);
    if (!existing) return null;
    const kind = input.kind === undefined ? existing.kind : input.kind === 'short' ? 'short' : 'full';
    const prompt = {
      ...existing,
      kind,
      title: input.title === undefined ? existing.title : normalizePromptText(input.title, 200),
      category: input.category === undefined ? existing.category : normalizePromptText(input.category, 100) || '未分类',
      content: input.content === undefined ? existing.content : normalizePromptText(input.content, kind === 'short' ? 2_000 : 20_000),
      notes: input.notes === undefined ? existing.notes : normalizePromptText(input.notes, 2_000),
      tags: input.tags === undefined ? existing.tags : normalizePromptTags(input.tags),
      enabled: input.enabled === undefined ? existing.enabled : Boolean(input.enabled)
    };
    if (!prompt.title || !prompt.content) throw new Error('提示词名称和正文不能为空。');
    const updatedAt = asIso(undefined, now());
    db.prepare(`UPDATE prompts SET kind = ?, title = ?, category = ?, content = ?, notes = ?, tags = ?, enabled = ?, updated_at = ?
      WHERE id = ?`)
      .run(prompt.kind, prompt.title, prompt.category, prompt.content, prompt.notes, JSON.stringify(prompt.tags), Number(prompt.enabled), updatedAt, id);
    return getPrompt(id);
  }

  function deletePrompt(id) {
    return db.prepare('DELETE FROM prompts WHERE id = ?').run(id).changes > 0;
  }

  return {
    listPrompts, createPrompt, getPrompt, updatePrompt, deletePrompt
  };
}

module.exports = { createPromptsService };
