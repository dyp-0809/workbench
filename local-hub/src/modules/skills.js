const { asIso } = require('./shared');
const fs = require('node:fs');
const path = require('node:path');
const SKILL_UNCLASSIFIED = '未分类';
const SKILL_TYPE_KEYS = ['agentType', 'agent_type', 'agent-type', 'agent'];

function normalizeSkillText(value, maxLength) {
  return String(value ?? '').trim().normalize('NFKC').slice(0, maxLength);
}

function parseSkillFrontmatter(markdown) {
  const match = String(markdown).match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return {};
  const fields = {};
  const lines = match[1].split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const field = lines[index].match(/^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/);
    if (!field) continue;
    const [, key, rawValue] = field;
    if (rawValue === '|' || rawValue === '>') {
      const values = [];
      while (index + 1 < lines.length && /^\s+/.test(lines[index + 1])) values.push(lines[++index].trim());
      fields[key] = values.join(rawValue === '|' ? '\n' : ' ');
      continue;
    }
    fields[key] = rawValue.replace(/^(['"])(.*)\1$/, '$2').trim();
  }
  return fields;
}

function scanSkillDocuments(skillsDirectory, source = {}) {
  const root = path.resolve(skillsDirectory);
  const sourceId = normalizeSkillText(source.id, 40);
  const sourceLabel = normalizeSkillText(source.label, 100) || sourceId;
  const followSymlinks = Boolean(source.followSymlinks);
  const documents = [];
  const warnings = [];
  const visitedDirectories = new Set();
  const warningPath = (filePath) => path.relative(root, filePath).split(path.sep).join('/') || '.';
  const skillId = (filePath) => sourceId ? `${sourceId}:${warningPath(filePath)}` : warningPath(filePath);
  const displayWarningPath = (filePath) => sourceId ? `${sourceId}:${warningPath(filePath)}` : warningPath(filePath);
  const warn = (filePath, message) => warnings.push({ path: displayWarningPath(filePath), message });
  if (!fs.existsSync(root)) {
    warn(root, 'skills 目录不存在。');
    return { documents, warnings };
  }
  let rootStat;
  try {
    rootStat = fs.statSync(root);
  } catch (error) {
    warn(root, `skills 目录无法读取：${error.message}`);
    return { documents, warnings };
  }
  if (!rootStat.isDirectory()) {
    warn(root, 'skills 路径不是目录。');
    return { documents, warnings };
  }
  const readDocument = (filePath) => {
    try {
      const stat = fs.statSync(filePath);
      const content = fs.readFileSync(filePath, 'utf8');
      const frontmatter = parseSkillFrontmatter(content);
      const directoryName = path.basename(path.dirname(filePath));
      const agentType = SKILL_TYPE_KEYS.map((key) => normalizeSkillText(frontmatter[key], 100)).find(Boolean) || SKILL_UNCLASSIFIED;
      documents.push({
        id: skillId(filePath),
        path: filePath,
        agent: sourceId,
        agentLabel: sourceLabel,
        name: normalizeSkillText(frontmatter.name, 200) || directoryName,
        description: normalizeSkillText(frontmatter.description, 2_000),
        agentType,
        content,
        updatedAt: stat.mtime.toISOString()
      });
    } catch (error) {
      warn(filePath, `文件无法读取：${error.message}`);
    }
  };
  const visit = (directory) => {
    let resolvedDirectory;
    try {
      resolvedDirectory = followSymlinks ? fs.realpathSync(directory) : directory;
    } catch (error) {
      warn(directory, `目录无法读取：${error.message}`);
      return;
    }
    if (visitedDirectories.has(resolvedDirectory)) return;
    visitedDirectories.add(resolvedDirectory);
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      warn(directory, `目录无法读取：${error.message}`);
      return;
    }
    for (const entry of entries) {
      const filePath = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        if (!followSymlinks) {
          warn(filePath, '跳过符号链接。');
          continue;
        }
        let targetStat;
        try {
          targetStat = fs.statSync(filePath);
        } catch (error) {
          warn(filePath, `符号链接无法读取：${error.message}`);
          continue;
        }
        if (targetStat.isDirectory()) {
          visit(filePath);
        } else if (targetStat.isFile() && entry.name === 'SKILL.md') {
          readDocument(filePath);
        }
        continue;
      }
      if (entry.isDirectory()) {
        if (entry.name === 'SKILL.md') warn(filePath, 'SKILL.md 不是文件。');
        else visit(filePath);
        continue;
      }
      if (entry.isFile() && entry.name === 'SKILL.md') readDocument(filePath);
    }
  };
  visit(root);
  documents.sort((left, right) => left.id.localeCompare(right.id));
  return { documents, warnings };
}

function createSkillsService({ skillSources, db, now }) {
  function listSkills() {
    const catalogs = skillSources.map((source) => scanSkillDocuments(source.directory, source));
    const documents = catalogs.flatMap((catalog) => catalog.documents);
    const warnings = catalogs.flatMap((catalog) => catalog.warnings);
    const countByAgent = new Map();
    for (const skill of documents) {
      if (skill.agent) countByAgent.set(skill.agent, (countByAgent.get(skill.agent) || 0) + 1);
    }
    const notes = new Map(db.prepare('SELECT skill_id, note FROM skill_notes').all().map(({ skill_id: id, note }) => [id, note]));
    return {
      skills: documents.map((skill) => ({ ...skill, note: notes.get(skill.id) || '' })),
      warnings,
      agents: skillSources
        .filter((source) => source.id)
        .map((source) => ({
          id: normalizeSkillText(source.id, 40),
          label: normalizeSkillText(source.label, 100) || normalizeSkillText(source.id, 40),
          count: countByAgent.get(normalizeSkillText(source.id, 40)) || 0
        }))
    };
  }

  function updateSkillNote(id, input = {}) {
    const catalog = listSkills();
    const skill = catalog.skills.find((item) => item.id === id);
    if (!skill) return null;
    const note = normalizeSkillText(input.note, 10_000);
    const timestamp = asIso(undefined, now());
    db.prepare(`INSERT INTO skill_notes(skill_id, note, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(skill_id) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at`)
      .run(id, note, timestamp);
    return { skill: { ...skill, note }, warnings: catalog.warnings };
  }

  return {
    listSkills, updateSkillNote
  };
}

module.exports = { createSkillsService };
