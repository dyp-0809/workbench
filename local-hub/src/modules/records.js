const { createId, asIso, parseJson } = require('./shared');
const { mapGitHubRepository, parseGitHubRepositoryUrl } = require('../github-repository-capture');
const { readGitHubStarsToken } = require('../github-stars');

const GITHUB_STARS_PAGE_SIZE = 100;
const GITHUB_STARS_PREVIEW_TTL_MS = 30 * 60 * 1000;
const PROGRAMMING_TRACKING_PARAMETER = /^(?:utm_.+|fbclid|gclid|mc_cid|mc_eid)$/i;

function normalizeProgrammingText(value) {
  return String(value || '').trim().normalize('NFKC');
}

function normalizeProgrammingRecordUrl(value) {
  const sourceUrl = String(value || '').trim();
  if (!sourceUrl) throw new Error('记录地址不能为空。');
  let parsed;
  try {
    parsed = new URL(sourceUrl);
  } catch {
    throw new Error('记录地址必须是有效 URL。');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('记录地址只支持 http 或 https。');
  if (parsed.username || parsed.password) throw new Error('记录地址不能包含账号或密码。');
  parsed.protocol = parsed.protocol.toLowerCase();
  parsed.hostname = parsed.hostname.toLowerCase();
  if ((parsed.protocol === 'http:' && parsed.port === '80') || (parsed.protocol === 'https:' && parsed.port === '443')) parsed.port = '';
  parsed.hash = '';
  for (const key of [...parsed.searchParams.keys()]) {
    if (PROGRAMMING_TRACKING_PARAMETER.test(key)) parsed.searchParams.delete(key);
  }
  if (parsed.pathname !== '/') parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
  const githubRepository = parseGitHubRepositoryUrl(parsed);
  if (githubRepository) return { url: sourceUrl, normalizedUrl: githubRepository.normalizedUrl };
  return { url: sourceUrl, normalizedUrl: parsed.toString() };
}

function normalizeProgrammingRecordSnapshotUrl(value) {
  const sourceUrl = normalizeProgrammingText(value);
  if (!sourceUrl) return null;
  let parsed;
  try {
    parsed = new URL(sourceUrl);
  } catch {
    throw new Error('来源快照地址必须是有效 URL。');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('来源快照地址只支持 http 或 https。');
  if (parsed.username || parsed.password) throw new Error('来源快照地址不能包含账号或密码。');
  return parsed.toString();
}

function normalizeProgrammingRecordGitHubSnapshot(input, sourceCanonicalUrl = null) {
  if (input === null || input === undefined) return null;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('GitHub 来源快照无效。');
  const owner = normalizeProgrammingText(input.owner).slice(0, 100);
  const repository = normalizeProgrammingText(input.repository).slice(0, 100);
  const canonicalUrl = sourceCanonicalUrl || normalizeProgrammingRecordSnapshotUrl(input.canonicalUrl);
  const parsedRepository = canonicalUrl ? parseGitHubRepositoryUrl(canonicalUrl) : null;
  if (!owner || !repository || !parsedRepository
    || parsedRepository.owner.toLocaleLowerCase() !== owner.toLocaleLowerCase()
    || parsedRepository.repository.toLocaleLowerCase() !== repository.toLocaleLowerCase()) {
    throw new Error('GitHub 来源快照无效。');
  }
  const rawStars = input.stars;
  const stars = rawStars === null || rawStars === undefined || rawStars === ''
    ? null
    : Number(rawStars);
  if (stars !== null && (!Number.isSafeInteger(stars) || stars < 0)) throw new Error('GitHub Stars 无效。');
  const topics = [];
  const seen = new Set();
  for (const value of Array.isArray(input.topics) ? input.topics : []) {
    const name = normalizeProgrammingText(value).slice(0, 100);
    const normalizedName = name.toLocaleLowerCase();
    if (!name || seen.has(normalizedName)) continue;
    seen.add(normalizedName);
    topics.push(name);
  }
  return {
    owner,
    repository,
    language: normalizeProgrammingText(input.language).slice(0, 100),
    license: normalizeProgrammingText(input.license).slice(0, 200),
    stars,
    topics
  };
}

function githubSourceFields(snapshot) {
  const github = snapshot?.github;
  if (!github) return null;
  return {
    sourceType: 'github',
    githubOwner: github.owner,
    githubRepository: github.repository,
    stars: github.stars
  };
}

function sourceFieldsForProgrammingRecord(source, snapshot) {
  const githubFields = githubSourceFields(snapshot);
  if (githubFields) return githubFields;
  return parseGitHubRepositoryUrl(source.normalizedUrl)
    ? { sourceType: 'github', githubOwner: null, githubRepository: null, stars: null }
    : { sourceType: 'manual', githubOwner: null, githubRepository: null, stars: null };
}

function validateProgrammingRecordSourceSnapshot(source, snapshot) {
  if (!snapshot?.github) return;
  const canonical = normalizeProgrammingRecordUrl(snapshot.canonicalUrl);
  if (canonical.normalizedUrl !== source.normalizedUrl) throw new Error('GitHub 来源快照与记录地址不一致。');
}

function githubSourceTags(snapshot) {
  const github = snapshot?.github;
  return github ? [github.owner, github.language, ...github.topics].filter(Boolean) : [];
}

function normalizeProgrammingRecordSourceSnapshot(input) {
  if (input === null || input === undefined) return null;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('来源快照无效。');
  const canonicalUrl = normalizeProgrammingRecordSnapshotUrl(input.canonicalUrl);
  return {
    requestedUrl: normalizeProgrammingRecordSnapshotUrl(input.requestedUrl),
    finalUrl: normalizeProgrammingRecordSnapshotUrl(input.finalUrl),
    canonicalUrl,
    title: normalizeProgrammingText(input.title).slice(0, 500),
    summary: normalizeProgrammingText(input.summary).slice(0, 4_000),
    author: normalizeProgrammingText(input.author).slice(0, 500),
    imageUrl: normalizeProgrammingRecordSnapshotUrl(input.imageUrl),
    github: normalizeProgrammingRecordGitHubSnapshot(input.github, canonicalUrl),
    fetchedAt: input.fetchedAt ? asIso(input.fetchedAt) : null
  };
}

function createRecordsService({ db, now, captureGitHubRepository, capturePublicWebPage, githubStarsPreviews,
  githubStarsSettings, githubStarsPageFetcher }) {
  function mapProgrammingRecordCategory(row) {
    return {
      id: row.id,
      name: row.name,
      isActive: Boolean(row.is_active),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  function listProgrammingRecordCategories() {
    return db.prepare(`SELECT id, name, is_active, created_at, updated_at
      FROM programming_record_categories
      ORDER BY sort_order, name COLLATE NOCASE`).all().map(mapProgrammingRecordCategory);
  }

  function createProgrammingRecordCategory(input = {}) {
    const name = normalizeProgrammingText(input.name);
    if (!name) throw new Error('分类名称不能为空。');
    const normalizedName = name.toLocaleLowerCase();
    if (db.prepare('SELECT id FROM programming_record_categories WHERE normalized_name = ?').get(normalizedName)) {
      throw new Error('分类名称已存在。');
    }
    const timestamp = asIso(undefined, now());
    const category = {
      id: createId(),
      name,
      normalizedName,
      sortOrder: db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS value FROM programming_record_categories').get().value,
      isActive: true,
      createdAt: timestamp,
      updatedAt: timestamp
    };
    db.prepare(`INSERT INTO programming_record_categories(
      id, name, normalized_name, sort_order, is_active, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(category.id, category.name, category.normalizedName, category.sortOrder, Number(category.isActive), category.createdAt, category.updatedAt);
    return mapProgrammingRecordCategory(db.prepare('SELECT id, name, is_active, created_at, updated_at FROM programming_record_categories WHERE id = ?').get(category.id));
  }

  function updateProgrammingRecordCategory(id, input = {}) {
    const current = db.prepare('SELECT * FROM programming_record_categories WHERE id = ?').get(id);
    if (!current) return null;
    const name = input.name === undefined ? current.name : normalizeProgrammingText(input.name);
    if (!name) throw new Error('分类名称不能为空。');
    const normalizedName = name.toLocaleLowerCase();
    if (normalizedName !== current.normalized_name && db.prepare('SELECT id FROM programming_record_categories WHERE normalized_name = ?').get(normalizedName)) {
      throw new Error('分类名称已存在。');
    }
    const isActive = input.isActive === undefined ? Boolean(current.is_active) : input.isActive;
    if (typeof isActive !== 'boolean') throw new Error('分类状态必须是布尔值。');
    const updatedAt = asIso(undefined, now());
    db.prepare(`UPDATE programming_record_categories
      SET name = ?, normalized_name = ?, is_active = ?, updated_at = ?
      WHERE id = ?`).run(name, normalizedName, Number(isActive), updatedAt, id);
    return mapProgrammingRecordCategory(db.prepare('SELECT id, name, is_active, created_at, updated_at FROM programming_record_categories WHERE id = ?').get(id));
  }

  function normalizeProgrammingRecordCategoryIds(input, associatedCategoryIds = []) {
    const ids = [...new Set((Array.isArray(input) ? input : []).map((id) => String(id || '').trim()).filter(Boolean))];
    if (!ids.length) return ids;
    const placeholders = ids.map(() => '?').join(', ');
    const categories = db.prepare(`SELECT id, is_active FROM programming_record_categories WHERE id IN (${placeholders})`).all(...ids);
    if (categories.length !== ids.length) throw new Error('所选分类不存在。');
    const associated = new Set(associatedCategoryIds);
    if (categories.some((category) => !category.is_active && !associated.has(category.id))) throw new Error('不能为记录添加已停用分类。');
    return ids;
  }

  function normalizeProgrammingRecordTags(input) {
    const tags = [];
    const seen = new Set();
    for (const value of Array.isArray(input) ? input : []) {
      const name = normalizeProgrammingText(value);
      const normalizedName = name.toLocaleLowerCase();
      if (!name || seen.has(normalizedName)) continue;
      seen.add(normalizedName);
      tags.push({ name, normalizedName });
    }
    return tags;
  }

  function mergeProgrammingRecordTags(userTags, sourceSnapshot) {
    const tags = new Map();
    for (const tag of userTags) tags.set(tag.normalizedName, { ...tag, isUser: true, isGithub: false });
    for (const tag of normalizeProgrammingRecordTags(githubSourceTags(sourceSnapshot))) {
      const current = tags.get(tag.normalizedName);
      tags.set(tag.normalizedName, { ...tag, isUser: Boolean(current?.isUser), isGithub: true });
    }
    return [...tags.values()];
  }

  function replaceProgrammingRecordCategories(recordId, categoryIds) {
    db.prepare('DELETE FROM programming_record_category_links WHERE record_id = ?').run(recordId);
    const linkCategory = db.prepare('INSERT INTO programming_record_category_links(record_id, category_id) VALUES (?, ?)');
    for (const categoryId of categoryIds) linkCategory.run(recordId, categoryId);
  }

  function replaceProgrammingRecordTags(recordId, tags, timestamp) {
    db.prepare('DELETE FROM programming_record_tag_links WHERE record_id = ?').run(recordId);
    const insertTag = db.prepare(`INSERT OR IGNORE INTO programming_tags(id, name, normalized_name, created_at)
      VALUES (?, ?, ?, ?)`);
    const findTag = db.prepare('SELECT id FROM programming_tags WHERE normalized_name = ?');
    const linkTag = db.prepare(`INSERT INTO programming_record_tag_links(record_id, tag_id, is_user, is_github)
      VALUES (?, ?, ?, ?)`);
    for (const tag of tags) {
      insertTag.run(createId(), tag.name, tag.normalizedName, timestamp);
      linkTag.run(recordId, findTag.get(tag.normalizedName).id, Number(tag.isUser), Number(tag.isGithub));
    }
  }

  function programmingRecordCategoriesFor(recordId) {
    return db.prepare(`SELECT c.id, c.name, c.is_active, c.created_at, c.updated_at
      FROM programming_record_category_links link
      JOIN programming_record_categories c ON c.id = link.category_id
      WHERE link.record_id = ?
      ORDER BY c.sort_order, c.name COLLATE NOCASE`).all(recordId).map(mapProgrammingRecordCategory);
  }

  function programmingRecordTagLinksFor(recordId) {
    return db.prepare(`SELECT tag.name, link.is_user, link.is_github
      FROM programming_record_tag_links link
      JOIN programming_tags tag ON tag.id = link.tag_id
      WHERE link.record_id = ?
      ORDER BY tag.name COLLATE NOCASE`).all(recordId).map((tag) => ({
      name: tag.name,
      isUser: Boolean(tag.is_user),
      isGithub: Boolean(tag.is_github)
    }));
  }

  function programmingRecordUserTagsFor(recordId) {
    return programmingRecordTagLinksFor(recordId).filter((tag) => tag.isUser).map((tag) => tag.name);
  }

  function mapProgrammingRecord(row) {
    const tagLinks = programmingRecordTagLinksFor(row.id);
    return {
      id: row.id,
      url: row.url,
      normalizedUrl: row.normalized_url,
      title: row.title,
      summary: row.summary,
      notes: row.notes,
      sourceType: row.source_type,
      githubOwner: row.github_owner,
      githubRepository: row.github_repository,
      stars: row.source_stars === null ? null : Number(row.source_stars),
      sourceSnapshot: parseJson(row.source_snapshot, null),
      isDigested: Boolean(row.is_digested),
      status: row.status,
      archivedAt: row.archived_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      categories: programmingRecordCategoriesFor(row.id),
      tags: tagLinks.map((tag) => tag.name),
      userTags: tagLinks.filter((tag) => tag.isUser).map((tag) => tag.name)
    };
  }

  function findProgrammingRecordByNormalizedUrl(normalizedUrl) {
    const row = db.prepare('SELECT * FROM programming_records WHERE normalized_url = ?').get(normalizedUrl);
    return row ? mapProgrammingRecord(row) : null;
  }

  function getProgrammingRecord(id) {
    const row = db.prepare('SELECT * FROM programming_records WHERE id = ?').get(id);
    return row ? mapProgrammingRecord(row) : null;
  }

  function listProgrammingRecords(filters = {}) {
    const conditions = [];
    const parameters = [];
    const status = filters.status === 'archived' ? 'archived' : filters.status === 'all' ? null : 'active';
    if (status) {
      conditions.push('r.status = ?');
      parameters.push(status);
    }
    const categoryIds = [...new Set((Array.isArray(filters.categoryIds) ? filters.categoryIds : []).map((id) => String(id || '').trim()).filter(Boolean))];
    if (categoryIds.length) {
      conditions.push(`EXISTS (SELECT 1 FROM programming_record_category_links link
        WHERE link.record_id = r.id AND link.category_id IN (${categoryIds.map(() => '?').join(', ')}))`);
      parameters.push(...categoryIds);
    }
    if (filters.unclassified) {
      conditions.push(`NOT EXISTS (SELECT 1 FROM programming_record_category_links link
        JOIN programming_record_categories category ON category.id = link.category_id
        WHERE link.record_id = r.id AND category.is_active = 1)`);
    }
    const query = normalizeProgrammingText(filters.query);
    if (query) {
      const pattern = `%${query}%`;
      conditions.push(`(r.title LIKE ? OR r.summary LIKE ? OR r.notes LIKE ? OR r.github_owner LIKE ? OR r.github_repository LIKE ?
        OR EXISTS (SELECT 1 FROM programming_record_tag_links link
          JOIN programming_tags tag ON tag.id = link.tag_id
          WHERE link.record_id = r.id AND tag.name LIKE ?))`);
      parameters.push(pattern, pattern, pattern, pattern, pattern, pattern);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const sort = {
      updatedAt: 'r.updated_at DESC, r.id DESC',
      createdAt: 'r.created_at DESC, r.id DESC',
      title: 'r.title COLLATE NOCASE ASC, r.id ASC',
      stars: 'r.source_stars IS NULL, r.source_stars DESC, r.updated_at DESC, r.id DESC'
    }[filters.sort] || 'r.updated_at DESC, r.id DESC';
    const requestedPage = Number.parseInt(filters.page, 10);
    const requestedPageSize = Number.parseInt(filters.pageSize, 10);
    const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    const pageSize = Number.isInteger(requestedPageSize) && requestedPageSize > 0 ? Math.min(requestedPageSize, 100) : 20;
    const total = db.prepare(`SELECT COUNT(*) AS count FROM programming_records r ${where}`).get(...parameters).count;
    const rows = db.prepare(`SELECT r.* FROM programming_records r ${where} ORDER BY ${sort} LIMIT ? OFFSET ?`)
      .all(...parameters, pageSize, (page - 1) * pageSize);
    return { records: rows.map(mapProgrammingRecord), total, page, pageSize };
  }

  function createProgrammingRecord(input = {}) {
    const source = normalizeProgrammingRecordUrl(input.url);
    const title = normalizeProgrammingText(input.title);
    if (!title) throw new Error('记录标题不能为空。');
    const summary = normalizeProgrammingText(input.summary);
    const notes = normalizeProgrammingText(input.notes);
    const categoryIds = normalizeProgrammingRecordCategoryIds(input.categoryIds);
    const sourceSnapshot = normalizeProgrammingRecordSourceSnapshot(input.sourceSnapshot);
    const isDigested = input.isDigested === undefined ? false : input.isDigested;
    if (typeof isDigested !== 'boolean') throw new Error('消化状态必须是布尔值。');
    validateProgrammingRecordSourceSnapshot(source, sourceSnapshot);
    const sourceFields = sourceFieldsForProgrammingRecord(source, sourceSnapshot);
    const tags = mergeProgrammingRecordTags(normalizeProgrammingRecordTags(input.tags), sourceSnapshot);
    const existingRecord = findProgrammingRecordByNormalizedUrl(source.normalizedUrl);
    if (existingRecord) return { existingRecord };
    const timestamp = asIso(undefined, now());
    const record = {
      id: createId(),
      ...source,
      title,
      summary,
      notes,
      ...sourceFields,
      sourceSnapshot,
      isDigested,
      status: 'active',
      archivedAt: null,
      createdAt: timestamp,
      updatedAt: timestamp
    };
    const save = db.transaction(() => {
      db.prepare(`INSERT INTO programming_records(
        id, url, normalized_url, title, summary, notes, source_type, github_owner, github_repository,
        source_stars, source_snapshot, is_digested, status, archived_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(record.id, record.url, record.normalizedUrl, record.title, record.summary, record.notes, record.sourceType, record.githubOwner, record.githubRepository, record.stars, record.sourceSnapshot ? JSON.stringify(record.sourceSnapshot) : null, Number(record.isDigested), record.status, record.archivedAt, record.createdAt, record.updatedAt);
      replaceProgrammingRecordCategories(record.id, categoryIds);
      replaceProgrammingRecordTags(record.id, tags, timestamp);
    });
    try {
      save();
    } catch (error) {
      if (/programming_records\.normalized_url/.test(String(error.message))) {
        const duplicate = findProgrammingRecordByNormalizedUrl(source.normalizedUrl);
        if (duplicate) return { existingRecord: duplicate };
      }
      throw error;
    }
    return { record: mapProgrammingRecord(db.prepare('SELECT * FROM programming_records WHERE id = ?').get(record.id)) };
  }

  function updateProgrammingRecord(id, input = {}) {
    const existing = db.prepare('SELECT * FROM programming_records WHERE id = ?').get(id);
    if (!existing) return null;
    const source = input.url === undefined
      ? { url: existing.url, normalizedUrl: existing.normalized_url }
      : normalizeProgrammingRecordUrl(input.url);
    const duplicate = db.prepare('SELECT * FROM programming_records WHERE normalized_url = ? AND id != ?').get(source.normalizedUrl, id);
    if (duplicate) return { existingRecord: mapProgrammingRecord(duplicate) };
    const title = input.title === undefined ? existing.title : normalizeProgrammingText(input.title);
    if (!title) throw new Error('记录标题不能为空。');
    const summary = input.summary === undefined ? existing.summary : normalizeProgrammingText(input.summary);
    const notes = input.notes === undefined ? existing.notes : normalizeProgrammingText(input.notes);
    const currentCategoryIds = programmingRecordCategoriesFor(id).map((category) => category.id);
    const categoryIds = input.categoryIds === undefined
      ? null
      : normalizeProgrammingRecordCategoryIds(input.categoryIds, currentCategoryIds);
    const sourceSnapshotProvided = input.sourceSnapshot !== undefined;
    const sourceChanged = source.normalizedUrl !== existing.normalized_url;
    const sourceSnapshot = sourceSnapshotProvided
      ? normalizeProgrammingRecordSourceSnapshot(input.sourceSnapshot)
      : sourceChanged ? null : existing.source_snapshot;
    const sourceSnapshotValue = typeof sourceSnapshot === 'string'
      ? parseJson(sourceSnapshot, null)
      : sourceSnapshot;
    validateProgrammingRecordSourceSnapshot(source, sourceSnapshotValue);
    const sourceFields = sourceFieldsForProgrammingRecord(source, sourceSnapshotValue);
    const tags = input.tags === undefined && !sourceSnapshotProvided && !sourceChanged
      ? null
      : mergeProgrammingRecordTags(
        normalizeProgrammingRecordTags(input.tags === undefined ? programmingRecordUserTagsFor(id) : input.tags),
        sourceSnapshotValue
      );
    const serializedSourceSnapshot = typeof sourceSnapshot === 'string'
      ? sourceSnapshot
      : sourceSnapshot ? JSON.stringify(sourceSnapshot) : null;
    const isDigested = input.isDigested === undefined ? Boolean(existing.is_digested) : input.isDigested;
    if (typeof isDigested !== 'boolean') throw new Error('消化状态必须是布尔值。');
    const status = input.status === undefined ? existing.status : input.status;
    if (!['active', 'archived'].includes(status)) throw new Error('记录状态无效。');
    const updatedAt = asIso(undefined, now());
    const archivedAt = status === 'archived' ? existing.archived_at || updatedAt : null;
    const save = db.transaction(() => {
      db.prepare(`UPDATE programming_records
        SET url = ?, normalized_url = ?, title = ?, summary = ?, notes = ?, source_type = ?, github_owner = ?,
          github_repository = ?, source_stars = ?, source_snapshot = ?, is_digested = ?, status = ?, archived_at = ?, updated_at = ?
        WHERE id = ?`).run(source.url, source.normalizedUrl, title, summary, notes, sourceFields.sourceType,
        sourceFields.githubOwner, sourceFields.githubRepository, sourceFields.stars, serializedSourceSnapshot,
        Number(isDigested), status, archivedAt, updatedAt, id);
      if (categoryIds !== null) replaceProgrammingRecordCategories(id, categoryIds);
      if (tags !== null) replaceProgrammingRecordTags(id, tags, updatedAt);
    });
    save();
    return { record: mapProgrammingRecord(db.prepare('SELECT * FROM programming_records WHERE id = ?').get(id)) };
  }

  async function captureProgrammingRecord(input = {}) {
    const requested = normalizeProgrammingRecordUrl(input.url);
    const recordId = normalizeProgrammingText(input.recordId);
    const currentRecord = recordId ? getProgrammingRecord(recordId) : null;
    if (recordId && !currentRecord) throw new Error('编程记录不存在。');
    const existingRecord = findProgrammingRecordByNormalizedUrl(requested.normalizedUrl);
    if (existingRecord && existingRecord.id !== currentRecord?.id) return { existingRecord };

    let githubFallback = false;
    if (parseGitHubRepositoryUrl(requested.normalizedUrl)) {
      try {
        const githubCapture = await captureGitHubRepository(requested.normalizedUrl);
        const canonical = normalizeProgrammingRecordUrl(githubCapture.canonicalUrl);
        const canonicalExistingRecord = findProgrammingRecordByNormalizedUrl(canonical.normalizedUrl);
        if (canonicalExistingRecord && canonicalExistingRecord.id !== currentRecord?.id) return { existingRecord: canonicalExistingRecord };
        const sourceSnapshot = normalizeProgrammingRecordSourceSnapshot({
          requestedUrl: requested.normalizedUrl,
          finalUrl: githubCapture.canonicalUrl,
          canonicalUrl: canonical.normalizedUrl,
          title: githubCapture.title,
          summary: githubCapture.summary,
          author: githubCapture.author,
          imageUrl: githubCapture.imageUrl,
          github: githubCapture.github,
          fetchedAt: asIso(undefined, now())
        });
        const missingFields = [
          !sourceSnapshot.title && '标题',
          !sourceSnapshot.summary && '摘要',
          !sourceSnapshot.author && '作者',
          !sourceSnapshot.imageUrl && '来源图片'
        ].filter(Boolean);
        return {
          capture: {
            url: canonical.normalizedUrl,
            normalizedUrl: canonical.normalizedUrl,
            title: sourceSnapshot.title,
            summary: sourceSnapshot.summary,
            author: sourceSnapshot.author,
            imageUrl: sourceSnapshot.imageUrl,
            missingFields,
            sourceSnapshot
          }
        };
      } catch {
        githubFallback = true;
      }
    }

    const captured = await capturePublicWebPage(requested.normalizedUrl);
    const canonical = normalizeProgrammingRecordUrl(captured.canonicalUrl || captured.finalUrl || requested.normalizedUrl);
    const canonicalExistingRecord = findProgrammingRecordByNormalizedUrl(canonical.normalizedUrl);
    if (canonicalExistingRecord && canonicalExistingRecord.id !== currentRecord?.id) return { existingRecord: canonicalExistingRecord };

    const sourceSnapshot = normalizeProgrammingRecordSourceSnapshot({
      requestedUrl: requested.normalizedUrl,
      finalUrl: captured.finalUrl,
      canonicalUrl: canonical.normalizedUrl,
      title: captured.title,
      summary: captured.summary,
      author: captured.author,
      imageUrl: captured.imageUrl,
      fetchedAt: captured.fetchedAt
    });
    return {
      capture: {
        url: canonical.normalizedUrl,
        normalizedUrl: canonical.normalizedUrl,
        title: sourceSnapshot.title,
        summary: sourceSnapshot.summary,
        author: sourceSnapshot.author,
        imageUrl: sourceSnapshot.imageUrl,
        missingFields: captured.missingFields,
        githubFallback,
        sourceSnapshot
      }
    };
  }

  function buildGitHubStarsImportItem(repository, fetchedAt) {
    if (repository?.private === true || String(repository?.visibility || '').toLocaleLowerCase() === 'private') return null;
    const capture = mapGitHubRepository(repository);
    const source = normalizeProgrammingRecordUrl(capture.canonicalUrl);
    const sourceSnapshot = normalizeProgrammingRecordSourceSnapshot({
      requestedUrl: source.normalizedUrl,
      finalUrl: source.normalizedUrl,
      canonicalUrl: source.normalizedUrl,
      title: capture.title,
      summary: capture.summary,
      author: capture.author,
      imageUrl: capture.imageUrl,
      github: capture.github,
      fetchedAt
    });
    return {
      url: source.normalizedUrl,
      normalizedUrl: source.normalizedUrl,
      title: sourceSnapshot.title,
      summary: sourceSnapshot.summary,
      notes: '',
      sourceSnapshot
    };
  }

  function pruneGitHubStarsPreviews() {
    const expiry = now().getTime() - GITHUB_STARS_PREVIEW_TTL_MS;
    for (const [id, preview] of githubStarsPreviews) {
      if (preview.createdAt <= expiry) githubStarsPreviews.delete(id);
    }
  }

  async function previewGitHubStarsImport() {
    let token;
    try {
      const readToken = typeof githubStarsSettings.readToken === 'function' ? githubStarsSettings.readToken : readGitHubStarsToken;
      token = await readToken();
    } catch {
      throw new Error('无法读取 GitHub Personal Access Token。');
    }
    if (!token) throw new Error('请先配置 GitHub Personal Access Token。');

    const failures = [];
    const items = [];
    const seenUrls = new Set();
    const existingUrl = db.prepare('SELECT id FROM programming_records WHERE normalized_url = ?');
    const fetchedAt = asIso(undefined, now());
    let page = 1;
    let pagesFetched = 0;
    let fetchedCount = 0;
    let candidateCount = 0;
    let overlapCount = 0;
    while (true) {
      let pageResult;
      try {
        pageResult = await githubStarsPageFetcher(token, { page, perPage: GITHUB_STARS_PAGE_SIZE });
      } catch {
        failures.push({ page, reason: 'GitHub Stars 页面读取失败。' });
        break;
      }
      pagesFetched += 1;
      const repositories = Array.isArray(pageResult) ? pageResult : pageResult?.repositories;
      if (!Array.isArray(repositories)) {
        failures.push({ page, reason: 'GitHub Stars 页面格式无效。' });
        break;
      }
      fetchedCount += repositories.length;
      for (const [index, repository] of repositories.entries()) {
        if (repository?.private === true || String(repository?.visibility || '').toLocaleLowerCase() === 'private') continue;
        candidateCount += 1;
        let item;
        try {
          item = buildGitHubStarsImportItem(repository, fetchedAt);
        } catch {
          failures.push({ page, item: index + 1, reason: 'GitHub 仓库资料不完整。' });
          continue;
        }
        if (seenUrls.has(item.normalizedUrl)) continue;
        seenUrls.add(item.normalizedUrl);
        if (existingUrl.get(item.normalizedUrl)) overlapCount += 1;
        else items.push(item);
      }
      const hasNext = typeof pageResult?.hasNext === 'boolean'
        ? pageResult.hasNext
        : repositories.length >= GITHUB_STARS_PAGE_SIZE;
      if (!hasNext || !repositories.length) break;
      page += 1;
    }

    const failedCount = failures.length;
    const status = failedCount ? (pagesFetched ? 'partial' : 'failed') : 'complete';
    const progress = { pagesFetched, processedCount: fetchedCount, complete: status === 'complete' };
    const previewId = createId();
    const preview = {
      createdAt: now().getTime(),
      items,
      totalCount: candidateCount,
      candidateCount,
      newCount: items.length,
      overlapCount,
      failedCount,
      status,
      progress,
      failures
    };
    pruneGitHubStarsPreviews();
    githubStarsPreviews.set(previewId, preview);
    return {
      preview: {
        id: previewId,
        items,
        totalCount: candidateCount,
        candidateCount,
        newCount: items.length,
        overlapCount,
        failedCount,
        status,
        progress,
        failures
      }
    };
  }

  function confirmGitHubStarsImport(input = {}) {
    pruneGitHubStarsPreviews();
    const previewId = normalizeProgrammingText(input.previewId);
    const preview = githubStarsPreviews.get(previewId);
    if (!preview) throw new Error('导入预览不存在或已过期。');
    const categoryIds = normalizeProgrammingRecordCategoryIds(input.categoryIds);
    const notesByUrl = new Map();
    for (const item of Array.isArray(input.items) ? input.items : []) {
      if (!item || typeof item !== 'object') continue;
      try {
        notesByUrl.set(normalizeProgrammingRecordUrl(item.normalizedUrl).normalizedUrl, normalizeProgrammingText(item.notes).slice(0, 4_000));
      } catch {
        // Ignore notes for malformed client-side preview rows.
      }
    }
    const result = {
      requestedCount: preview.items.length,
      newCount: 0,
      overlapCount: 0,
      failedCount: 0,
      failures: []
    };
    const timestamp = asIso(undefined, now());
    const findExisting = db.prepare('SELECT id FROM programming_records WHERE normalized_url = ?');
    const insertRecord = db.prepare(`INSERT INTO programming_records(
      id, url, normalized_url, title, summary, notes, source_type, github_owner, github_repository,
      source_stars, source_snapshot, is_digested, status, archived_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'active', NULL, ?, ?)`);
    const save = db.transaction(() => {
      const seenUrls = new Set();
      for (const item of preview.items) {
        try {
          const source = normalizeProgrammingRecordUrl(item.url);
          if (seenUrls.has(source.normalizedUrl) || findExisting.get(source.normalizedUrl)) {
            result.overlapCount += 1;
            continue;
          }
          seenUrls.add(source.normalizedUrl);
          const title = normalizeProgrammingText(item.title);
          const notes = notesByUrl.get(source.normalizedUrl) || '';
          if (!title) throw new Error('title');
          const summary = normalizeProgrammingText(item.summary);
          const sourceSnapshot = normalizeProgrammingRecordSourceSnapshot(item.sourceSnapshot);
          validateProgrammingRecordSourceSnapshot(source, sourceSnapshot);
          const sourceFields = sourceFieldsForProgrammingRecord(source, sourceSnapshot);
          const recordId = createId();
          insertRecord.run(
            recordId,
            source.url,
            source.normalizedUrl,
            title,
            summary,
            notes,
            sourceFields.sourceType,
            sourceFields.githubOwner,
            sourceFields.githubRepository,
            sourceFields.stars,
            JSON.stringify(sourceSnapshot),
            timestamp,
            timestamp
          );
          replaceProgrammingRecordCategories(recordId, categoryIds);
          replaceProgrammingRecordTags(recordId, mergeProgrammingRecordTags([], sourceSnapshot), timestamp);
          result.newCount += 1;
        } catch {
          result.failedCount += 1;
          result.failures.push({ reason: '导入项目失败。' });
        }
      }
    });
    save();
    githubStarsPreviews.delete(previewId);
    return { import: result };
  }

  function deleteProgrammingRecord(id) {
    return db.prepare('DELETE FROM programming_records WHERE id = ?').run(id).changes > 0;
  }

  return {
    previewGitHubStarsImport, confirmGitHubStarsImport, listProgrammingRecordCategories,
    createProgrammingRecordCategory, updateProgrammingRecordCategory,
    listProgrammingRecords, captureProgrammingRecord, createProgrammingRecord,
    getProgrammingRecord, updateProgrammingRecord, deleteProgrammingRecord
  };
}

module.exports = { createRecordsService, normalizeProgrammingText };
